// ForgeDesk auto-updater (main process).
//
// Flow: check GitHub latest release -> user confirms -> download asset to
// <userData>/updates/ with progress -> sha256 verify against the digest
// GitHub reports -> user confirms restart -> apply:
//   portable: a small PowerShell helper waits for this process to exit,
//             renames the running exe to .bak, moves the new exe into its
//             place (same filename, shortcuts keep working), relaunches.
//             On any failure it restores the .bak. ForgeDesk-data next to
//             the exe is never touched.
//   nsis:     launch the downloaded installer (silent) and quit.
//   dev:      check/download logic runs, apply is refused with a message.
// Any failure before apply leaves the current version untouched.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  UPDATE_API_URL,
  friendlyUpdateError,
  planUpdate,
  type InstallMode,
  type ReleaseInfo,
  type UpdatePlan,
} from './updateLogic';

export type UpdatePhase =
  | 'idle' | 'checking' | 'uptodate' | 'available'
  | 'downloading' | 'ready' | 'applying' | 'error';

export interface UpdateState {
  phase: UpdatePhase;
  currentVersion: string;
  latestVersion?: string;
  percent?: number;
  message?: string;
  notes?: string;
  releaseUrl?: string;
  mode: InstallMode;
}

export interface UpdaterDeps {
  currentVersion: string;
  mode: InstallMode;
  /** Directory for downloaded update files (inside userData). */
  updatesDir: string;
  /** Portable: full path of the exe the user actually launched. */
  portableExePath?: string | null;
  fetchFn?: typeof fetch;
  onState?: (s: UpdateState) => void;
  /** Called right before quitting to apply; main wires this to app.quit. */
  quitApp?: () => void;
}

export async function sha256File(file: string): Promise<string> {
  const hash = crypto.createHash('sha256');
  await new Promise<void>((resolve, reject) => {
    const rs = fs.createReadStream(file);
    rs.on('data', (chunk) => hash.update(chunk as Buffer));
    rs.on('end', resolve);
    rs.on('error', reject);
  });
  return hash.digest('hex');
}

export class ForgeUpdater {
  private deps: Required<Omit<UpdaterDeps, 'portableExePath'>> & { portableExePath: string | null };
  private state: UpdateState;
  private plan: UpdatePlan | null = null;
  private downloadedFile: string | null = null;
  private busy = false;

  constructor(deps: UpdaterDeps) {
    this.deps = {
      fetchFn: deps.fetchFn ?? fetch,
      onState: deps.onState ?? (() => {}),
      quitApp: deps.quitApp ?? (() => {}),
      portableExePath: deps.portableExePath ?? null,
      currentVersion: deps.currentVersion,
      mode: deps.mode,
      updatesDir: deps.updatesDir,
    };
    this.state = { phase: 'idle', currentVersion: deps.currentVersion, mode: deps.mode };
  }

  getState(): UpdateState {
    return { ...this.state };
  }

  private set(patch: Partial<UpdateState>): UpdateState {
    this.state = { ...this.state, ...patch };
    this.deps.onState(this.getState());
    return this.getState();
  }

  /** Check only; never downloads. Safe to call on startup. */
  async check(): Promise<UpdateState> {
    if (this.busy) return this.getState();
    this.busy = true;
    this.set({ phase: 'checking', message: undefined, percent: undefined });
    try {
      const res = await this.deps.fetchFn(UPDATE_API_URL, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'ForgeDesk-Updater' },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const release = (await res.json()) as ReleaseInfo;
      this.plan = planUpdate(this.deps.currentVersion, release, this.deps.mode);
      if (!this.plan.available) {
        return this.set({
          phase: 'uptodate',
          latestVersion: this.plan.latestVersion,
          message: `已是最新版 v${this.deps.currentVersion}`,
        });
      }
      return this.set({
        phase: 'available',
        latestVersion: this.plan.latestVersion,
        notes: this.plan.notes,
        releaseUrl: this.plan.releaseUrl,
        message: `有新版 v${this.plan.latestVersion}`,
      });
    } catch (err) {
      return this.set({ phase: 'error', message: friendlyUpdateError(err) });
    } finally {
      this.busy = false;
    }
  }

