// Tests for backend registry / job queue / event log (phase-1 ledger).
// No Electron needed. Run after `npm run build`:
//   node scripts/test-agent-queue.mjs
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dist = (name) => path.join(root, 'dist-electron', name);
for (const name of ['backendRegistry.js', 'queueLogic.js', 'jobStore.js', 'eventLog.js']) {
  if (!fs.existsSync(dist(name))) {
    console.error('dist-electron build missing — run `npm run build` first.');
    process.exit(2);
  }
}
const require = createRequire(import.meta.url);
const { deriveBackends, providerOf } = require(dist('backendRegistry.js'));
const queue = require(dist('queueLogic.js'));
const { JobStore } = require(dist('jobStore.js'));
const { EventLog, sanitizeEvent } = require(dist('eventLog.js'));

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`  ok - ${name}`);
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'forgedesk-queue-'));

// ---------- backend registry ----------
console.log('backendRegistry');
const accounts = [
  { id: 'a1', name: '主号', note: '', url: 'https://muse.ai', pinned: false, createdAt: 1 },
  { id: 'a2', name: '备用号', note: '', url: 'https://grok.com/chat', pinned: false, createdAt: 2 },
  { id: 'a3', name: '怪号', note: '', url: 'not a url', pinned: false, createdAt: 3 },
];
const backends = deriveBackends({
  accounts,
  states: [
    { id: 'a1', name: '主号', url: accounts[0].url, active: true, loggedOut: false, hasView: true },
    { id: 'a2', name: '备用号', url: accounts[1].url, active: false, loggedOut: true, hasView: false },
  ],
  runtimes: [
    { id: 'a1', state: 'active', memoryMB: 123.4, loggedOut: false, zoom: 0, profileName: null, profileAvatar: null },
  ],
  cooldowns: [{ accountId: 'a2', endsAt: 5000, minutes: 10 }],
  activeId: 'a1',
  locked: false,
  fileRoots: ['/app', '/extra'],
  now: 1000,
});
check('descriptor shape + provider + partition', () => {
  const b = backends[0];
  assert.equal(b.kind, 'web-account');
  assert.equal(b.provider, 'muse');
  assert.equal(b.displayName, '主号');
  assert.equal(b.active, true);
  assert.ok(b.capabilities.includes('type'));
  assert.equal(b.sandbox.partition, 'persist:forge-acct-a1');
  assert.deepEqual(b.sandbox.allowedHosts, ['muse.ai']);
  assert.deepEqual(b.sandbox.fileRoots, ['/app', '/extra']);
  assert.equal(b.sandbox.shell, false);
  assert.equal(b.sandbox.evalJs, false);
  assert.equal(b.health.state, 'active');
  assert.equal(b.health.memoryMB, 123.4);
  assert.equal(b.health.lastCheckedAt, 1000);
});
check('cooldown wins over logged-out, honest hostname only', () => {
  assert.equal(backends[1].provider, 'grok');
  assert.equal(backends[1].health.state, 'cooldown');
  assert.equal(backends[1].health.cooldownEndsAt, 5000);
  assert.equal(backends[1].health.loggedOut, true);
  assert.deepEqual(backends[1].sandbox.allowedHosts, ['grok.com']);
});
check('invalid URL -> provider web, empty allowedHosts, not-created', () => {
  assert.equal(backends[2].provider, 'web');
  assert.deepEqual(backends[2].sandbox.allowedHosts, []);
  assert.equal(backends[2].health.state, 'not-created');
});
check('locked overrides health state; expired cooldown ignored', () => {
  const locked = deriveBackends({
    accounts, states: [], runtimes: [], cooldowns: [{ accountId: 'a1', endsAt: 500, minutes: 1 }],
    activeId: null, locked: true, fileRoots: [], now: 1000,
  });
  assert.equal(locked[0].health.state, 'locked');
  assert.equal(locked[0].health.cooldownEndsAt, null);
});
check('providerOf known/unknown hosts', () => {
  assert.equal(providerOf('https://chatgpt.com'), 'chatgpt');
  assert.equal(providerOf('https://gemini.google.com/app'), 'gemini');
  assert.equal(providerOf('https://www.doubao.com'), 'doubao');
  assert.equal(providerOf('https://example.org/x'), 'example.org');
});

