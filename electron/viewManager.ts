import { BrowserWindow, Notification, WebContentsView, app, session, shell } from 'electron';
import fs from 'node:fs';
import type { Account, AccountRuntime } from './types';
import { uniqueDownloadPath } from './storageLogic';

export interface DownloadEventInfo {
  state: 'completed' | 'cancelled' | 'interrupted' | 'fallback';
  filename: string;
  accountId: string;
}

const SIDEBAR_WIDTH = 264;
const TOPBAR_HEIGHT = 48;

const ALLOWED_HOSTS = [
  'muse.ai',
  'meta.com',
  'facebook.com',
  'instagram.com',
  'accounts.google.com',
  'google.com',
  'appleid.apple.com',
  'apple.com',
  'github.com',
  'microsoftonline.com',
  'live.com',
  'grok.com',
  'x.ai',
  'gemini.google.com',
  'doubao.com',
  'chatgpt.com',
  'openai.com',
  'claude.ai',
  'anthropic.com',
];
const LOGIN_RE = /\/(login|signin|sign-in|auth|oauth|authorize)(\/|$|\?)/i;

// 广告追踪像素/ID 同步域名：静默拦截，绝不踢到系统浏览器
const TRACKER_HOSTS = [
  'tapad.com',
  'doubleclick.net',
  'googlesyndication.com',
  'googleadservices.com',
  'google-analytics.com',
  'googletagmanager.com',
  'snapchat.com',
  'sc-static.net',
  'adsrvr.org',
  'adnxs.com',
  'criteo.com',
  'taboola.com',
  'outbrain.com',
  'quantserve.com',
  'scorecardresearch.com',
  'demdex.net',
  'everesttech.net',
  'rlcdn.com',
  'bidswitch.net',
  'casalemedia.com',
  'smartadserver.com',
  'pubmatic.com',
  'rubiconproject.com',
  'openx.net',
  'indexww.com',
  'sharethrough.com',
  'yieldmo.com',
  'triplelift.com',
  '33across.com',
  'amazon-adsystem.com',
  'connect.facebook.net',
];

export function isTrackerUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (TRACKER_HOSTS.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`))) return true;
    // 通用 ID 同步/像素路径特征
    if (/^\/(idsync|pixel|px|sync|match)(\/|$)/i.test(u.pathname)) return true;
    if (u.hostname.startsWith('pixel.') || u.hostname.startsWith('sync.') || u.hostname.startsWith('idsync.')) return true;
    return false;
  } catch {
    return false;
  }
}

export function isAllowedUrl(raw: string, accountUrl?: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    if (ALLOWED_HOSTS.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`))) return true;
    // 账号自己填的网址域名自动放行（含子域名）
    if (accountUrl) {
      const a = new URL(accountUrl);
      const root = a.hostname.replace(/^www\./, '');
      if (u.hostname === a.hostname || u.hostname.endsWith(`.${root}`)) return true;
    }
    return false;
  } catch {
    return false;
  }
}

interface ViewEntry {
  view: WebContentsView;
  accountId: string;
  lastActiveAt: number;
  loggedOut: boolean;
  profileName: string | null;
  profileAvatar: string | null;
  lastScrapeAt: number;
}

export interface ViewManagerEvents {
  onLoginLost: (account: Account) => void;
  onProfile: (accountId: string, name: string | null, avatar: string | null) => void;
  onStateChanged: () => void;
  onShortcutInput: (input: Electron.Input) => void;
  /** 自定义下载保存位置；空字符串 = 系统默认行为。 */
  getDownloadDir?: () => string;
  onDownload?: (info: DownloadEventInfo) => void;
}

export class ViewManager {
  private entries = new Map<string, ViewEntry>();
  private accounts = new Map<string, Account>();
  private activeId: string | null = null;
  private splitRightId: string | null = null;
  private splitRatio = 0.5;
  private miniMode = false;
  private savedBounds: Electron.Rectangle | null = null;

  private layoutQueued = false;
  private downloadWiredSessions = new Set<string>();

  constructor(private win: BrowserWindow, private events: ViewManagerEvents) {
    // resize 高频触发：合并到下一帧再 layout，避免拖窗口时反复 setBounds
    win.on('resize', () => {
      if (this.layoutQueued) return;
      this.layoutQueued = true;
      setImmediate(() => {
        this.layoutQueued = false;
        this.layout();
      });
    });
  }

  setAccounts(accounts: Account[]): void {
    this.accounts = new Map(accounts.map((a) => [a.id, a]));
    for (const id of [...this.entries.keys()]) {
      if (!this.accounts.has(id)) this.destroyView(id);
    }
  }

