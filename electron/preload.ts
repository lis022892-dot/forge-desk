import { contextBridge, ipcRenderer } from 'electron';

const api = {
  getState: () => ipcRenderer.invoke('state:get'),
  addAccount: (input: { name: string; note: string; url: string; proxy?: string; tier?: 'main' | 'alt'; quotaNote?: string; resetAt?: number }) => ipcRenderer.invoke('account:add', input),
  updateAccount: (id: string, patch: Partial<{ name: string; note: string; url: string; pinned: boolean; proxy: string; tier: 'main' | 'alt'; quotaNote: string; resetAt: number }>) =>
    ipcRenderer.invoke('account:update', id, patch),
  removeAccount: (id: string) => ipcRenderer.invoke('account:remove', id),
  activate: (id: string) => ipcRenderer.invoke('view:activate', id),
  setSplit: (rightId: string | null, ratio?: number) => ipcRenderer.invoke('view:split', rightId, ratio),
  setSplitRatio: (ratio: number) => ipcRenderer.invoke('view:splitRatio', ratio),
  hibernate: (id: string) => ipcRenderer.invoke('view:hibernate', id),
  reload: () => ipcRenderer.invoke('view:reload'),
  zoom: (delta: number | 'reset') => ipcRenderer.invoke('view:zoom', delta),
  find: (text: string, forward?: boolean) => ipcRenderer.invoke('view:find', text, forward),
  toggleMini: () => ipcRenderer.invoke('view:mini'),
  setOverlay: (open: boolean) => ipcRenderer.invoke('view:overlay', open),
  getBoard: () => ipcRenderer.invoke('board:get'),
  saveBoard: (board: unknown) => ipcRenderer.invoke('board:save', board),
  dispatchJob: (input: { title?: string; prompt: string; backendId?: string | null }) =>
    ipcRenderer.invoke('board:dispatch', input),
  pickBoardMedia: (kind: 'image' | 'video') => ipcRenderer.invoke('board:pickMedia', kind),
  boardMediaData: (filePath: string) => ipcRenderer.invoke('board:mediaData', filePath),
  openBoardPath: (filePath: string) => ipcRenderer.invoke('board:openPath', filePath),
  exportEpisode: (input: { suggestedName: string; json: string }) =>
    ipcRenderer.invoke('board:exportEpisode', input),
  importEpisode: () => ipcRenderer.invoke('board:importEpisode'),
  dispatchGroup: (input: { mode: string; memberIds: string[]; prompt: string; reverseEnabled?: boolean }) =>
    ipcRenderer.invoke('group:dispatch', input),
  onGroupEvent: (cb: (ev: unknown) => void) => {
    const listener = (_e: unknown, ev: unknown) => cb(ev);
    ipcRenderer.on('group:event', listener as never);
    return () => { ipcRenderer.removeListener('group:event', listener as never); };
  },
  setCooldown: (id: string, minutes: number) => ipcRenderer.invoke('cooldown:set', id, minutes),
  clearCooldown: (id: string) => ipcRenderer.invoke('cooldown:clear', id),
  updateSettings: (
    patch: Partial<{
      autoHibernateMinutes: number;
      memoryBudgetMB: number;
      pinEnabled: boolean;
      lockOnStart: boolean;
      controlEnabled: boolean;
      fileRoots: string[];
      downloadDir: string;
    }>,
  ) => ipcRenderer.invoke('settings:update', patch),
  pickControlRoot: () => ipcRenderer.invoke('control:pickRoot'),
  getStorageInfo: () => ipcRenderer.invoke('storage:getInfo'),
  getDataDirSize: () => ipcRenderer.invoke('storage:dirSize'),
  openDataDir: () => ipcRenderer.invoke('storage:openDataDir'),
  openDownloadDir: () => ipcRenderer.invoke('storage:openDownloadDir'),
  pickDataDir: () => ipcRenderer.invoke('storage:pickDataDir'),
  applyDataDir: (target: string, confirmedExisting?: boolean) =>
    ipcRenderer.invoke('storage:applyDataDir', target, confirmedExisting),
  restoreDefaultDataDir: (confirmedExisting?: boolean) =>
    ipcRenderer.invoke('storage:restoreDefaultDataDir', confirmedExisting),
  cancelPendingMigration: () => ipcRenderer.invoke('storage:cancelPendingMigration'),
  restartApp: () => ipcRenderer.invoke('app:restart'),
  pickDownloadDir: () => ipcRenderer.invoke('storage:pickDownloadDir'),
  clearDownloadDir: () => ipcRenderer.invoke('storage:clearDownloadDir'),
  onDownload: (cb: (info: { state: string; filename: string; accountId: string }) => void) => {
    const listener = (_e: unknown, info: { state: string; filename: string; accountId: string }) => cb(info);
    ipcRenderer.on('download:event', listener as never);
    return () => ipcRenderer.removeListener('download:event', listener as never);
  },
  setPin: (pin: string) => ipcRenderer.invoke('pin:set', pin),
  verifyPin: (pin: string) => ipcRenderer.invoke('pin:verify', pin),
  lock: () => ipcRenderer.invoke('pin:lock'),
  exportBackup: () => ipcRenderer.invoke('backup:export'),
  importBackup: () => ipcRenderer.invoke('backup:import'),
  pickSkillBundle: () => ipcRenderer.invoke('skill:pick'),
  fillPrompt: (text: string) => ipcRenderer.invoke('skill:fill', text),
  copyText: (text: string) => ipcRenderer.invoke('clipboard:write', text),
  openExternal: (url: string) => ipcRenderer.invoke('shell:open', url),
  getUpdateState: () => ipcRenderer.invoke('update:getState'),
  checkUpdate: () => ipcRenderer.invoke('update:check'),
  downloadUpdate: () => ipcRenderer.invoke('update:download'),
  applyUpdate: () => ipcRenderer.invoke('update:apply'),
  onUpdateEvent: (cb: (state: unknown) => void) => {
    const listener = (_e: unknown, state: unknown) => cb(state);
    ipcRenderer.on('update:event', listener as never);
    return () => { ipcRenderer.removeListener('update:event', listener as never); };
  },
  onState: (cb: (state: unknown) => void) => {
    const listener = (_e: unknown, state: unknown) => cb(state);
    ipcRenderer.on('state:push', listener as never);
    return () => ipcRenderer.removeListener('state:push', listener as never);
  },
  onShortcut: (cb: (action: string, payload?: number) => void) => {
    const listener = (_e: unknown, action: string, payload?: number) => cb(action, payload);
    ipcRenderer.on('shortcut', listener as never);
    return () => ipcRenderer.removeListener('shortcut', listener as never);
  },
};

contextBridge.exposeInMainWorld('forgeDesk', api);

export type ForgeDeskApi = typeof api;
