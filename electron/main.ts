import { BrowserWindow, app, clipboard, dialog, ipcMain, nativeImage, shell } from 'electron';
import path from 'node:path';
import { Store } from './store';
import { ViewManager } from './viewManager';
import { exportBackup, importBackup } from './backup';
import { parseSkillBundle } from './skillBundle';
import { hashPin, verifyPin } from './pin';
import { clearLocationPointer, setupUserData, writeLocationPointer, type DataDirInfo } from './paths';
import { dirSizeBytes, ensureWritableDir, validateDataDirTarget } from './storageLogic';
import fs from 'node:fs';
import { ControlServer, type ControlInfo } from './controlServer';
import { deriveBackends } from './backendRegistry';
import { JobStore } from './jobStore';
import { EventLog } from './eventLog';
import { EmployeeStore } from './employeeStore';
import type { Account, BoardData, StorageInfo } from './types';
import { DEFAULT_URL } from './types';
import { buildPlan, fillPrev, parseMentions, type GroupMode } from './groupLogic';
import { sendViaReverse } from './reverseChannel';
import { ForgeUpdater } from './updater';
import type { InstallMode } from './updateLogic';

// 便携数据目录：必须在 app ready / 任何 session 访问之前决定 userData
const dataDir: DataDirInfo = setupUserData();
console.log(`[ForgeDesk] data dir mode=${dataDir.mode} userData=${dataDir.userDataDir} exeDir=${dataDir.exeDir}${dataDir.note ? ` (${dataDir.note})` : ''}`);

// 渲染优化：硬件加速默认开（不 disable），GPU 光栅化 + zero-copy 减少合成卡顿
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-zero-copy');

let win: BrowserWindow | null = null;
let store: Store;
let views: ViewManager;
let locked = false;
let control: ControlServer | null = null;
// 工单/事件台账实例（userData 目录，跨控制接口开关复用；不进 pushState）
let jobStore: JobStore | null = null;
let eventLog: EventLog | null = null;
let employeeStore: EmployeeStore | null = null;
let updater: ForgeUpdater | null = null;

function installMode(): InstallMode {
  if (!app.isPackaged || process.defaultApp) return 'dev';
  return process.env.PORTABLE_EXECUTABLE_DIR ? 'portable' : 'nsis';
}

function getUpdater(): ForgeUpdater {
  if (!updater) {
    updater = new ForgeUpdater({
      currentVersion: app.getVersion(),
      mode: installMode(),
      updatesDir: path.join(dataDir.userDataDir, 'updates'),
      portableExePath:
        process.env.PORTABLE_EXECUTABLE_FILE ??
        (process.env.PORTABLE_EXECUTABLE_DIR
          ? path.join(process.env.PORTABLE_EXECUTABLE_DIR, `ForgeDesk-${app.getVersion()}-portable.exe`)
          : null),
      onState: (state) => {
        if (win && !win.isDestroyed()) win.webContents.send('update:event', state);
      },
      quitApp: () => app.quit(),
    });
  }
  return updater;
}

function controlInfo(): ControlInfo & { mode: string; migratedFrom?: string } {
  const base: ControlInfo = control
    ? control.info()
    : {
        enabled: false,
        port: null,
        tokenPath: path.join(dataDir.userDataDir, 'control-token.txt'),
        userDataDir: dataDir.userDataDir,
        exeDir: dataDir.exeDir,
      };
  return { ...base, mode: dataDir.mode, migratedFrom: dataDir.migratedFrom };
}

function storageInfo(): StorageInfo {
  return {
    currentDir: dataDir.userDataDir,
    mode: dataDir.mode,
    defaultDataDir: dataDir.defaultDataDir,
    exeDir: dataDir.exeDir,
    isCustom: dataDir.mode === 'custom',
    pointerFile: dataDir.pointerFile,
    migratedFrom: dataDir.migratedFrom,
    pendingMigration: dataDir.pendingMigration,
    migrationError: dataDir.migrationError,
    downloadDir: store?.get().settings.downloadDir ?? '',
    systemDownloadDir: app.getPath('downloads'),
    version: app.getVersion(),
  };
}

