// Tests for AI employee profiles (Muse4AI-method learning).
// No Electron needed. Run after `npm run build`:
//   node scripts/test-employees.mjs
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dist = (name) => path.join(root, 'dist-electron', name);
for (const name of ['employeeLogic.js', 'employeeStore.js', 'jobStore.js', 'controlServer.js']) {
  if (!fs.existsSync(dist(name))) {
    console.error('dist-electron build missing — run `npm run build` first.');
    process.exit(2);
  }
}
const require = createRequire(import.meta.url);
const logic = require(dist('employeeLogic.js'));
const { EmployeeStore } = require(dist('employeeStore.js'));
const { JobStore } = require(dist('jobStore.js'));
const { ControlServer } = require(dist('controlServer.js'));

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`  ok - ${name}`);
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'forgedesk-employees-'));

console.log('employeeLogic');
check('handle normalization + rejection', () => {
  assert.equal(logic.normalizeHandle('ScriptWriter'), '@scriptwriter');
  assert.equal(logic.normalizeHandle('@a-1_b'), '@a-1_b');
  assert.equal(logic.normalizeHandle('@x'), null);
  assert.equal(logic.normalizeHandle('有中文'), null);
  assert.equal(logic.normalizeHandle(42), null);
});

let employees = [];
check('upsert create + partial update keeps fields', () => {
  const r1 = logic.upsertEmployee(employees, {
    handle: 'scriptwriter', displayName: '编剧', role: '短视频编剧', accountId: 'a1',
    identity: '你是编剧', soul: '说人话', memory: '偏好竖屏', skills: ['分镜写法'], concurrency: 3,
  }, 1000);
  employees = r1.employees;
  assert.equal(r1.created, true);
  assert.equal(r1.employee.handle, '@scriptwriter');
  const r2 = logic.upsertEmployee(employees, { handle: '@scriptwriter', memory: '偏好竖屏+怼脸' }, 2000);
  employees = r2.employees;
  assert.equal(r2.created, false);
  assert.equal(r2.employee.identity, '你是编剧');
  assert.equal(r2.employee.memory, '偏好竖屏+怼脸');
  assert.equal(r2.employee.accountId, 'a1');
  assert.equal(r2.employee.createdAt, 1000);
});

check('one account one employee (409), unbind frees it', () => {
  assert.throws(
    () => logic.upsertEmployee(employees, { handle: '@designer', accountId: 'a1' }, 3000),
    (e) => e.status === 409,
  );
  const r = logic.upsertEmployee(employees, { handle: '@scriptwriter', accountId: null }, 3000);
  employees = r.employees;
  const r2 = logic.upsertEmployee(employees, { handle: '@designer', accountId: 'a1' }, 3000);
  employees = r2.employees;
  assert.equal(logic.findEmployee(employees, 'designer').accountId, 'a1');
});

check('validation: concurrency / skills / field size', () => {
  assert.throws(() => logic.upsertEmployee([], { handle: '@ok-handle', concurrency: 21 }, 1), /concurrency/);
  assert.throws(() => logic.upsertEmployee([], { handle: '@ok-handle', skills: [''] }, 1), /empty/);
  assert.throws(() => logic.upsertEmployee([], { handle: '@ok-handle', identity: 'x'.repeat(8001) }, 1), /exceeds/);
});

