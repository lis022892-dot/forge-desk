export interface Account {
  id: string;
  name: string;
  note: string;
  url: string;
  pinned: boolean;
  createdAt: number;
}

export interface AppSettings {
  autoHibernateMinutes: number; // 0 = 关闭
  pinEnabled: boolean;
  lockOnStart: boolean;
  controlEnabled: boolean; // 本地控制接口（127.0.0.1 + token），默认开
  fileRoots: string[]; // 文件代理白名单附加目录（exe 目录始终在白名单内）
}

export interface Cooldown {
  accountId: string;
  endsAt: number; // epoch ms
  minutes: number;
}

export interface AccountRuntime {
  id: string;
  state: 'active' | 'background' | 'sleeping' | 'not-created';
  memoryMB: number | null; // 近似值
  loggedOut: boolean;
  zoom: number;
  profileName: string | null;
  profileAvatar: string | null;
}

export interface StoreData {
  accounts: Account[];
  settings: AppSettings;
  cooldowns: Cooldown[];
  pinHash: string | null; // scrypt: salt:hash (hex)
  activeAccountId: string | null;
  split: { leftId: string | null; rightId: string | null; ratio: number } | null;
}

export interface SkillBundleInfo {
  bundleName: string;
  skills: { name: string; description: string }[];
  fileCount: number;
  prompt: string;
}

export const DEFAULT_URL = 'https://muse.ai';