async function syncControlServer(): Promise<void> {
  const enabled = store.get().settings.controlEnabled !== false;
  if (enabled && !control) {
    jobStore ??= JobStore.inDir(dataDir.userDataDir);
    eventLog ??= EventLog.inDir(dataDir.userDataDir);
    employeeStore ??= EmployeeStore.inDir(dataDir.userDataDir);
    control = new ControlServer({
      version: app.getVersion(),
      exeDir: dataDir.exeDir,
      userDataDir: dataDir.userDataDir,
      listAccounts: () => views.listAccountStates(),
      getActiveId: () => views.getActiveId(),
      activate: (id) => {
        if (!views.hasAccount(id)) return false;
        activateAccount(id);
        return true;
      },
      getWebContents: (id) => views.getWebContents(id),
      isLoggedOut: (id) => views.isLoggedOut(id),
      isLocked: () => locked,
      fileRoots: () => store.get().settings.fileRoots ?? [],
      listBackends: () =>
        deriveBackends({
          accounts: store.get().accounts,
          states: views.listAccountStates(),
          runtimes: views.runtimeStates(),
          cooldowns: store.get().cooldowns,
          activeId: views.getActiveId(),
          locked,
          fileRoots: [dataDir.exeDir, ...(store.get().settings.fileRoots ?? [])],
        }),
      jobs: jobStore,
      events: eventLog,
      employees: employeeStore,
    });
    try {
      await control.start();
    } catch (err) {
      console.error('[ForgeDesk] control API failed to start:', err);
      control = null;
    }
  } else if (!enabled && control) {
    control.stop();
    control = null;
  }
  pushState();
}

let lastPushedJson = '';
function pushState(): void {
  if (!win || win.isDestroyed()) return;
  const data = store.get();
  const payload = {
    accounts: data.accounts,
    settings: data.settings,
    cooldowns: data.cooldowns,
    activeAccountId: views.getActiveId(),
    split: views.getSplit(),
    runtime: views.runtimeStates(),
    memory: views.memorySummary(store.get().settings.memoryBudgetMB ?? 0),
    locked,
    pinSet: Boolean(data.pinHash),
    control: controlInfo(),
    version: app.getVersion(),
  };
  // 内容没变不推送，避免渲染层无谓全量重渲染（内存读数变化除外，它本身会让 JSON 不同）
  const json = JSON.stringify(payload);
  if (json === lastPushedJson) return;
  lastPushedJson = json;
  win.webContents.send('state:push', payload);
}

function newId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 480,
    minHeight: 600,
    backgroundColor: '#0c0c0e',
    title: 'ForgeDesk',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file://') && !url.startsWith('http://localhost')) e.preventDefault();
  });

  views = new ViewManager(win, {
    onLoginLost: (account) => {
      views.notify('ForgeDesk · 掉登录提醒', `账号「${account.name}」似乎已退出登录，请重新登录。`);
    },
    onProfile: () => pushState(),
    onStateChanged: () => pushState(),
    onShortcutInput: (input) => handleShortcut(input),
    getDownloadDir: () => store.get().settings.downloadDir ?? '',
    onDownload: (info) => {
      // 事件日志脱敏：只记状态与文件名长度，不记 URL/文件名正文
      eventLog ??= EventLog.inDir(dataDir.userDataDir);
      eventLog.append({
        type: 'download',
        accountId: info.accountId,
        length: info.filename.length,
        outcome: info.state === 'completed' ? 'ok' : info.state === 'fallback' ? 'rejected' : 'error',
        errorCode: info.state === 'completed' ? undefined : info.state,
      });
      if (win && !win.isDestroyed()) win.webContents.send('download:event', info);
    },
  });
  views.setAccounts(store.get().accounts);

  const data = store.get();
  locked = data.settings.pinEnabled && data.settings.lockOnStart && Boolean(data.pinHash);
  if (!locked) {
    const first = data.accounts.find((a) => a.id === data.activeAccountId) ?? data.accounts[0];
    if (first) views.activate(first.id);
    if (data.split?.rightId) views.setSplit(data.split.rightId, data.split.ratio);
  }

  if (process.env.VITE_DEV_SERVER_URL) {
    void win.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else if (app.isPackaged) {
    void win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  } else {
    void win.loadURL('http://localhost:5173');
  }

  win.webContents.on('before-input-event', (_e, input) => {
    handleShortcut(input);
  });
  win.on('closed', () => {
    win = null;
  });
}

