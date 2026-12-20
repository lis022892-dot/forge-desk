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

export type BoardNodeKind = 'account' | 'employee' | 'job' | 'group' | 'notebook' | 'sticky';

export interface BoardNode {
  id: string;
  kind: BoardNodeKind;
  refId?: string;
  x: number;
  y: number;
  title?: string;
  text?: string;
  color?: string;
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