// ---------- queue state machine ----------
console.log('queueLogic');
let seq = 0;
const idGen = () => `job-${(seq += 1)}`;
check('enqueue -> queued; requiresApproval -> needs_approval', () => {
  const r1 = queue.enqueueJob([], { idempotencyKey: 'k1', prompt: '干活' }, 1000, idGen());
  assert.equal(r1.job.status, 'queued');
  assert.equal(r1.duplicate, false);
  const r2 = queue.enqueueJob(r1.jobs, { idempotencyKey: 'k2', prompt: 'x', requiresApproval: true }, 1000, idGen());
  assert.equal(r2.job.status, 'needs_approval');
});
check('duplicate idempotencyKey returns original, no new job', () => {
  const r1 = queue.enqueueJob([], { idempotencyKey: 'dup', prompt: 'first' }, 1000, idGen());
  const r2 = queue.enqueueJob(r1.jobs, { idempotencyKey: 'dup', prompt: 'second' }, 2000, idGen());
  assert.equal(r2.duplicate, true);
  assert.equal(r2.job.id, r1.job.id);
  assert.equal(r2.job.prompt, 'first');
  assert.equal(r2.jobs.length, 1);
});
check('validation: missing key/prompt, oversize prompt -> 400', () => {
  assert.throws(() => queue.enqueueJob([], { prompt: 'x' }, 0, 'i'), (e) => e.status === 400);
  assert.throws(() => queue.enqueueJob([], { idempotencyKey: 'k' }, 0, 'i'), (e) => e.status === 400);
  assert.throws(
    () => queue.enqueueJob([], { idempotencyKey: 'k', prompt: 'x'.repeat(20001) }, 0, 'i'),
    (e) => e.status === 400,
  );
});
check('claim lease blocks other worker; same worker -> running + renew', () => {
  let { jobs, job } = queue.enqueueJob([], { idempotencyKey: 'c1', prompt: 'x' }, 1000, idGen());
  ({ jobs, job } = queue.claimJob(jobs, job.id, { workerId: 'w1', leaseMs: 60000 }, 1000));
  assert.equal(job.status, 'claimed');
  assert.equal(job.attempts, 1);
  assert.throws(() => queue.claimJob(jobs, job.id, { workerId: 'w2' }, 2000), (e) => e.status === 409);
  ({ jobs, job } = queue.claimJob(jobs, job.id, { workerId: 'w1', leaseMs: 60000 }, 2000));
  assert.equal(job.status, 'running');
  assert.equal(job.attempts, 1);
  assert.equal(job.leaseExpiresAt, 62000);
});
check('expired lease can be taken over; stale worker cannot complete', () => {
  let { jobs, job } = queue.enqueueJob([], { idempotencyKey: 'c2', prompt: 'x' }, 0, idGen());
  ({ jobs, job } = queue.claimJob(jobs, job.id, { workerId: 'w1', leaseMs: 1000 }, 0));
  assert.throws(() => queue.completeJob(jobs, job.id, { workerId: 'w1' }, 2000), (e) => e.code === 'lease_expired');
  ({ jobs, job } = queue.claimJob(jobs, job.id, { workerId: 'w2', leaseMs: 60000 }, 2000));
  assert.equal(job.claimedBy, 'w2');
  assert.equal(job.attempts, 2);
  assert.throws(() => queue.completeJob(jobs, job.id, { workerId: 'w1' }, 3000), (e) => e.status === 409);
});
check('needs_approval claim requires approve=true', () => {
  const { jobs, job } = queue.enqueueJob([], { idempotencyKey: 'ap', prompt: 'x', requiresApproval: true }, 0, idGen());
  assert.throws(() => queue.claimJob(jobs, job.id, { workerId: 'w1' }, 0), (e) => e.code === 'needs_approval');
  const claimed = queue.claimJob(jobs, job.id, { workerId: 'w1', approve: true }, 0);
  assert.equal(claimed.job.status, 'claimed');
});
check('complete/fail/cancel legal + illegal transitions', () => {
  let r = queue.enqueueJob([], { idempotencyKey: 't1', prompt: 'x' }, 0, idGen());
  assert.throws(() => queue.completeJob(r.jobs, r.job.id, {}, 0), (e) => e.status === 409); // queued -/-> done
  r = { ...queue.claimJob(r.jobs, r.job.id, { workerId: 'w1' }, 0) };
  const done = queue.completeJob(r.jobs, r.job.id, { workerId: 'w1', result: '好了' }, 100);
  assert.equal(done.job.status, 'done');
  assert.equal(done.job.result, '好了');
  assert.throws(() => queue.cancelJob(done.jobs, done.job.id, 200), (e) => e.status === 409); // terminal

  let f = queue.enqueueJob([], { idempotencyKey: 't2', prompt: 'x' }, 0, idGen());
  f = { ...queue.claimJob(f.jobs, f.job.id, { workerId: 'w1' }, 0) };
  assert.equal(queue.failJob(f.jobs, f.job.id, { workerId: 'w1', error: 'boom' }, 100).job.status, 'failed');

  const c = queue.enqueueJob([], { idempotencyKey: 't3', prompt: 'x' }, 0, idGen());
  assert.equal(queue.cancelJob(c.jobs, c.job.id, 100).job.status, 'cancelled');
  assert.throws(() => queue.claimJob(c.jobs, 'missing', { workerId: 'w1' }, 0), (e) => e.status === 404);
});
check('retention: terminal keeps recent 200, non-terminal all kept', () => {
  const jobs = [];
  for (let i = 0; i < 250; i += 1) {
    jobs.push({ ...queue.createJob({ idempotencyKey: `r${i}`, prompt: 'x' }, i, `rj-${i}`), status: 'done', updatedAt: i });
  }
  jobs.push(queue.createJob({ idempotencyKey: 'alive', prompt: 'x' }, 0, 'alive-1'));
  const pruned = queue.pruneJobs(jobs);
  assert.equal(pruned.filter((j) => j.status === 'done').length, 200);
  assert.ok(pruned.some((j) => j.id === 'alive-1'));
  assert.ok(!pruned.some((j) => j.id === 'rj-0'));
  assert.ok(pruned.some((j) => j.id === 'rj-249'));
});

