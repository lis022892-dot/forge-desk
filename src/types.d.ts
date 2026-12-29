import type { ForgeDeskApi } from '../electron/preload';

declare global {
  interface Window {
    forgeDesk: ForgeDeskApi;
  }
}

export interface Account {
  id: string;
  name: string;
  note: string;
  url: string;
  pinned: boolean;
  proxy?: string;
  tier?: 'main' | 'alt';
  quotaNote?: string;
  resetAt?: number;
  createdAt: number;
}

export interface Runtime {
  id: string;
  state: 'active' | 'background' | 'sleeping' | 'not-created';
  memoryMB: number | null;
  degraded?: boolean;
  loggedOut: boolean;
  zoom: number;
  profileName: string | null;
  profileAvatar: string | null;
}

export interface Cooldown {
  accountId: string;
  endsAt: number;
  minutes: number;
}

export interface ControlInfo {
  enabled: boolean;
  port: number | null;
  tokenPath: string;
  userDataDir: string;
  exeDir: string;
  mode: string;
  migratedFrom?: string;
}

export interface StorageInfo {
  currentDir: string;
  mode: string;
  defaultDataDir: string;
  exeDir: string;
  isCustom: boolean;
  pointerFile: string;
  migratedFrom?: string;
  pendingMigration?: { from: string; to: string };
  migrationError?: string;
  downloadDir: string;
  systemDownloadDir: string;
  version: string;
}

export interface AppState {
  accounts: Account[];
  version?: string;
  settings: {
    autoHibernateMinutes: number;
    memoryBudgetMB?: number;
    pinEnabled: boolean;
    lockOnStart: boolean;
    controlEnabled: boolean;
    fileRoots: string[];
    downloadDir?: string;
  };
  control: ControlInfo;
  cooldowns: Cooldown[];
  activeAccountId: string | null;
  split: { rightId: string | null; ratio: number };
  runtime: Runtime[];
  memory?: { totalMB: number; budgetMB: number; awakeCount: number };
  locked: boolean;
  pinSet: boolean;
}

export type BoardNodeKind = 'account' | 'employee' | 'job' | 'group' | 'notebook' | 'sticky' | 'episode' | 'shot';

/** 分镜卡状态：待生成 / 生成中 / 已出片 / 已定版。 */
export type ShotStatus = 'pending' | 'generating' | 'done' | 'locked';

export interface BoardNode {
  id: string;
  kind: BoardNodeKind;
  refId?: string;
  x: number;
  y: number;
  title?: string;
  text?: string;
  color?: string;
  w?: number; // 可缩放节点（分镜卡/一集框）宽度，缺省 NODE_W
  h?: number; // 一集框高度
  // ---- 短剧分镜（kind='shot' / 'episode'）----
  episodeId?: string; // 分镜卡所属一集框节点 id
  shotNo?: number;
  prompt?: string;
  dialogue?: string;
  durationSec?: number;
  status?: ShotStatus;
  refImagePath?: string; // 定妆/参考图本地路径
  refImageData?: string; // 粘贴图缩略 dataURL（已降采样，随画板落盘）
  outputPath?: string; // 成片本地路径（回填）
  dispatchAccountId?: string; // 上次派单账号
  dispatchNote?: string; // 派单结果如实记录（已派/失败原因/待手动回填）
}

export interface BoardEdge {
  id: string;
  from: string;
  to: string;
}

export interface BoardData {
  version: 1;
  nodes: BoardNode[];
  edges: BoardEdge[];
  viewport: { x: number; y: number; zoom: number };
  hidden: string[];
  removedAutoEdges: string[];
}

export interface BoardEmployee {
  handle: string;
  displayName: string;
  role: string;
  accountId: string | null;
  taskSeq: number;
  concurrency: number;
}

export interface BoardJob {
  id: string;
  title: string | null;
  prompt: string;
  status: string;
  backendId: string | null;
  createdAt: number;
}

export interface BoardPayload {
  board: BoardData | null;
  employees: BoardEmployee[];
  jobs: BoardJob[];
}

export interface SkillBundleInfo {
  bundleName: string;
  skills: { name: string; description: string }[];
  fileCount: number;
  prompt: string;
}

export interface UpdateState {
  phase: 'idle' | 'checking' | 'uptodate' | 'available' | 'downloading' | 'ready' | 'applying' | 'error';
  currentVersion: string;
  latestVersion?: string;
  percent?: number;
  message?: string;
  notes?: string;
  releaseUrl?: string;
  mode: 'portable' | 'nsis' | 'dev';
}
