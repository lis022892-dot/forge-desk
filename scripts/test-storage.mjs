// Tests for storage locations (data dir pointer/migration + download naming).
// No Electron needed. Run after `npm run build`:
//   node scripts/test-storage.mjs
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const distFile = path.join(root, 'dist-electron', 'storageLogic.js');
if (!fs.existsSync(distFile)) {
  console.error('dist-electron build missing — run `npm run build` first.');
  process.exit(2);
}
const require = createRequire(import.meta.url);
const {
  parsePointer,
  findPointer,
  writePointerFile,
  hasForgeData,
  validateDataDirTarget,
  migrateDataDir,
  dirSizeBytes,
  sanitizeDownloadName,
  uniqueDownloadPath,
} = require(distFile);

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`  ok - ${name}`);
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'forgedesk-storage-'));
const mk = (rel) => {
  const p = path.join(tmp, rel);
  fs.mkdirSync(p, { recursive: true });
  return p;
};
const write = (file, content) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
};

console.log('pointer');
check('parsePointer valid / pending / invalid', () => {
  assert.deepEqual(parsePointer('{"dataDir":"D:/data"}'), { dataDir: 'D:/data' });
  assert.deepEqual(parsePointer('{"dataDir":"D:/new","pendingMigrationFrom":"D:/old"}'), {
    dataDir: 'D:/new',
    pendingMigrationFrom: 'D:/old',
  });
  assert.equal(parsePointer('not json'), null);
  assert.equal(parsePointer('{"dataDir":""}'), null);
  assert.equal(parsePointer('{}'), null);
});
check('findPointer prefers first candidate, skips broken', () => {
  const a = path.join(tmp, 'a', '.forgedesk-location.json');
  const b = path.join(tmp, 'b', '.forgedesk-location.json');
  write(b, '{"dataDir":"/from-b"}');
  assert.equal(findPointer([a, b]).pointer.dataDir, '/from-b');
  write(a, '{"dataDir":"/from-a"}');
  assert.equal(findPointer([a, b]).pointer.dataDir, '/from-a');
  write(a, 'broken');
  assert.equal(findPointer([a, b]).pointer.dataDir, '/from-b');
  assert.equal(findPointer([path.join(tmp, 'nope.json')]), null);
});
check('writePointerFile atomic roundtrip', () => {
  const f = path.join(tmp, 'c', '.forgedesk-location.json');
  writePointerFile(f, { dataDir: '/x', pendingMigrationFrom: '/y' });
  assert.deepEqual(parsePointer(fs.readFileSync(f, 'utf-8')), { dataDir: '/x', pendingMigrationFrom: '/y' });
});

console.log('validateDataDirTarget');
const current = mk('current');
write(path.join(current, 'forge-desk-store.json'), '{}');
check('reject equal / inside / parent (套娃)', () => {
  assert.equal(validateDataDirTarget(current, current).ok, false);
  assert.equal(validateDataDirTarget(current, path.join(current, 'sub')).ok, false);
  assert.equal(validateDataDirTarget(current, tmp).ok, false);
});
check('reject file target, accept empty dir, flag existing data', () => {
  const fileTarget = path.join(tmp, 'a-file');
  write(fileTarget, 'x');
  assert.equal(validateDataDirTarget(current, fileTarget).ok, false);
  const empty = mk('empty-target');
  assert.deepEqual(validateDataDirTarget(current, empty), { ok: true, hasExistingData: false });
  const existing = mk('existing-target');
  write(path.join(existing, 'forge-desk-store.json'), '{"accounts":[]}');
  assert.deepEqual(validateDataDirTarget(current, existing), { ok: true, hasExistingData: true });
});
check('reject unwritable target (parent is a file)', () => {
  const blocker = path.join(tmp, 'blocker');
  write(blocker, 'x');
  assert.equal(validateDataDirTarget(current, path.join(blocker, 'sub')).ok, false);
});