  getActiveId(): string | null {
    return this.activeId;
  }

  // ---- 本地控制接口暴露面（行为与 UI 操作一致，不新增自动化登录） ----

  hasAccount(accountId: string): boolean {
    return this.accounts.has(accountId);
  }

  listAccountStates(): { id: string; name: string; url: string; active: boolean; loggedOut: boolean; hasView: boolean }[] {
    return [...this.accounts.values()].map((a) => ({
      id: a.id,
      name: a.name,
      url: a.url,
      active: a.id === this.activeId,
      loggedOut: this.entries.get(a.id)?.loggedOut ?? false,
      hasView: this.entries.has(a.id),
    }));
  }

  /** 切换到该账号视图；账号不存在返回 false。 */
  switchTo(accountId: string): boolean {
    if (!this.accounts.has(accountId)) return false;
    this.activate(accountId);
    return true;
  }

  isLoggedOut(accountId: string): boolean {
    return this.entries.get(accountId)?.loggedOut ?? false;
  }

  /**
   * 取账号页面的 webContents；视图不存在则先创建（加载账号 URL，
   * 但不自动登录——登录永远是用户本人的事）。账号不存在返回 null。
   */
  getWebContents(accountId: string): Electron.WebContents | null {
    const account = this.accounts.get(accountId);
    if (!account) return null;
    const entry = this.ensureView(account);
    entry.lastActiveAt = Date.now();
    return entry.view.webContents;
  }