function handleShortcut(input: Electron.Input): void {
  if (input.type !== 'keyDown' || locked) return;
  const mod = input.control || input.meta;
  if (!mod) return;
  const key = input.key.toLowerCase();
  const data = store.get();
  if (/^[1-9]$/.test(key)) {
    const account = data.accounts[Number(key) - 1];
    if (account) activateAccount(account.id);
  } else if (key === 'tab') {
    const ids = data.accounts.map((a) => a.id);
    if (ids.length < 2) return;
    const idx = ids.indexOf(views.getActiveId() ?? '');
    const next = ids[(idx + (input.shift ? -1 : 1) + ids.length) % ids.length];
    activateAccount(next);
  } else if (key === 'f') {
    win?.webContents.send('shortcut', 'find');
  } else if (key === 'r') {
    views.reloadActive();
  } else if (key === '=' || key === '+') {
    views.zoomActive(0.5);
  } else if (key === '-') {
    views.zoomActive(-0.5);
  } else if (key === '0') {
    views.zoomActive('reset');
  } else if (key === 'm') {
    const mini = views.toggleMini();
    win?.webContents.send('shortcut', 'mini', mini ? 1 : 0);
  }
}

function activateAccount(id: string): void {
  views.activate(id);
  store.update((d) => {
    d.activeAccountId = id;
  });
  pushState();
}

function checkCooldowns(): void {
  const now = Date.now();
  const data = store.get();
  const expired = data.cooldowns.filter((c) => c.endsAt <= now);
  if (!expired.length) return;
  for (const c of expired) {
    const account = data.accounts.find((a) => a.id === c.accountId);
    views.notify('ForgeDesk · 冷却结束', `账号「${account?.name ?? c.accountId}」的 ${c.minutes} 分钟冷却已结束。`);
  }
  store.update((d) => {
    d.cooldowns = d.cooldowns.filter((c) => c.endsAt > now);
  });
  pushState();
}