// ---------- jobStore persistence ----------
console.log('jobStore');
check('atomic persist + reload + duplicate across restart', () => {
  const file = path.join(tmp, 'forge-desk-jobs.json');
  let n = 0;
  const store = new JobStore(file, () => 1000, () => `s-${(n += 1)}`);
  const first = store.enqueue({ idempotencyKey: 'persist-1', prompt: '明文 prompt', backendId: 'a1' });
  assert.equal(first.duplicate, false);
  assert.ok(fs.existsSync(file));
  assert.ok(!fs.readdirSync(tmp).some((f) => f.includes('.tmp-')), 'no tmp left behind');
  const reopened = new JobStore(file, () => 2000, () => 'other');
  assert.equal(reopened.list().length, 1);
  const dup = reopened.enqueue({ idempotencyKey: 'persist-1', prompt: '重试' });
  assert.equal(dup.duplicate, true);
  assert.equal(dup.job.id, first.job.id);
  const claimed = reopened.claim(first.job.id, { workerId: 'w1' });
  assert.equal(claimed.status, 'claimed');
  assert.equal(new JobStore(file).get(first.job.id).status, 'claimed');
});
check('corrupt jobs file -> empty, not crash', () => {
  const file = path.join(tmp, 'corrupt.json');
  fs.writeFileSync(file, '{not json');
  assert.deepEqual(new JobStore(file).list(), []);
});

// ---------- eventLog ----------
console.log('eventLog');
check('sanitize drops prompt/text/token/content', () => {
  const clean = sanitizeEvent({
    type: 'control.ok', route: 'POST /api/jobs', status: 201, length: 5,
    prompt: '秘密', text: '页面', token: 'abc', content: 'x', screenshot: 'base64',
  });
  assert.deepEqual(Object.keys(clean).sort(), ['length', 'route', 'status', 'type']);
});
check('append monotonic seq, since/limit incremental read', () => {
  const file = path.join(tmp, 'events.jsonl');
  const log = new EventLog(file, 5 * 1024 * 1024, () => 1234);
  log.append({ type: 'a', jobId: 'j1', length: 3 });
  log.append({ type: 'b', backendId: 'a1' });
  log.append({ type: 'c' });
  const all = log.read(0, 100);
  assert.deepEqual(all.events.map((e) => e.seq), [1, 2, 3]);
  assert.equal(all.lastSeq, 3);
  assert.deepEqual(log.read(1, 1).events.map((e) => e.seq), [2]);
  assert.deepEqual(log.read(3, 100).events, []);
  // 重开后 seq 续上，不回退
  const reopened = new EventLog(file);
  assert.equal(reopened.append({ type: 'd' }).seq, 4);
});
check('rotation at maxBytes keeps one .1 and seq continues', () => {
  const file = path.join(tmp, 'rotate.jsonl');
  const log = new EventLog(file, 300, () => 1);
  for (let i = 0; i < 20; i += 1) log.append({ type: 'tick', count: i });
  assert.ok(fs.existsSync(`${file}.1`), 'rotated file exists');
  assert.ok(fs.statSync(file).size <= 300 + 200, 'main file bounded');
  const { events, lastSeq } = log.read(0, 1000);
  assert.equal(lastSeq, 20);
  const seqs = events.map((e) => e.seq);
  assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b), 'seq ascending across rotation');
  assert.equal(seqs[seqs.length - 1], 20);
  assert.equal(new EventLog(file, 300).append({ type: 'after' }).seq, 21);
});
check('event file never contains secret payloads', () => {
  const file = path.join(tmp, 'secret-events.jsonl');
  const log = new EventLog(file);
  log.append({ type: 'control.ok', route: 'POST /api/type', length: 9, text: '绝密正文', token: 'tok123' });
  const raw = fs.readFileSync(file, 'utf-8');
  assert.ok(!raw.includes('绝密正文') && !raw.includes('tok123'));
  assert.ok(raw.includes('"length":9'));
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\nAll ${passed} checks passed.`);
