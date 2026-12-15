// Tests for memory budget / idle tiers / process-metric aggregation.
// No Electron needed. Run after `npm run build`:
//   node scripts/test-memory.mjs
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const distFile = path.join(root, 'dist-electron', 'memoryLogic.js');
if (!fs.existsSync(distFile)) {
  console.error('dist-electron build missing — run `npm run build` first.');
  process.exit(2);
}
const require = createRequire(import.meta.url);
const { planBudgetEvictions, idleTier, defaultDegradeMinutes, aggregateAccountMemory } = require(distFile);

let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log(`ok - ${name}`); };
const entry = (id, memoryMB, lastActiveAt, prot = false) => ({ id, memoryMB, lastActiveAt, protected: prot });

// ---- 预算淘汰 ----
check('预算内不淘汰', () => {
  const plan = planBudgetEvictions([entry('a', 500, 1), entry('b', 400, 2)], 1024);
  assert.deepEqual(plan.evict, []);
  assert.equal(plan.totalBeforeMB, 900);
});
check('预算 0 = 不设预算', () => {
  assert.deepEqual(planBudgetEvictions([entry('a', 9999, 1)], 0).evict, []);
});
check('超预算按最久未用淘汰到预算内为止', () => {
  const plan = planBudgetEvictions(
    [entry('new', 800, 300), entry('old', 800, 100), entry('mid', 800, 200)], 1700);
  assert.deepEqual(plan.evict, ['old']);
  assert.equal(plan.totalAfterMB, 1600);
});
check('受保护账号永不淘汰，压不下去如实返回', () => {
  const plan = planBudgetEvictions(
    [entry('cur', 2000, 1, true), entry('bg', 500, 2)], 1024);
  assert.deepEqual(plan.evict, ['bg']);
  assert.equal(plan.totalAfterMB, 2000);
});
check('读不到指标按估算计入预算', () => {
  const plan = planBudgetEvictions([entry('a', null, 1), entry('b', 800, 2)], 1000);
  assert.deepEqual(plan.evict, ['a']); // 350+800=1150>1000，先淘汰最久未用的 a
  assert.equal(plan.totalBeforeMB, 1150);
});
check('20 个账号只淘汰必要数量（默认预算 10240）', () => {
  const entries = Array.from({ length: 20 }, (_, i) => entry(`a${i}`, 700, i));
  const plan = planBudgetEvictions(entries, 10240);
  assert.equal(plan.evict.length, 6); // 14000 -> 9800
  assert.deepEqual(plan.evict, ['a0', 'a1', 'a2', 'a3', 'a4', 'a5']);
});

// ---- 空闲分级 ----
const NOW = 10_000_000;
check('未到降级档保持活跃', () => {
  assert.equal(idleTier(NOW - 4 * 60_000, NOW, 5, 15), 'active');
});
check('5 分钟降级、15 分钟休眠', () => {
  assert.equal(idleTier(NOW - 5 * 60_000, NOW, 5, 15), 'degraded');
  assert.equal(idleTier(NOW - 15 * 60_000, NOW, 5, 15), 'hibernate');
});
check('自动休眠关闭时永不分级', () => {
  assert.equal(idleTier(0, NOW, 5, 0), 'active');
});
check('降级档默认值：半程上限 5 分钟，短休眠不设降级', () => {
  assert.equal(defaultDegradeMinutes(30), 5);
  assert.equal(defaultDegradeMinutes(8), 4);
  assert.equal(defaultDegradeMinutes(2), 0);
  assert.equal(defaultDegradeMinutes(0), 0);
});

// ---- 进程指标聚合 ----
const metric = (pid, workingSetKB, privateKB) => ({
  pid, type: 'Tab', memory: { workingSetSize: workingSetKB, privateBytes: privateKB },
});
check('私有字节优先于工作集', () => {
  const { byAccountMB, totalMB } = aggregateAccountMemory(
    [metric(1, 512 * 1024, 300 * 1024)], new Map([[1, ['a']]]));
  assert.equal(byAccountMB.get('a'), 300);
  assert.equal(totalMB, 300);
});
check('私有字节缺失回退工作集', () => {
  const { byAccountMB } = aggregateAccountMemory(
    [metric(1, 512 * 1024, 0)], new Map([[1, ['a']]]));
  assert.equal(byAccountMB.get('a'), 512);
});
check('账号多进程（主视图+弹窗）求和', () => {
  const { byAccountMB, totalMB } = aggregateAccountMemory(
    [metric(1, 0, 300 * 1024), metric(2, 0, 120 * 1024)],
    new Map([[1, ['a']], [2, ['a']]]));
  assert.equal(byAccountMB.get('a'), 420);
  assert.equal(totalMB, 420);
});
check('共享 pid 均分不重复计数', () => {
  const { byAccountMB, totalMB } = aggregateAccountMemory(
    [metric(1, 0, 400 * 1024)], new Map([[1, ['a', 'b']]]));
  assert.equal(byAccountMB.get('a'), 200);
  assert.equal(byAccountMB.get('b'), 200);
  assert.equal(totalMB, 400);
});
check('无归属进程（GPU/网络）不计入', () => {
  const { totalMB } = aggregateAccountMemory(
    [metric(1, 0, 300 * 1024), metric(99, 0, 900 * 1024)], new Map([[1, ['a']]]));
  assert.equal(totalMB, 300);
});
check('指标缺失的账号不出现在结果里', () => {
  const { byAccountMB, totalMB } = aggregateAccountMemory([], new Map([[1, ['a']]]));
  assert.equal(byAccountMB.has('a'), false);
  assert.equal(totalMB, 0);
});

console.log(`\n${passed} memory tests passed`);
