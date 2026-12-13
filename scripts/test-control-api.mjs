// Smoke test for the ForgeDesk local control API. No Electron needed:
// exercises the pure logic (controlLogic) plus a real HTTP ControlServer
// wired to fake account pages in a temp directory.
//
// Run after `npm run build` (imports the compiled dist-electron modules):
//   node scripts/test-control-api.mjs
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const logicPath = path.join(root, 'dist-electron', 'controlLogic.js');
const serverPath = path.join(root, 'dist-electron', 'controlServer.js');
if (!fs.existsSync(logicPath) || !fs.existsSync(serverPath)) {
  console.error('dist-electron build missing — run `npm run build` first.');
  process.exit(2);
}
const require = createRequire(import.meta.url);
const logic = require(logicPath);
const { ControlServer } = require(serverPath);
const { JobStore } = require(path.join(root, 'dist-electron', 'jobStore.js'));
const { EventLog } = require(path.join(root, 'dist-electron', 'eventLog.js'));
const { deriveBackends } = require(path.join(root, 'dist-electron', 'backendRegistry.js'));

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`  ok - ${name}`);
}

// ---------- pure logic: token ----------
console.log('tokenMatches');
check('exact token matches', () => assert.equal(logic.tokenMatches('abc123', 'abc123'), true));
check('wrong token rejected', () => assert.equal(logic.tokenMatches('abc124', 'abc123'), false));
check('different length rejected', () => assert.equal(logic.tokenMatches('abc', 'abc123'), false));
check('missing token rejected', () => assert.equal(logic.tokenMatches(undefined, 'abc123'), false));
check('empty token never matches', () => assert.equal(logic.tokenMatches('', ''), false));

// ---------- pure logic: path whitelist ----------
console.log('path whitelist');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'forgedesk-test-'));
const exeDir = path.join(tmp, 'app');
const userDataDir = path.join(tmp, 'userdata');
const extraRoot = path.join(tmp, 'extra');
fs.mkdirSync(exeDir, { recursive: true });
fs.mkdirSync(path.join(exeDir, 'sub'), { recursive: true });
fs.mkdirSync(extraRoot, { recursive: true });
fs.writeFileSync(path.join(exeDir, 'hello.txt'), 'hello forge');
fs.writeFileSync(path.join(tmp, 'secret.txt'), 'outside');

check('file inside root allowed', () =>
  assert.equal(logic.resolveWithinRoots(path.join(exeDir, 'hello.txt'), [exeDir]), path.join(exeDir, 'hello.txt')));
check('nested file allowed', () =>
  assert.ok(logic.resolveWithinRoots(path.join(exeDir, 'sub', 'x.txt'), [exeDir])));
check('root itself allowed', () => assert.equal(logic.resolveWithinRoots(exeDir, [exeDir]), exeDir));
check('../ traversal blocked', () =>
  assert.equal(logic.resolveWithinRoots(path.join(exeDir, '..', 'secret.txt'), [exeDir]), null));
check('relative ../ traversal blocked', () =>
  assert.equal(logic.resolveWithinRoots('../secret.txt', [exeDir]), null));
check('absolute outside path blocked', () =>
  assert.equal(logic.resolveWithinRoots(path.join(tmp, 'secret.txt'), [exeDir]), null));
check('prefix-sibling trick blocked (/app2 vs /app)', () =>
  assert.equal(logic.resolveWithinRoots(path.join(tmp, 'app2', 'x.txt'), [exeDir]), null));
check('second root allowed', () =>
  assert.ok(logic.resolveWithinRoots(path.join(extraRoot, 'a.txt'), [exeDir, extraRoot])));
check('windows paths compare case-insensitively', () =>
  assert.equal(logic.isPathInside('C:\\Forge', 'c:\\forge\\data\\x.txt', 'win32'), true));
check('file size cap', () => {
  assert.equal(logic.isFileSizeAllowed(5 * 1024 * 1024), true);
  assert.equal(logic.isFileSizeAllowed(5 * 1024 * 1024 + 1), false);
});
check('truncate to 20000', () => assert.equal(logic.truncateText('x'.repeat(30000)).length, 20000));
check('port candidates 17654..17663', () =>
  assert.deepEqual(logic.portCandidates(), [17654, 17655, 17656, 17657, 17658, 17659, 17660, 17661, 17662, 17663]));
