// 群聊编排纯逻辑冒烟：四模式计划、@点名、主号逆向硬门、额度行。
// 运行：node scripts/test-group.mjs（esbuild 打包 electron/groupLogic.ts）
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const out = path.join(mkdtempSync(path.join(tmpdir(), 'fd-group-')), 'groupLogic.mjs');
execFileSync(path.join(root, 'node_modules/.bin/esbuild'), [
  path.join(root, 'electron/groupLogic.ts'),
  '--bundle',
  '--format=esm',
  `--outfile=${out}`,
]);
const { buildPlan, parseMentions, channelFor, fillPrev, quotaLine } = await import(pathToFileURL(out).href);

const members = [
  { id: 'a1', name: '主号', tier: 'main' },
  { id: 'a2', name: '小号甲', tier: 'alt' },
  { id: 'a3', name: '旧账号' }, // 缺省 tier = 主号对待
];

// 红线：逆向开时只有显式小号走 reverse，主号/缺省一律 web
assert.equal(channelFor(members[0], true), 'web');
assert.equal(channelFor(members[1], true), 'reverse');
assert.equal(channelFor(members[2], true), 'web');
assert.equal(channelFor(members[1], false), 'web');

// 四模式
const parallel = buildPlan('parallel', members, '写首诗', true);
assert.equal(parallel.length, 3);
assert.ok(parallel.every((s) => s.prompt === '写首诗' && !s.dependsOnPrev));
assert.deepEqual(parallel.map((s) => s.channel), ['web', 'reverse', 'web']);

const review = buildPlan('review', members, '写文案');
assert.equal(review[0].role, '作者');
assert.ok(review[1].dependsOnPrev && review[1].prompt.includes('{{prev}}'));

const relay = buildPlan('relay', members, '做方案');
assert.ok(relay[2].role.includes('第3棒'));

const commander = buildPlan('commander', members, '做活动');
assert.equal(commander[0].role, '指挥官');
assert.ok(commander[1].dependsOnPrev);

assert.equal(buildPlan('parallel', [], 'x').length, 0);
assert.ok(fillPrev('前{{prev}}后', '中').includes('前中后'));
assert.ok(fillPrev('{{prev}}', '').includes('未抓到'));

// @点名
assert.deepEqual(parseMentions('@小号甲 干活', members).targets.map((m) => m.id), ['a2']);
assert.equal(parseMentions('@小号甲 干活', members).body, '干活');
assert.equal(parseMentions('@全体 干活', members).targets.length, 3);
assert.equal(parseMentions('直接干活', members).targets.length, 3);
assert.equal(parseMentions('@不存在的人 干活', members).targets.length, 3);

// 额度行
const now = new Date('2026-12-23T16:00:00').getTime();
assert.ok(quotaLine('剩60%', now + 2 * 86400000, now).includes('额度 剩60%'));
assert.ok(quotaLine('', now + 3600000, now).includes('1小时后'));
assert.ok(quotaLine('', now - 1000, now).includes('已过'));
assert.equal(quotaLine('', undefined, now), null);

console.log('test-group: all passed');