function registerIpc(): void {
  ipcMain.handle('state:get', () => {
    const data = store.get();
    return {
      accounts: data.accounts,
      settings: data.settings,
      cooldowns: data.cooldowns,
      activeAccountId: views.getActiveId(),
      split: views.getSplit(),
      runtime: views.runtimeStates(),
      memory: views.memorySummary(store.get().settings.memoryBudgetMB ?? 0),
      locked,
      pinSet: Boolean(data.pinHash),
      control: controlInfo(),
      version: app.getVersion(),
    };
  });

  ipcMain.handle('account:add', (_e, input: { name: string; note: string; url: string; proxy?: string; tier?: 'main' | 'alt'; quotaNote?: string; resetAt?: number }) => {
    const account: Account = {
      id: newId(),
      name: input.name.trim() || '未命名账号',
      note: input.note ?? '',
      url: (input.url || '').trim() || DEFAULT_URL,
      pinned: false,
      proxy: (input.proxy || '').trim() || undefined,
      tier: input.tier === 'alt' ? 'alt' : 'main',
      quotaNote: input.quotaNote?.trim() || undefined,
      resetAt: input.resetAt && input.resetAt > 0 ? input.resetAt : undefined,
      createdAt: Date.now(),
    };
    store.update((d) => d.accounts.push(account));
    views.setAccounts(store.get().accounts);
    activateAccount(account.id);
    return account;
  });

  ipcMain.handle('account:update', (_e, id: string, patch: Partial<Account>) => {
    store.update((d) => {
      const a = d.accounts.find((x) => x.id === id);
      if (a) Object.assign(a, patch, { id: a.id });
    });
    views.setAccounts(store.get().accounts);
    pushState();
  });

  ipcMain.handle('account:remove', (_e, id: string) => {
    store.update((d) => {
      d.accounts = d.accounts.filter((a) => a.id !== id);
      d.cooldowns = d.cooldowns.filter((c) => c.accountId !== id);
      if (d.activeAccountId === id) d.activeAccountId = d.accounts[0]?.id ?? null;
      if (d.split?.rightId === id) d.split = null;
    });
    views.setAccounts(store.get().accounts);
    const next = store.get().accounts[0];
    if (next) activateAccount(next.id);
    pushState();
  });

  ipcMain.handle('view:activate', (_e, id: string) => activateAccount(id));
  ipcMain.handle('view:split', (_e, rightId: string | null, ratio?: number) => {
    views.setSplit(rightId, ratio ?? 0.5);
    store.update((d) => {
      d.split = rightId ? { leftId: views.getActiveId(), rightId, ratio: ratio ?? 0.5 } : null;
    });
    pushState();
  });
  ipcMain.handle('view:splitRatio', (_e, ratio: number) => {
    views.setSplitRatio(ratio);
    // 拖动中高频调用：只改内存，防抖落盘，避免每帧同步写文件卡住主进程
    const data = store.get();
    if (data.split) data.split.ratio = ratio;
    store.saveSoon();
  });
  ipcMain.handle('view:hibernate', (_e, id: string) => views.hibernate(id));
  ipcMain.handle('view:reload', () => views.reloadActive());
  ipcMain.handle('view:zoom', (_e, delta: number | 'reset') => views.zoomActive(delta));
  ipcMain.handle('view:find', (_e, text: string, forward?: boolean) => views.findInActive(text, forward ?? true));
  ipcMain.handle('view:mini', () => views.toggleMini());
  ipcMain.handle('view:overlay', (_e, open: boolean) => views.setOverlay(open));

  // 无限画板：布局存 store.board；员工/工单台账只读投影给渲染层生成节点。
  // 台账实例与控制接口共用同一份（文件型存储，控制接口关着时也安全实例化）。
  ipcMain.handle('board:get', () => {
    jobStore ??= JobStore.inDir(dataDir.userDataDir);
    employeeStore ??= EmployeeStore.inDir(dataDir.userDataDir);
    return {
      board: store.get().board,
      employees: employeeStore.list().map((e) => ({
        handle: e.handle,
        displayName: e.displayName,
        role: e.role,
        accountId: e.accountId,
        taskSeq: e.taskSeq,
        concurrency: e.concurrency,
      })),
      jobs: jobStore
        .list()
        .slice(-30)
        .map((j) => ({
          id: j.id,
          title: j.title,
          prompt: j.prompt.slice(0, 200),
          status: j.status,
          backendId: j.backendId,
          createdAt: j.createdAt,
        })),
    };
  });
  ipcMain.handle('board:save', (_e, board: BoardData) => {
    // 渲染层是唯一写入方；只做形状与规模兜底，坏数据不落盘。
    if (!board || board.version !== 1 || !Array.isArray(board.nodes) || !Array.isArray(board.edges)) return false;
    if (board.nodes.length > 2000 || board.edges.length > 4000) return false;
    const data = store.get();
    data.board = board;
    store.saveSoon(600);
    return true;
  });
  ipcMain.handle('board:dispatch', (_e, input: { title?: string; prompt: string; backendId?: string | null }) => {
    jobStore ??= JobStore.inDir(dataDir.userDataDir);
    const prompt = (input.prompt ?? '').trim();
    if (!prompt) return null;
    const { job } = jobStore.enqueue({
      idempotencyKey: `board-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
      prompt,
      title: input.title?.trim() || prompt.slice(0, 40),
      backendId: input.backendId ?? null,
    });
    return {
      id: job.id,
      title: job.title,
      prompt: job.prompt.slice(0, 200),
      status: job.status,
      backendId: job.backendId,
      createdAt: job.createdAt,
    };
  });

  // 短剧分镜：本地媒体选择/预览数据/一集导入导出。文件只引用本地路径，
  // 预览 dataURL 按需现读不落盘（粘贴图缩略除外，由渲染层降采样后存画板）。
  const MEDIA_MIME: Record<string, string> = {
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
    '.gif': 'image/gif', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
  };
  ipcMain.handle('board:pickMedia', async (_e, kind: 'image' | 'video') => {
    if (!win) return null;
    const result = await dialog.showOpenDialog(win, {
      title: kind === 'image' ? '选择定妆/参考图' : '选择成片文件回填',
      properties: ['openFile'],
      filters: kind === 'image'
        ? [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }]
        : [{ name: '视频', extensions: ['mp4', 'webm', 'mov', 'mkv'] }],
    });
    const filePath = result.canceled ? '' : result.filePaths[0];
    if (!filePath) return null;
    let thumb: string | undefined;
    if (kind === 'image') {
      const img = nativeImage.createFromPath(filePath);
      if (!img.isEmpty()) {
        const { width } = img.getSize();
        thumb = (width > 360 ? img.resize({ width: 360 }) : img).toDataURL();
      }
    }
    return { path: filePath, name: path.basename(filePath), thumb };
  });
  ipcMain.handle('board:mediaData', (_e, filePath: string) => {
    // 成片预览：现读现给，64MB 上限防爆内存；超限/不存在如实返回 null，渲染层提示用外部播放器打开。
    try {
      const mime = MEDIA_MIME[path.extname(filePath).toLowerCase()];
      if (!mime) return null;
      const stat = fs.statSync(filePath);
      if (!stat.isFile() || stat.size > 64 * 1024 * 1024) return null;
      return `data:${mime};base64,${fs.readFileSync(filePath).toString('base64')}`;
    } catch {
      return null;
    }
  });
  ipcMain.handle('board:openPath', async (_e, filePath: string) => {
    if (!filePath || !fs.existsSync(filePath)) return '文件不存在';
    return shell.openPath(filePath);
  });
  ipcMain.handle('board:exportEpisode', async (_e, input: { suggestedName: string; json: string }) => {
    if (!win) return null;
    const result = await dialog.showSaveDialog(win, {
      title: '导出一集分镜 JSON',
      defaultPath: input.suggestedName || 'episode.json',
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePath) return null;
    fs.writeFileSync(result.filePath, input.json, 'utf8');
    return result.filePath;
  });
  ipcMain.handle('board:importEpisode', async () => {
    if (!win) return null;
    const result = await dialog.showOpenDialog(win, {
      title: '导入一集分镜 JSON',
      properties: ['openFile'],
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    const filePath = result.canceled ? '' : result.filePaths[0];
    if (!filePath) return null;
    try {
      return { path: filePath, data: JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown };
    } catch (err) {
      return { path: filePath, error: err instanceof Error ? err.message : String(err) };
    }
  });

  // 群聊协作：四模式派活。主号永远网页通道；逆向只放行显式小号（groupLogic 硬门+reverseChannel 复检）。
  ipcMain.handle(
    'group:dispatch',
    async (
      _e,
      input: { mode: GroupMode; memberIds: string[]; prompt: string; reverseEnabled?: boolean },
    ) => {
      const accounts = store.get().accounts;
      const members = input.memberIds
        .map((id) => accounts.find((a) => a.id === id))
        .filter((a): a is Account => Boolean(a))
        .map((a) => ({ id: a.id, name: a.name, tier: a.tier }));
      const { targets, body } = parseMentions(input.prompt ?? '', members);
      if (!body || targets.length === 0) return { ok: false, error: '没有可派活的成员或正文为空', steps: [] };
      const plan = buildPlan(input.mode, targets, body, input.reverseEnabled === true);
      const emit = (payload: unknown) => win?.webContents.send('group:event', payload);
      const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
      // 等回复：页面文本变化后稳定约 6 秒视为回复完成（尽力而为，抓不到不冒充）
      const waitReply = async (accountId: string, before: string): Promise<string> => {
        let last = before;
        let stable = 0;
        for (let i = 0; i < 50; i++) {
          await sleep(3000);
          const now = await views.readPageText(accountId);
          if (now !== last) { last = now; stable = 0; }
          else if (now !== before && ++stable >= 2) break;
        }
        if (last === before) return '';
        // 取新增尾部作为回复（粗粒度：去掉共同前缀）
        let i = 0;
        while (i < Math.min(before.length, last.length) && before[i] === last[i]) i++;
        return last.slice(i).trim().slice(-6000);
      };
      const results: { accountId: string; name: string; role: string; channel: string; ok: boolean; attempts: number; error?: string; reply?: string }[] = [];
      const runStep = async (step: (typeof plan)[number], prev: string) => {
        emit({ type: 'step-start', accountId: step.accountId, name: step.name, role: step.role, channel: step.channel });
        const text = step.dependsOnPrev ? fillPrev(step.prompt, prev) : step.prompt;
        let res: { ok: boolean; error?: string } = { ok: false, error: '未发送' };
        let reply = '';
        let attempts = 0;
        // 网页通道发送失败自动重试 1 次（页面未就绪/输入框未挂载是常见瞬时失败）；
        // 逆向通道失败不重试（适配器未接时重试只会重复报错）。
        const maxAttempts = step.channel === 'reverse' ? 1 : 2;
        while (attempts < maxAttempts) {
          attempts++;
          if (attempts > 1) {
            emit({ type: 'step-retry', accountId: step.accountId, name: step.name, attempts });
            await sleep(2000);
          }
          if (step.channel === 'reverse') {
            const account = accounts.find((a) => a.id === step.accountId)!;
            try { res = await sendViaReverse(account, text); }
            catch (e) { res = { ok: false, error: e instanceof Error ? e.message : String(e) }; }
          } else {
            const before = step.dependsOnPrev || plan.length > 1 ? await views.readPageText(step.accountId) : '';
            res = await views.sendPromptTo(step.accountId, text);
            if (res.ok && input.mode !== 'parallel') reply = await waitReply(step.accountId, before);
          }
          if (res.ok) break;
        }
        const out = { accountId: step.accountId, name: step.name, role: step.role, channel: step.channel, ok: res.ok, attempts, error: res.error, reply: reply || undefined };
        results.push(out);
        // 事件日志只记元数据（账号/结果/尝试次数），不记正文
        eventLog ??= EventLog.inDir(dataDir.userDataDir);
        eventLog.append({
          type: 'group.dispatch',
          accountId: step.accountId,
          route: input.mode,
          count: attempts,
          outcome: res.ok ? 'ok' : 'error',
          errorCode: res.ok ? undefined : 'send_failed',
        });
        emit({ type: 'step-done', ...out });
        return reply;
      };
      if (input.mode === 'parallel') {
        await Promise.all(plan.map((step) => runStep(step, '')));
      } else {
        let prev = '';
        for (const step of plan) prev = (await runStep(step, prev)) || prev;
      }
      emit({ type: 'all-done' });
      return { ok: results.every((r) => r.ok), steps: results };
    },
  );

  ipcMain.handle('cooldown:set', (_e, id: string, minutes: number) => {
    store.update((d) => {
      d.cooldowns = d.cooldowns.filter((c) => c.accountId !== id);
      d.cooldowns.push({ accountId: id, minutes, endsAt: Date.now() + minutes * 60_000 });
    });
    pushState();
  });
  ipcMain.handle('cooldown:clear', (_e, id: string) => {
    store.update((d) => {
      d.cooldowns = d.cooldowns.filter((c) => c.accountId !== id);
    });
    pushState();
  });

  ipcMain.handle(
    'settings:update',
    (
      _e,
      patch: Partial<{
        autoHibernateMinutes: number;
        memoryBudgetMB: number;
        pinEnabled: boolean;
        lockOnStart: boolean;
        controlEnabled: boolean;
        fileRoots: string[];
        downloadDir: string;
      }>,
    ) => {
      store.update((d) => Object.assign(d.settings, patch));
      void syncControlServer();
      pushState();
    },
  );

  ipcMain.handle('control:pickRoot', async () => {
    if (!win) return null;
    const result = await dialog.showOpenDialog(win, {
      title: '选择文件代理白名单目录',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    return result.filePaths[0];
  });

  // ---- 存储位置（数据目录 + 下载目录；改数据位置只能经本地 UI） ----
  ipcMain.handle('storage:getInfo', () => storageInfo());
  ipcMain.handle('storage:dirSize', () => dirSizeBytes(dataDir.userDataDir));
  ipcMain.handle('storage:openDataDir', async () => {
    fs.mkdirSync(dataDir.userDataDir, { recursive: true });
    return shell.openPath(dataDir.userDataDir);
  });
  ipcMain.handle('storage:openDownloadDir', async () => {
    const dir = (store.get().settings.downloadDir ?? '').trim() || app.getPath('downloads');
    fs.mkdirSync(dir, { recursive: true });
    return shell.openPath(dir);
  });

  // 选目标并校验；不写指针，UI 二次确认后调 apply
  ipcMain.handle('storage:pickDataDir', async () => {
    if (!win) return null;
    if (!app.isPackaged) return { error: '开发模式不支持更改数据存储位置' };
    const result = await dialog.showOpenDialog(win, {
      title: '选择数据存储位置（账号/登录/工单将迁到这里）',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    const target = result.filePaths[0];
    const validation = validateDataDirTarget(dataDir.userDataDir, target);
    if (!validation.ok) return { error: validation.error, path: target };
    return { path: target, hasExistingData: validation.hasExistingData };
  });

  const applyDataDir = (target: string, confirmedExisting: boolean) => {
    if (!app.isPackaged) return { error: '开发模式不支持更改数据存储位置' };
    const validation = validateDataDirTarget(dataDir.userDataDir, target);
    if (!validation.ok) return { error: validation.error };
    if (validation.hasExistingData && !confirmedExisting) {
      return { needsConfirm: true, hasExistingData: true, path: target };
    }
    try {
      const pointerFile = writeLocationPointer(dataDir, {
        dataDir: path.resolve(target),
        pendingMigrationFrom: dataDir.userDataDir,
      });
      dataDir.pointerFile = pointerFile;
      dataDir.pendingMigration = { from: dataDir.userDataDir, to: path.resolve(target) };
      dataDir.migrationError = undefined;
      return { ok: true, pendingMigration: dataDir.pendingMigration, hasExistingData: validation.hasExistingData };
    } catch (err) {
      return { error: String(err) };
    }
  };
  ipcMain.handle('storage:applyDataDir', (_e, target: string, confirmedExisting?: boolean) =>
    applyDataDir(String(target ?? ''), confirmedExisting === true),
  );
  ipcMain.handle('storage:restoreDefaultDataDir', (_e, confirmedExisting?: boolean) => {
    if (path.resolve(dataDir.userDataDir) === path.resolve(dataDir.defaultDataDir)) {
      clearLocationPointer(dataDir);
      dataDir.pendingMigration = undefined;
      dataDir.migrationError = undefined;
      return { ok: true, alreadyDefault: true };
    }
    return applyDataDir(dataDir.defaultDataDir, confirmedExisting === true);
  });
  ipcMain.handle('storage:cancelPendingMigration', () => {
    // 取消待迁移：指针改为指向当前目录（自定义位置保持），不再迁移
    try {
      if (path.resolve(dataDir.userDataDir) === path.resolve(dataDir.defaultDataDir)) {
        clearLocationPointer(dataDir);
      } else {
        dataDir.pointerFile = writeLocationPointer(dataDir, { dataDir: dataDir.userDataDir });
      }
      dataDir.pendingMigration = undefined;
      dataDir.migrationError = undefined;
      return { ok: true };
    } catch (err) {
      return { error: String(err) };
    }
  });
  ipcMain.handle('app:restart', () => {
    app.relaunch();
    app.exit(0);
  });

  ipcMain.handle('storage:pickDownloadDir', async () => {
    if (!win) return null;
    const result = await dialog.showOpenDialog(win, {
      title: '选择下载保存位置',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    const dir = result.filePaths[0];
    if (!ensureWritableDir(dir)) return { error: '所选文件夹不可写' };
    store.update((d) => {
      d.settings.downloadDir = dir;
    });
    pushState();
    return { path: dir };
  });
  ipcMain.handle('storage:clearDownloadDir', () => {
    store.update((d) => {
      d.settings.downloadDir = '';
    });
    pushState();
    return { ok: true };
  });

  ipcMain.handle('pin:set', (_e, pin: string) => {
    if (!/^\d{4,8}$/.test(pin)) throw new Error('PIN 须为 4–8 位数字');
    store.update((d) => {
      d.pinHash = hashPin(pin);
      d.settings.pinEnabled = true;
    });
    pushState();
  });
  ipcMain.handle('pin:verify', (_e, pin: string) => {
    const ok = verifyPin(pin, store.get().pinHash);
    if (ok) {
      locked = false;
      const data = store.get();
      const first = data.accounts.find((a) => a.id === data.activeAccountId) ?? data.accounts[0];
      if (first) views.activate(first.id);
    }
    pushState();
    return ok;
  });
  ipcMain.handle('pin:lock', () => {
    if (store.get().pinHash) locked = true;
    pushState();
  });

  ipcMain.handle('backup:export', async () => {
    if (!win) return null;
    const result = await dialog.showSaveDialog(win, {
      title: '导出 ForgeDesk 环境备份',
      defaultPath: `forge-desk-backup-${new Date().toISOString().slice(0, 10)}.zip`,
      filters: [{ name: 'ZIP', extensions: ['zip'] }],
    });
    if (result.canceled || !result.filePath) return null;
    return exportBackup(result.filePath, store.get());
  });

  ipcMain.handle('backup:import', async () => {
    if (!win) return null;
    const result = await dialog.showOpenDialog(win, {
      title: '导入 ForgeDesk 环境备份',
      filters: [{ name: 'ZIP', extensions: ['zip'] }],
      properties: ['openFile'],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    const data = importBackup(result.filePaths[0]); // 内部先校验 manifest
    const keepPin = store.get().pinHash;
    store.update((d) => {
      d.accounts = data.accounts;
      // 旧备份可能没有新字段，补默认值
      d.settings = { controlEnabled: true, fileRoots: [], downloadDir: '', ...(data.settings as Partial<typeof data.settings>) } as typeof data.settings;
      d.cooldowns = data.cooldowns ?? [];
      d.activeAccountId = data.activeAccountId;
      d.split = data.split;
      d.pinHash = keepPin; // 备份不含 PIN，保留本机 PIN
    });
    views.setAccounts(store.get().accounts);
    const first = store.get().accounts[0];
    if (first) activateAccount(first.id);
    pushState();
    return { accounts: store.get().accounts.length };
  });

  ipcMain.handle('skill:pick', async () => {
    if (!win) return null;
    const result = await dialog.showOpenDialog(win, {
      title: '选择技能包 zip',
      filters: [{ name: 'ZIP', extensions: ['zip'] }],
      properties: ['openFile'],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    return parseSkillBundle(result.filePaths[0]);
  });

  ipcMain.handle('skill:fill', async (_e, text: string) => {
    const ok = await views.fillPrompt(text);
    if (!ok) clipboard.writeText(text);
    return ok;
  });
  ipcMain.handle('update:getState', () => getUpdater().getState());
  ipcMain.handle('update:check', () => getUpdater().check());
  ipcMain.handle('update:download', () => getUpdater().download());
  ipcMain.handle('update:apply', () => getUpdater().applyAndRestart());
  ipcMain.handle('clipboard:write', (_e, text: string) => clipboard.writeText(text));
  ipcMain.handle('shell:open', (_e, url: string) => shell.openExternal(url));
}

app.whenReady().then(() => {
  store = new Store();
  registerIpc();
  createWindow();
  void syncControlServer();
  setInterval(checkCooldowns, 15_000);
  setInterval(
    () => views.autoHibernate(store.get().settings.autoHibernateMinutes, store.get().settings.memoryBudgetMB ?? 0),
    60_000,
  );
  setInterval(pushState, 30_000); // 内存读数刷新（降频，内容不变时 pushState 内部去重）
  // 启动后静默检查更新：有新版才在界面提示，失败不打扰
  setTimeout(() => { void getUpdater().check(); }, 8_000);
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  control?.stop();
  control = null;
});