  /** Download + verify the planned asset. Keeps old version untouched. */
  async download(): Promise<UpdateState> {
    if (this.busy) return this.getState();
    if (!this.plan?.available || !this.plan.asset) {
      const s = await this.check();
      if (s.phase !== 'available' || !this.plan?.asset) return s;
    }
    const plan = this.plan;
    const asset = plan.asset!;
    this.busy = true;
    this.set({ phase: 'downloading', percent: 0, message: `正在下载 v${plan.latestVersion}…` });
    try {
      fs.mkdirSync(this.deps.updatesDir, { recursive: true });
      const dest = path.join(this.deps.updatesDir, asset.name);
      const tmp = `${dest}.part`;
      const res = await this.deps.fetchFn(asset.browser_download_url, {
        headers: { 'User-Agent': 'ForgeDesk-Updater' },
        redirect: 'follow',
      });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      const total = Number(res.headers.get('content-length')) || asset.size || 0;
      let received = 0;
      const ws = fs.createWriteStream(tmp);
      const reader = (res.body as ReadableStream<Uint8Array>).getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        received += value.byteLength;
        await new Promise<void>((resolve, reject) =>
          ws.write(Buffer.from(value), (e) => (e ? reject(e) : resolve())));
        if (total > 0) this.set({ percent: Math.min(99, Math.floor((received / total) * 100)) });
      }
      await new Promise<void>((resolve, reject) => ws.end((e?: Error | null) => (e ? reject(e) : resolve())));
      if (asset.size && received !== asset.size) {
        fs.rmSync(tmp, { force: true });
        throw new Error(`校验失败：大小对不上（${received}/${asset.size}）`);
      }
      if (plan.sha256) {
        const actual = await sha256File(tmp);
        if (actual !== plan.sha256) {
          fs.rmSync(tmp, { force: true });
          throw new Error('sha256 校验失败');
        }
      }
      fs.rmSync(dest, { force: true });
      fs.renameSync(tmp, dest);
      this.downloadedFile = dest;
      return this.set({
        phase: 'ready',
        percent: 100,
        message: plan.sha256
          ? `v${plan.latestVersion} 已下载并校验通过，重启即可更新`
          : `v${plan.latestVersion} 已下载（更新源未提供校验值），重启即可更新`,
      });
    } catch (err) {
      return this.set({ phase: 'error', message: friendlyUpdateError(err) });
    } finally {
      this.busy = false;
    }
  }

  /**
   * Apply a downloaded update and quit. Portable swaps the exe via a
   * helper script after this process exits (with .bak rollback); NSIS
   * launches the installer. Returns state; on success the app quits.
   */
  applyAndRestart(): UpdateState {
    if (this.state.phase !== 'ready' || !this.downloadedFile || !fs.existsSync(this.downloadedFile)) {
      return this.set({ phase: 'error', message: '还没有下载好的新版，先点下载更新。' });
    }
    if (this.deps.mode === 'dev') {
      return this.set({ phase: 'error', message: '开发模式不能自动更新，打包版才行。' });
    }
    try {
      if (this.deps.mode === 'portable') {
        const exe = this.deps.portableExePath;
        if (!exe) throw new Error('找不到当前便携版 exe 的位置');
        const script = buildSwapScript({
          pid: process.pid,
          currentExe: exe,
          newExe: this.downloadedFile,
        });
        const scriptPath = path.join(this.deps.updatesDir, 'apply-update.ps1');
        fs.writeFileSync(scriptPath, script, 'utf8');
        const child = spawn(
          'powershell.exe',
          ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', scriptPath],
          { detached: true, stdio: 'ignore' },
        );
        child.unref();
      } else {
        const child = spawn(this.downloadedFile, ['/S'], { detached: true, stdio: 'ignore' });
        child.unref();
      }
      this.set({ phase: 'applying', message: '正在重启完成更新…' });
      setTimeout(() => this.deps.quitApp(), 300);
      return this.getState();
    } catch (err) {
      return this.set({ phase: 'error', message: friendlyUpdateError(err) });
    }
  }
}

/**
 * PowerShell swap helper (portable). Waits for the app to exit, backs the
 * old exe up to .bak, moves the new one in under the SAME filename, and
 * relaunches. Any failure restores the backup and relaunches the old exe,
 * so the user is never left without a working ForgeDesk. Data dir
 * (ForgeDesk-data next to the exe) is not touched.
 */
export function buildSwapScript(opts: { pid: number; currentExe: string; newExe: string }): string {
  const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
  return [
    `$ErrorActionPreference = 'Stop'`,
    `$pidToWait = ${opts.pid}`,
    `$current = ${q(opts.currentExe)}`,
    `$new = ${q(opts.newExe)}`,
    `$bak = "$current.bak"`,
    `try { Wait-Process -Id $pidToWait -Timeout 60 -ErrorAction SilentlyContinue } catch {}`,
    `Start-Sleep -Milliseconds 500`,
    `try {`,
    `  if (Test-Path $bak) { Remove-Item $bak -Force }`,
    `  Rename-Item $current $bak`,
    `  try {`,
    `    Move-Item $new $current`,
    `  } catch {`,
    `    Rename-Item $bak $current`,
    `    throw`,
    `  }`,
    `  try {`,
    `    Start-Process $current`,
    `  } catch {`,
    `    # New exe would not start: roll back to the backup and launch it`,
    `    Remove-Item $current -Force -ErrorAction SilentlyContinue`,
    `    Rename-Item $bak $current`,
    `    Start-Process $current`,
    `  }`,
    `} catch {`,
    `  if ((Test-Path $bak) -and -not (Test-Path $current)) { Rename-Item $bak $current }`,
    `  if (Test-Path $current) { Start-Process $current }`,
    `}`,
    ``,
  ].join('\r\n');
}
