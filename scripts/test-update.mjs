// Tests for auto-update logic + download/verify flow with a mock fetch.
// No Electron, no network. Run after `npm run build`:
//   node scripts/test-update.mjs
import assert from 'node:assert';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const logicFile = path.join(root, 'dist-electron', 'updateLogic.js');
const updaterFile = path.join(root, 'dist-electron', 'updater.js');
for (const f of [logicFile, updaterFile]) {
  if (!fs.existsSync(f)) {
    console.error('dist-electron build missing — run `npm run build` first.');
    process.exit(2);
  }
}
const require = createRequire(import.meta.url);
const { compareVersions, parseDigest, pickAsset, planUpdate, friendlyUpdateError } = require(logicFile);
const { ForgeUpdater, buildSwapScript, sha256File } = require(updaterFile);

let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log(`ok - ${name}`); };
const checkAsync = async (name, fn) => { await fn(); passed++; console.log(`ok - ${name}`); };

// ---- 版本比较 ----
check('版本比较', () => {
  assert.equal(compareVersions('1.5.0', '1.4.1'), 1);
  assert.equal(compareVersions('v1.4.1', '1.4.1'), 0);
  assert.equal(compareVersions('1.4.0', '1.4.1'), -1);
  assert.equal(compareVersions('2.0.0', '1.9.9'), 1);
  assert.equal(compareVersions('garbage', '1.0.0'), -1);
});

// ---- digest 解析 ----
check('digest 解析', () => {
  const hex = 'a'.repeat(64);
  assert.equal(parseDigest(`sha256:${hex}`), hex);
  assert.equal(parseDigest(`sha256:${hex.toUpperCase()}`), hex);
  assert.equal(parseDigest('md5:abc'), null);
  assert.equal(parseDigest(null), null);
  assert.equal(parseDigest(undefined), null);
});

// ---- 资产挑选 ----
const assets = [
  { name: 'ForgeDesk-1.5.0-portable.exe', size: 100, browser_download_url: 'https://x/portable' },
  { name: 'ForgeDesk-1.5.0-x64.exe', size: 110, browser_download_url: 'https://x/nsis' },
  { name: 'latest.yml', size: 1, browser_download_url: 'https://x/yml' },
];
check('按安装形态挑资产', () => {
  assert.equal(pickAsset(assets, 'portable').name, 'ForgeDesk-1.5.0-portable.exe');
  assert.equal(pickAsset(assets, 'nsis').name, 'ForgeDesk-1.5.0-x64.exe');
  assert.equal(pickAsset([], 'portable'), null);
});

// ---- 更新计划 ----
check('有新版才 available', () => {
  const rel = { tag_name: 'v1.5.0', assets, body: 'notes', html_url: 'https://x' };
  assert.equal(planUpdate('1.4.1', rel, 'portable').available, true);
  assert.equal(planUpdate('1.5.0', rel, 'portable').available, false);
  assert.equal(planUpdate('1.6.0', rel, 'portable').available, false);
  const noAsset = planUpdate('1.4.1', { tag_name: 'v1.5.0', assets: [] }, 'portable');
  assert.equal(noAsset.available, false);
});

// ---- 报错说人话 ----
check('报错文案', () => {
  assert.match(friendlyUpdateError(new Error('fetch failed')), /连不上/);
  assert.match(friendlyUpdateError(new Error('HTTP 403')), /限流/);
  assert.match(friendlyUpdateError(new Error('sha256 校验失败')), /校验没通过/);
});

// ---- mock 下载 + 校验全流程 ----
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'forgedesk-update-test-'));
const payload = Buffer.from('fake-exe-bytes-'.repeat(500));
const payloadSha = crypto.createHash('sha256').update(payload).digest('hex');

function mockFetch({ digest = `sha256:${payloadSha}`, body = payload } = {}) {
  return async (url) => {
    if (String(url).includes('api.github.com')) {
      return {
        ok: true, status: 200,
        json: async () => ({
          tag_name: 'v1.5.0', body: '更新说明', html_url: 'https://github.com/x',
          assets: [{
            name: 'ForgeDesk-1.5.0-portable.exe', size: body.length,
            browser_download_url: 'https://x/ForgeDesk-1.5.0-portable.exe', digest,
          }],
        }),
      };
    }
    return {
      ok: true, status: 200,
      headers: { get: () => String(body.length) },
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(body.subarray(0, 1000)));
          controller.enqueue(new Uint8Array(body.subarray(1000)));
          controller.close();
        },
      }),
    };
  };
}

await checkAsync('检查→下载→校验通过→ready', async () => {
  const states = [];
  const up = new ForgeUpdater({
    currentVersion: '1.4.1', mode: 'portable',
    updatesDir: path.join(tmp, 'updates-ok'),
    portableExePath: path.join(tmp, 'ForgeDesk-1.4.1-portable.exe'),
    fetchFn: mockFetch(),
    onState: (s) => states.push(s.phase),
  });
  assert.equal((await up.check()).phase, 'available');
  const ready = await up.download();
  assert.equal(ready.phase, 'ready');
  assert.equal(ready.percent, 100);
  const file = path.join(tmp, 'updates-ok', 'ForgeDesk-1.5.0-portable.exe');
  assert.ok(fs.existsSync(file));
  assert.equal(await sha256File(file), payloadSha);
  assert.ok(states.includes('downloading'));
});

await checkAsync('校验失败丢弃文件、旧版不动', async () => {
  const up = new ForgeUpdater({
    currentVersion: '1.4.1', mode: 'portable',
    updatesDir: path.join(tmp, 'updates-bad'),
    fetchFn: mockFetch({ digest: `sha256:${'0'.repeat(64)}` }),
  });
  await up.check();
  const s = await up.download();
  assert.equal(s.phase, 'error');
  assert.match(s.message, /校验没通过/);
  assert.ok(!fs.existsSync(path.join(tmp, 'updates-bad', 'ForgeDesk-1.5.0-portable.exe')));
  assert.ok(!fs.existsSync(path.join(tmp, 'updates-bad', 'ForgeDesk-1.5.0-portable.exe.part')));
});

await checkAsync('已是最新版不下载', async () => {
  const up = new ForgeUpdater({
    currentVersion: '1.5.0', mode: 'portable',
    updatesDir: path.join(tmp, 'updates-latest'), fetchFn: mockFetch(),
  });
  assert.equal((await up.check()).phase, 'uptodate');
});

await checkAsync('网络失败说人话不崩', async () => {
  const up = new ForgeUpdater({
    currentVersion: '1.4.1', mode: 'portable',
    updatesDir: path.join(tmp, 'updates-net'),
    fetchFn: async () => { throw new Error('fetch failed'); },
  });
  const s = await up.check();
  assert.equal(s.phase, 'error');
  assert.match(s.message, /连不上/);
});

// ---- 换 exe 脚本 ----
check('swap 脚本含等待/备份/回滚/重启且不碰数据目录', () => {
  const script = buildSwapScript({
    pid: 1234,
    currentExe: "D:\\Apps\\ForgeDesk-1.4.1-portable.exe",
    newExe: "D:\\Apps\\ForgeDesk-data\\updates\\ForgeDesk-1.5.0-portable.exe",
  });
  assert.match(script, /Wait-Process -Id \$pidToWait/);
  assert.match(script, /\.bak/);
  assert.match(script, /Rename-Item \$bak \$current/); // 回滚
  assert.match(script, /Start-Process \$current/);
  assert.ok(!/ForgeDesk-data.*Remove|Remove.*ForgeDesk-data/.test(script));
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${passed} checks passed`);