check('human delay within 300..900', () => {
  for (let i = 0; i < 200; i += 1) {
    const d = logic.humanDelayMs();
    assert.ok(d >= 300 && d <= 900, `delay ${d}`);
  }
});

// ---------- HTTP server with fake pages ----------
console.log('control server (HTTP, fake pages)');
const accounts = [
  { id: 'a1', name: '主号', url: 'https://muse.ai', active: true, loggedOut: false, hasView: true },
  { id: 'a2', name: '备用号', url: 'https://grok.com', active: false, loggedOut: true, hasView: false },
];
let activeId = 'a1';
let locked = false;
const typed = [];
function fakeWc(id) {
  return {
    isLoading: () => false,
    once: () => {},
    getURL: () => accounts.find((a) => a.id === id).url,
    getTitle: () => 'Fake Page',
    capturePage: async () => ({
      getSize: () => ({ width: 800, height: 600 }),
      toPNG: () => Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    }),
    executeJavaScript: async (code) => {
      if (code.includes('/*forge:read*/')) return { text: 'page text '.repeat(3000), url: 'https://muse.ai/chat', title: 'Chat' };
      if (code.includes('/*forge:type*/')) {
        typed.push(code);
        return { filled: true, submitted: code.includes('if (true)'), method: code.includes('if (true)') ? 'button' : null };
      }
      if (code.includes('/*forge:click*/')) return code.includes('#missing') ? false : true;
      throw new Error('unexpected script');
    },
  };
}
const server = new ControlServer({
  version: '1.2.0-test',
  exeDir,
  userDataDir,
  listAccounts: () => accounts.map((a) => ({ ...a, active: a.id === activeId })),
  getActiveId: () => activeId,
  activate: (id) => {
    if (!accounts.some((a) => a.id === id)) return false;
    activeId = id;
    return true;
  },
  getWebContents: (id) => (accounts.some((a) => a.id === id) ? fakeWc(id) : null),
  isLoggedOut: (id) => accounts.find((a) => a.id === id)?.loggedOut ?? false,
  isLocked: () => locked,
  fileRoots: () => [extraRoot],
  listBackends: () =>
    deriveBackends({
      accounts: accounts.map((a) => ({ ...a, note: '', pinned: false, createdAt: 1 })),
      states: accounts.map((a) => ({ ...a, active: a.id === activeId })),
      runtimes: [],
      cooldowns: [],
      activeId,
      locked,
      fileRoots: [exeDir, extraRoot],
    }),
  jobs: JobStore.inDir(userDataDir),
  events: EventLog.inDir(userDataDir),
});

const info = await server.start();
assert.ok(info.port >= 17654 && info.port <= 17663, `port ${info.port}`);
const base = `http://127.0.0.1:${info.port}`;
const token = fs.readFileSync(info.tokenPath, 'utf-8').trim();
assert.ok(token.length >= 32, 'token written to userData/control-token.txt');
console.log(`  ok - server bound 127.0.0.1:${info.port}, token file written`);
passed += 1;