check('brief composition + task code', () => {
  const emp = logic.findEmployee(employees, '@scriptwriter');
  assert.equal(logic.taskCode(emp, 12), 'S-0012');
  const brief = logic.composeBrief(emp, '写一条 10 秒怼脸自拍分镜', 'S-0001');
  assert.match(brief, /任务 S-0001 → @scriptwriter/);
  assert.match(brief, /## 身份\n你是编剧/);
  assert.match(brief, /## 技能\n### 技能 1\n分镜写法/);
  assert.match(brief, /## 本次任务\n写一条/);
  assert.throws(() => logic.composeBrief(emp, '  ', 'S-0002'), /task required/);
});

check('bundle export strips account binding by default; parse rejects junk', () => {
  const emp = logic.findEmployee(employees, '@designer');
  const bundle = logic.exportBundle(emp, 5000);
  assert.equal(bundle.kind, 'forgedesk-employee');
  assert.equal(bundle.employee.accountId, null);
  assert.equal(logic.exportBundle(emp, 5000, true).employee.accountId, 'a1');
  assert.equal(logic.parseBundle(bundle).handle, '@designer');
  assert.throws(() => logic.parseBundle({ kind: 'nope' }), /not a forgedesk-employee/);
  assert.throws(() => logic.parseBundle(null), /must be an object/);
});

console.log('employeeStore');
const storeDir = path.join(tmp, 'data');
let clock = 10000;
const store = EmployeeStore.inDir(storeDir);
check('persist + reload + brief burns seq only on success', () => {
  store.upsert({ handle: '@researcher', displayName: '研究员', accountId: 'a9', identity: '查证优先' });
  const b1 = store.brief('@researcher', '核查这个帖子');
  assert.equal(b1.code, 'R-0001');
  assert.throws(() => store.brief('@researcher', ''), /task required/);
  const b2 = store.brief('researcher', '再核查一个');
  assert.equal(b2.code, 'R-0002');
  const reloaded = EmployeeStore.inDir(storeDir);
  assert.equal(reloaded.get('@researcher').taskSeq, 2);
  assert.equal(reloaded.list().length, 1);
});

check('backups rotate at 30', () => {
  for (let i = 0; i < 35; i += 1) {
    clock += 1000;
    const s = new EmployeeStore(path.join(storeDir, 'forge-desk-employees.json'), () => clock);
    s.upsert({ handle: '@researcher', memory: `m${i}` });
  }
  const backups = fs.readdirSync(path.join(storeDir, 'employees-backups'));
  assert.ok(backups.length <= 30, `backups=${backups.length}`);
  assert.ok(backups.length >= 29, `backups=${backups.length}`);
});

console.log('control API employees');
const apiDir = path.join(tmp, 'api');
fs.mkdirSync(apiDir, { recursive: true });
const jobs = JobStore.inDir(apiDir);
const emps = EmployeeStore.inDir(apiDir);
const server = new ControlServer({
  version: 'test',
  exeDir: apiDir,
  userDataDir: apiDir,
  listAccounts: () => [],
  getActiveId: () => null,
  activate: () => false,
  getWebContents: () => null,
  isLoggedOut: () => false,
  isLocked: () => false,
  fileRoots: () => [],
  jobs,
  employees: emps,
});
const info = await server.start(18754);
const token = fs.readFileSync(path.join(apiDir, 'control-token.txt'), 'utf-8').trim();
const base = `http://127.0.0.1:${info.port}`;
async function call(method, p, body) {
  const res = await fetch(base + p, {
    method,
    headers: { 'X-Forge-Token': token, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}
async function acheck(name, fn) {
  await fn();
  passed += 1;
  console.log(`  ok - ${name}`);
}

await acheck('create employee via API (201) + get + list', async () => {
  const r = await call('POST', '/api/employees', {
    handle: '@copywriter', displayName: '文案', role: 'X 文案', accountId: 'a1',
    identity: '你是文案', soul: '像真人说话', skills: ['引用重写写法'],
  });
  assert.equal(r.status, 201);
  assert.equal(r.json.employee.handle, '@copywriter');
  const g = await call('GET', '/api/employees/%40copywriter');
  assert.equal(g.status, 200);
  const l = await call('GET', '/api/employees');
  assert.equal(l.json.employees.length, 1);
  const missing = await call('GET', '/api/employees/%40nobody');
  assert.equal(missing.status, 404);
});

await acheck('account conflict via API is 409', async () => {
  const r = await call('POST', '/api/employees', { handle: '@designer', accountId: 'a1' });
  assert.equal(r.status, 409);
});

await acheck('brief by handle enqueues job with code; requestId dedupes without burning seq', async () => {
  const r = await call('POST', '/api/employees/%40copywriter/brief', {
    task: '写一条引用重写帖', requestId: 'req-1',
  });
  assert.equal(r.status, 201);
  assert.equal(r.json.code, 'C-0001');
  assert.equal(r.json.job.backendId, 'a1');
  assert.match(r.json.job.prompt, /## 本次任务\n写一条引用重写帖/);
  assert.match(r.json.job.title, /\[C-0001\] @copywriter/);
  const dup = await call('POST', '/api/employees/%40copywriter/brief', {
    task: '写一条引用重写帖', requestId: 'req-1',
  });
  assert.equal(dup.status, 200);
  assert.equal(dup.json.duplicate, true);
  assert.equal(dup.json.job.id, r.json.job.id);
  const r2 = await call('POST', '/api/employees/%40copywriter/brief', {
    task: '再写一条', requestId: 'req-2', requiresApproval: true,
  });
  assert.equal(r2.json.code, 'C-0002');
  assert.equal(r2.json.job.status, 'needs_approval');
  const noReq = await call('POST', '/api/employees/%40copywriter/brief', { task: 'x' });
  assert.equal(noReq.status, 400);
});

await acheck('export/import round-trip + delete', async () => {
  const ex = await call('POST', '/api/employees/%40copywriter/export', {});
  assert.equal(ex.status, 200);
  assert.equal(ex.json.bundle.employee.accountId, null);
  const del = await call('POST', '/api/employees/%40copywriter/delete', {});
  assert.equal(del.status, 200);
  const imp = await call('POST', '/api/employees/import', { bundle: ex.json.bundle });
  assert.equal(imp.status, 201);
  assert.equal(imp.json.employee.handle, '@copywriter');
  assert.equal(imp.json.employee.accountId, null);
  const bad = await call('POST', '/api/employees/import', { bundle: { kind: 'x' } });
  assert.equal(bad.status, 400);
});

server.stop();
console.log(`\n${passed} checks passed`);