  private ensureView(account: Account): ViewEntry {
    const existing = this.entries.get(account.id);
    if (existing) return existing;
    const partition = `persist:forge-acct-${account.id}`;
    const ses = session.fromPartition(partition);
    ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    this.wireDownloads(account, ses, partition);
    const view = new WebContentsView({
      webPreferences: {
        session: ses,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    const entry: ViewEntry = {
      view,
      accountId: account.id,
      lastActiveAt: Date.now(),
      loggedOut: false,
      profileName: null,
      profileAvatar: null,
      lastScrapeAt: 0,
    };
    this.entries.set(account.id, entry);
    this.wireNavigation(account, entry);
    this.win.contentView.addChildView(view);
    void view.webContents.loadURL(account.url);
    return entry;
  }

  /** 每账号 session 只注册一次 will-download；弹窗继承同一 session 自动覆盖。 */
  private wireDownloads(account: Account, ses: Electron.Session, partition: string): void {
    if (this.downloadWiredSessions.has(partition)) return;
    this.downloadWiredSessions.add(partition);
    ses.on('will-download', (_event, item) => {
      const filename = item.getFilename();
      const dir = (this.events.getDownloadDir?.() ?? '').trim();
      if (dir) {
        try {
          fs.mkdirSync(dir, { recursive: true });
          item.setSavePath(uniqueDownloadPath(dir, filename));
        } catch {
          // 目录建不了：回退 Electron 默认保存行为，只记状态不记 URL
          this.events.onDownload?.({ state: 'fallback', filename, accountId: account.id });
        }
      }
      item.once('done', (_e, state) => {
        this.events.onDownload?.({ state, filename, accountId: account.id });
      });
    });
  }

  private wireNavigation(account: Account, entry: ViewEntry): void {
    const wc = entry.view.webContents;
    wc.setWindowOpenHandler(({ url }) => {
      if (isTrackerUrl(url)) {
        // 追踪像素弹窗：静默丢弃
      } else if (isAllowedUrl(url, account.url)) {
        // OAuth/登录弹窗继承当前账号分区
        const popup = new BrowserWindow({
          width: 520,
          height: 680,
          parent: this.win,
          webPreferences: {
            session: wc.session,
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        });
        popup.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        void popup.loadURL(url);
      } else {
        void shell.openExternal(url);
      }
      return { action: 'deny' };
    });
    const guard = (event: Electron.Event, url: string) => {
      if (isTrackerUrl(url)) {
        event.preventDefault();
        return;
      }
      if (!isAllowedUrl(url, account.url)) {
        event.preventDefault();
        void shell.openExternal(url);
      }
    };
    wc.on('will-navigate', guard);
    wc.on('will-redirect', guard);
    const checkLogin = (url: string) => {
      const lost = LOGIN_RE.test(url) && !/muse\.ai\/?$/.test(url);
      // 只在状态真变化时通知：SPA 页内导航很频繁，无条件 pushState 会反复全量重渲染侧栏
      if (lost && !entry.loggedOut) {
        entry.loggedOut = true;
        this.events.onLoginLost(account);
        this.events.onStateChanged();
      } else if (!lost && entry.loggedOut && /muse\.ai/.test(url)) {
        entry.loggedOut = false;
        this.events.onStateChanged();
      }
    };
    wc.on('did-navigate', (_e, url) => {
      checkLogin(url);
      void this.scrapeProfile(entry);
    });
    wc.on('did-navigate-in-page', (_e, url) => checkLogin(url));
    wc.on('did-finish-load', () => void this.scrapeProfile(entry));
    wc.on('before-input-event', (_e, input) => this.events.onShortcutInput(input));
  }

  /** 尽力而为：从页面 DOM 抓 Muse 名字/头像，失败静默。节流：已有资料 60s 内不重抓 */
  private async scrapeProfile(entry: ViewEntry): Promise<void> {
    const now = Date.now();
    if (entry.profileName && now - entry.lastScrapeAt < 60_000) return;
    entry.lastScrapeAt = now;
    try {
      const result = (await entry.view.webContents.executeJavaScript(`(() => {
        const imgs = [...document.querySelectorAll('img')];
        const avatar = imgs.find(i => /avatar|profile/i.test(i.alt || '') || /avatar/i.test(i.src || ''));
        const nameEl = document.querySelector('[data-testid*="agent-name" i], [class*="agent-name" i]');
        return { avatar: avatar ? avatar.src : null, name: nameEl ? nameEl.textContent.trim().slice(0, 40) : null };
      })()`)) as { avatar: string | null; name: string | null };
      if (result.avatar !== entry.profileAvatar || result.name !== entry.profileName) {
        entry.profileAvatar = result.avatar;
        entry.profileName = result.name;
        this.events.onProfile(entry.accountId, result.name, result.avatar);
      }
    } catch {
      // 页面结构变化时静默失败，侧边栏回退默认头像
    }
  }

  activate(accountId: string): void {
    const account = this.accounts.get(accountId);
    if (!account) return;
    this.activeId = accountId;
    const entry = this.ensureView(account);
    entry.lastActiveAt = Date.now();
    entry.view.setVisible(true);
    this.layout();
    entry.view.webContents.focus();
    this.events.onStateChanged();
  }

  setSplit(rightId: string | null, ratio = 0.5): void {
    this.splitRightId = rightId;
    this.splitRatio = Math.min(0.75, Math.max(0.25, ratio));
    if (rightId) {
      const account = this.accounts.get(rightId);
      if (account) {
        const entry = this.ensureView(account);
        entry.lastActiveAt = Date.now();
        entry.view.setVisible(true);
      }
    }
    this.layout();
    this.events.onStateChanged();
  }

  setSplitRatio(ratio: number): void {
    this.splitRatio = Math.min(0.75, Math.max(0.25, ratio));
    this.layout();
  }

  getSplit(): { rightId: string | null; ratio: number } {
    return { rightId: this.splitRightId, ratio: this.splitRatio };
  }

  private overlayOpen = false;

  /** 弹窗打开时隐藏原生网页视图，否则弹窗被网页盖住点不到 */
  setOverlay(open: boolean): void {
    this.overlayOpen = open;
    this.layout();
  }

  private layout(): void {
    const [w, h] = this.win.getContentSize();
    const x0 = this.miniMode ? 0 : SIDEBAR_WIDTH;
    const y0 = this.miniMode ? 0 : TOPBAR_HEIGHT;
    const areaW = Math.max(0, w - x0);
    const areaH = Math.max(0, h - y0);
    for (const entry of this.entries.values()) {
      if (this.overlayOpen) {
        entry.view.setVisible(false);
        entry.view.webContents.setBackgroundThrottling(true);
        continue;
      }
      const isActive = entry.accountId === this.activeId;
      const isRight = entry.accountId === this.splitRightId;
      if (this.splitRightId && (isActive || isRight)) {
        const leftW = Math.round(areaW * this.splitRatio);
        if (isActive) entry.view.setBounds({ x: x0, y: y0, width: leftW, height: areaH });
        else entry.view.setBounds({ x: x0 + leftW, y: y0, width: areaW - leftW, height: areaH });
        entry.view.setVisible(true);
        entry.view.webContents.setBackgroundThrottling(false);
      } else if (isActive) {
        entry.view.setBounds({ x: x0, y: y0, width: areaW, height: areaH });
        entry.view.setVisible(true);
        // 活跃视图不节流：流式输出/动画保持丝滑
        entry.view.webContents.setBackgroundThrottling(false);
      } else {
        entry.view.setVisible(false);
        // 非活跃视图节流：后台定时器降频，不抢活跃视图的 CPU
        entry.view.webContents.setBackgroundThrottling(true);
      }
    }
  }

  hibernate(accountId: string): void {
    if (accountId === this.activeId || accountId === this.splitRightId) return;
    this.destroyView(accountId);
    this.events.onStateChanged();
  }

  private destroyView(accountId: string): void {
    const entry = this.entries.get(accountId);
    if (!entry) return;
    this.win.contentView.removeChildView(entry.view);
    entry.view.webContents.close();
    this.entries.delete(accountId);
  }

  /** 定时自动休眠：返回被休眠的账号 id 列表 */
  autoHibernate(minutes: number): string[] {
    if (minutes <= 0) return [];
    const cutoff = Date.now() - minutes * 60_000;
    const slept: string[] = [];
    for (const entry of [...this.entries.values()]) {
      const account = this.accounts.get(entry.accountId);
      if (!account || account.pinned) continue;
      if (entry.accountId === this.activeId || entry.accountId === this.splitRightId) continue;
      if (entry.lastActiveAt < cutoff) {
        this.destroyView(entry.accountId);
        slept.push(entry.accountId);
      }
    }
    if (slept.length) this.events.onStateChanged();
    return slept;
  }

  reloadActive(): void {
    const entry = this.activeId ? this.entries.get(this.activeId) : undefined;
    entry?.view.webContents.reload();
  }

  zoomActive(delta: number | 'reset'): void {
    const entry = this.activeId ? this.entries.get(this.activeId) : undefined;
    if (!entry) return;
    const wc = entry.view.webContents;
    wc.setZoomLevel(delta === 'reset' ? 0 : wc.getZoomLevel() + delta);
    this.events.onStateChanged();
  }

  findInActive(text: string, forward = true): void {
    const entry = this.activeId ? this.entries.get(this.activeId) : undefined;
    if (!entry) return;
    if (!text) {
      entry.view.webContents.stopFindInPage('clearSelection');
      return;
    }
    entry.view.webContents.findInPage(text, { forward });
  }

  toggleMini(): boolean {
    if (!this.miniMode) {
      this.savedBounds = this.win.getBounds();
      this.win.setBounds({ width: 420, height: 680 });
      this.win.setAlwaysOnTop(true);
      this.miniMode = true;
    } else {
      this.win.setAlwaysOnTop(false);
      if (this.savedBounds) this.win.setBounds(this.savedBounds);
      this.miniMode = false;
    }
    this.layout();
    return this.miniMode;
  }

  /** 把文本填入当前账号聊天输入框（尽力而为） */
  async fillPrompt(text: string): Promise<boolean> {
    const entry = this.activeId ? this.entries.get(this.activeId) : undefined;
    if (!entry) return false;
    try {
      const literal = JSON.stringify(text);
      const ok = (await entry.view.webContents.executeJavaScript(`(() => {
        const el = document.querySelector('textarea, [contenteditable="true"], [role="textbox"]');
        if (!el) return false;
        el.focus();
        if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
          const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set;
          if (setter) setter.call(el, ${literal});
          else el.value = ${literal};
          el.dispatchEvent(new Event('input', { bubbles: true }));
        } else {
          document.execCommand('insertText', false, ${literal});
        }
        return true;
      })()`)) as boolean;
      return ok === true;
    } catch {
      return false;
    }
  }

  runtimeStates(): AccountRuntime[] {
    const metrics = app.getAppMetrics();
    const byPid = new Map(metrics.map((m) => [m.pid, m]));
    return [...this.accounts.values()].map((account) => {
      const entry = this.entries.get(account.id);
      if (!entry) {
        return {
          id: account.id,
          state: 'sleeping' as const,
          memoryMB: null,
          loggedOut: false,
          zoom: 0,
          profileName: null,
          profileAvatar: null,
        };
      }
      const pid = entry.view.webContents.getOSProcessId();
      const metric = byPid.get(pid);
      // 近似归属：渲染进程工作集（MB），非精确值
      const memoryMB = metric ? Math.round((metric.memory.workingSetSize / 1024) * 10) / 10 : null;
      return {
        id: account.id,
        state: entry.accountId === this.activeId || entry.accountId === this.splitRightId ? ('active' as const) : ('background' as const),
        memoryMB,
        loggedOut: entry.loggedOut,
        zoom: entry.view.webContents.getZoomLevel(),
        profileName: entry.profileName,
        profileAvatar: entry.profileAvatar,
      };
    });
  }

  notify(title: string, body: string): void {
    if (Notification.isSupported()) new Notification({ title, body }).show();
  }
}