async function call(method, p, body, tok = token) {
  const res = await fetch(base + p, {
    method,
    headers: { 'Content-Type': 'application/json', ...(tok ? { 'X-Forge-Token': tok } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}
async function acheck(name, fn) {
  await fn();
  passed += 1;
  console.log(`  ok - ${name}`);
}

await acheck('no token -> 401', async () => assert.equal((await call('GET', '/api/status', undefined, null)).status, 401));
await acheck('wrong token -> 401', async () => assert.equal((await call('GET', '/api/status', undefined, 'wrong')).status, 401));
await acheck('status lists accounts + activeId', async () => {
  const r = await call('GET', '/api/status');
  assert.equal(r.status, 200);
  assert.equal(r.json.version, '1.2.0-test');
  assert.equal(r.json.accounts.length, 2);
  assert.equal(r.json.activeId, 'a1');
});
await acheck('switch account', async () => {
  const r = await call('POST', '/api/switch', { accountId: 'a2' });
  assert.equal(r.json.activeId, 'a2');
});
await acheck('switch unknown -> 404', async () =>
  assert.equal((await call('POST', '/api/switch', { accountId: 'nope' })).status, 404));
await acheck('read truncates to 20000 chars', async () => {
  const r = await call('GET', '/api/read?accountId=a1');
  assert.equal(r.json.text.length, 20000);
  assert.equal(r.json.title, 'Chat');
});
await acheck('type with submit', async () => {
  const r = await call('POST', '/api/type', { accountId: 'a1', text: '你好，干活', submit: true });
  assert.equal(r.json.filled, true);
  assert.equal(r.json.submitted, true);
  assert.ok(typed[0].includes('你好，干活'));
});
await acheck('click hit / miss', async () => {
  assert.equal((await call('POST', '/api/click', { accountId: 'a1', selector: '#go' })).json.clicked, true);
  assert.equal((await call('POST', '/api/click', { accountId: 'a1', selector: '#missing' })).json.clicked, false);
});
await acheck('screenshot base64 PNG', async () => {
  const r = await call('GET', '/api/screenshot?accountId=a1');
  assert.equal(r.json.mime, 'image/png');
  assert.ok(Buffer.from(r.json.data, 'base64').length > 0);
});
await acheck('files list default root', async () => {
  const r = await call('GET', '/api/files/list');
  assert.ok(r.json.entries.some((e) => e.name === 'hello.txt'));
});
await acheck('files read inside whitelist', async () => {
  const r = await call('POST', '/api/files/read', { path: path.join(exeDir, 'hello.txt') });
  assert.equal(r.json.content, 'hello forge');
});
await acheck('files read traversal -> 403', async () =>
  assert.equal((await call('POST', '/api/files/read', { path: path.join(exeDir, '..', 'secret.txt') })).status, 403));
await acheck('files write + read back in extra root', async () => {
  const target = path.join(extraRoot, 'note.md');
  const w = await call('POST', '/api/files/write', { path: target, content: '# hi' });
  assert.equal(w.status, 200);
  assert.equal(fs.readFileSync(target, 'utf-8'), '# hi');
});
await acheck('files write outside -> 403', async () =>
  assert.equal((await call('POST', '/api/files/write', { path: path.join(tmp, 'evil.txt'), content: 'x' })).status, 403));
await acheck('symlink escape -> 403', async () => {
  const link = path.join(exeDir, 'escape');
  try {
    fs.symlinkSync(tmp, link, 'dir');
  } catch {
    return; // platform without symlink permission: skip
  }
  const r = await call('POST', '/api/files/read', { path: path.join(link, 'secret.txt') });
  assert.equal(r.status, 403);
});
await acheck('oversize write -> 413', async () =>
  assert.equal(
    (await call('POST', '/api/files/write', { path: path.join(exeDir, 'big.txt'), content: 'x'.repeat(5 * 1024 * 1024 + 1) })).status,
    413,
  ));
await acheck('PIN locked -> 423 except status', async () => {
  locked = true;
  assert.equal((await call('POST', '/api/switch', { accountId: 'a1' })).status, 423);
  assert.equal((await call('GET', '/api/status')).status, 200);
  locked = false;
});
await acheck('unknown route -> 404', async () => assert.equal((await call('GET', '/api/eval')).status, 404));

// ---------- backends / jobs / events (phase-1 ledger) ----------
console.log('backends/jobs/events');
await acheck('GET /api/backends descriptor + sandbox hard lines', async () => {
  const r = await call('GET', '/api/backends');
  assert.equal(r.status, 200);
  assert.equal(r.json.backends.length, 2);
  const b = r.json.backends[0];
  assert.equal(b.provider, 'muse');
  assert.equal(b.sandbox.partition, 'persist:forge-acct-a1');
  assert.deepEqual(b.sandbox.allowedHosts, ['muse.ai']);
  assert.equal(b.sandbox.shell, false);
  assert.equal(b.sandbox.evalJs, false);
});
let jobId = null;
await acheck('POST /api/jobs creates queued job (201), prompt not echoed in events', async () => {
  const r = await call('POST', '/api/jobs', {
    idempotencyKey: 'api-1', prompt: '绝密任务正文', backendId: 'a1', title: '测试单',
  });
  assert.equal(r.status, 201);
  assert.equal(r.json.duplicate, false);
  assert.equal(r.json.job.status, 'queued');
  jobId = r.json.job.id;
});
await acheck('duplicate idempotencyKey -> 200 original job', async () => {
  const r = await call('POST', '/api/jobs', { idempotencyKey: 'api-1', prompt: '重试正文' });
  assert.equal(r.status, 200);
  assert.equal(r.json.duplicate, true);
  assert.equal(r.json.job.id, jobId);
  assert.equal(r.json.job.prompt, '绝密任务正文');
});
await acheck('POST /api/jobs missing prompt -> 400', async () =>
  assert.equal((await call('POST', '/api/jobs', { idempotencyKey: 'api-x' })).status, 400));
await acheck('claim lease: other worker 409, same worker running, complete done', async () => {
  const c1 = await call('POST', `/api/jobs/${jobId}/claim`, { workerId: 'w1' });
  assert.equal(c1.json.job.status, 'claimed');
  assert.equal((await call('POST', `/api/jobs/${jobId}/claim`, { workerId: 'w2' })).status, 409);
  const c2 = await call('POST', `/api/jobs/${jobId}/claim`, { workerId: 'w1' });
  assert.equal(c2.json.job.status, 'running');
  const done = await call('POST', `/api/jobs/${jobId}/complete`, { workerId: 'w1', result: '完成' });
  assert.equal(done.json.job.status, 'done');
  assert.equal((await call('POST', `/api/jobs/${jobId}/cancel`, {})).status, 409);
});
await acheck('needs_approval job: claim without approve 409, with approve ok, cancel ok', async () => {
  const r = await call('POST', '/api/jobs', { idempotencyKey: 'api-2', prompt: '要审批', requiresApproval: true });
  assert.equal(r.json.job.status, 'needs_approval');
  const id2 = r.json.job.id;
  assert.equal((await call('POST', `/api/jobs/${id2}/claim`, { workerId: 'w1' })).status, 409);
  assert.equal((await call('POST', `/api/jobs/${id2}/claim`, { workerId: 'w1', approve: true })).status, 200);
  assert.equal((await call('POST', `/api/jobs/${id2}/fail`, { workerId: 'w1', error: '不行' })).json.job.status, 'failed');
});
await acheck('GET /api/jobs filter by status', async () => {
  const r = await call('GET', '/api/jobs?status=done');
  assert.ok(r.json.jobs.length >= 1);
  assert.ok(r.json.jobs.every((j) => j.status === 'done'));
});
await acheck('unknown job -> 404, unknown route still 404', async () => {
  assert.equal((await call('POST', '/api/jobs/nope/claim', { workerId: 'w1' })).status, 404);
  assert.equal((await call('GET', '/api/jobs/nope')).status, 404);
  assert.equal((await call('POST', '/api/eval', { code: '1+1' })).status, 404);
});
await acheck('GET /api/events incremental + sanitized (no prompt/token)', async () => {
  const r = await call('GET', '/api/events?since=0&limit=1000');
  assert.equal(r.status, 200);
  assert.ok(r.json.events.length > 0);
  assert.ok(r.json.lastSeq >= r.json.events.length);
  const raw = JSON.stringify(r.json.events);
  assert.ok(!raw.includes('绝密任务正文'), 'prompt must not be in events');
  assert.ok(!raw.includes(token), 'token must not be in events');
  assert.ok(r.json.events.some((e) => e.route === 'POST /api/jobs' && e.jobId === jobId && e.length > 0));
  const inc = await call('GET', `/api/events?since=${r.json.lastSeq}`);
  assert.deepEqual(inc.json.events, []);
});
await acheck('PIN locked -> backends/jobs/events 423, status still 200', async () => {
  locked = true;
  assert.equal((await call('GET', '/api/backends')).status, 423);
  assert.equal((await call('GET', '/api/jobs')).status, 423);
  assert.equal((await call('POST', '/api/jobs', { idempotencyKey: 'locked', prompt: 'x' })).status, 423);
  assert.equal((await call('GET', '/api/events')).status, 423);
  assert.equal((await call('GET', '/api/status')).status, 200);
  locked = false;
});
await acheck('jobs persisted to forge-desk-jobs.json in userData', async () => {
  const file = path.join(userDataDir, 'forge-desk-jobs.json');
  assert.ok(fs.existsSync(file));
  assert.ok(fs.readFileSync(file, 'utf-8').includes('api-1'));
  assert.ok(fs.existsSync(path.join(userDataDir, 'forge-desk-events.jsonl')));
});

server.stop();
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\nAll ${passed} checks passed.`);