console.log('migrateDataDir');
check('copies data, skips caches, keeps source, writes marker', () => {
  const src = mk('src1');
  write(path.join(src, 'forge-desk-store.json'), '{"accounts":[1]}');
  write(path.join(src, 'Partitions', 'forge-acct-a1', 'Cookies'), 'cookie-data');
  write(path.join(src, 'Partitions', 'forge-acct-a1', 'Cache', 'big.bin'), 'cache');
  write(path.join(src, 'Cache', 'top.bin'), 'cache');
  write(path.join(src, 'Local Storage', 'leveldb', 'CURRENT'), 'ls');
  const dst = path.join(tmp, 'dst1');
  const r = migrateDataDir(src, dst);
  assert.equal(r.ok, true);
  assert.equal(r.action, 'copied');
  assert.equal(fs.readFileSync(path.join(dst, 'forge-desk-store.json'), 'utf-8'), '{"accounts":[1]}');
  assert.equal(fs.existsSync(path.join(dst, 'Partitions', 'forge-acct-a1', 'Cookies')), true);
  assert.equal(fs.existsSync(path.join(dst, 'Partitions', 'forge-acct-a1', 'Cache')), false);
  assert.equal(fs.existsSync(path.join(dst, 'Cache')), false);
  assert.equal(fs.existsSync(path.join(dst, 'Local Storage', 'leveldb', 'CURRENT')), true);
  assert.equal(fs.existsSync(path.join(dst, '.forgedesk-migrated.json')), true);
  assert.equal(fs.existsSync(path.join(src, 'forge-desk-store.json')), true); // 旧目录保留
});
check('target with existing ForgeDesk data: switch, no overwrite', () => {
  const src = mk('src2');
  write(path.join(src, 'forge-desk-store.json'), '{"accounts":["src"]}');
  const dst = mk('dst2');
  write(path.join(dst, 'forge-desk-store.json'), '{"accounts":["dst"]}');
  const r = migrateDataDir(src, dst);
  assert.equal(r.ok, true);
  assert.equal(r.action, 'switched-existing');
  assert.equal(fs.readFileSync(path.join(dst, 'forge-desk-store.json'), 'utf-8'), '{"accounts":["dst"]}');
});
check('non-empty non-ForgeDesk target refused, nothing deleted', () => {
  const src = mk('src3');
  write(path.join(src, 'forge-desk-store.json'), '{}');
  const dst = mk('dst3');
  write(path.join(dst, 'user-file.txt'), 'keep me');
  const r = migrateDataDir(src, dst);
  assert.equal(r.ok, false);
  assert.equal(fs.readFileSync(path.join(dst, 'user-file.txt'), 'utf-8'), 'keep me');
  assert.equal(fs.existsSync(path.join(src, 'forge-desk-store.json')), true);
});
check('migration failure falls back: source intact, no half target', () => {
  const src = mk('src4');
  write(path.join(src, 'forge-desk-store.json'), '{}');
  const blocker = path.join(tmp, 'blocker4');
  write(blocker, 'x');
  const dst = path.join(blocker, 'dst4'); // 父目录是文件，建不了
  const r = migrateDataDir(src, dst);
  assert.equal(r.ok, false);
  assert.equal(fs.existsSync(path.join(src, 'forge-desk-store.json')), true);
  assert.equal(fs.existsSync(dst), false);
});
check('hasForgeData + dirSizeBytes', () => {
  assert.equal(hasForgeData(current), true);
  assert.equal(hasForgeData(mk('nothing-here')), false);
  const sized = mk('sized');
  write(path.join(sized, 'a.bin'), Buffer.alloc(1000));
  write(path.join(sized, 'sub', 'b.bin'), Buffer.alloc(500));
  assert.equal(dirSizeBytes(sized), 1500);
});

console.log('download naming');
check('sanitize strips paths and illegal chars', () => {
  assert.equal(sanitizeDownloadName('../../etc/passwd'), 'passwd');
  assert.equal(sanitizeDownloadName('a<b>c:d.pdf'), 'a_b_c_d.pdf');
  assert.equal(sanitizeDownloadName(''), 'download');
});
check('uniqueDownloadPath adds (1)(2), never overwrites', () => {
  const dir = mk('downloads');
  write(path.join(dir, 'report.pdf'), 'old');
  write(path.join(dir, 'report (1).pdf'), 'older');
  assert.equal(uniqueDownloadPath(dir, 'report.pdf'), path.join(dir, 'report (2).pdf'));
  assert.equal(uniqueDownloadPath(dir, 'new.txt'), path.join(dir, 'new.txt'));
  assert.equal(uniqueDownloadPath(dir, 'noext'), path.join(dir, 'noext'));
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\nAll ${passed} checks passed.`);
