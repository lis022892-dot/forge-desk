export interface Account {
  id: string;
  name: string;
  note: string;
  url: string;
  pinned: boolean;
  proxy?: string; // 每账号独立出口代理，如 socks5://127.0.0.1:1080 / http://127.0.0.1:7890，空=直连/系统
  tier?: 'main' | 'alt'; // 主号/小号；缺省=main。主号硬拦逆向通道（2026-12-23 红线），小号可试
  quotaNote?: string; // 手动维护的额度备注（不走协议拉取）
  resetAt?: number; // 手动维护的额度重置时间 epoch ms
  createdAt: number;
}

export interface AppSettings {
  autoHibernateMinutes: number; // 0 = 关闭
  memoryBudgetMB?: number; // 活跃账号总内存预算 MB，0 = 不设预算；超预算按最久未用休眠后台账号
  pinEnabled: boolean;
  lockOnStart: boolean;
  controlEnabled: boolean; // 本地控制接口（127.0.0.1 + token），默认开
  fileRoots: string[]; // 文件代理白名单附加目录（exe 目录始终在白名单内）
  downloadDir?: string; // 下载保存位置；空/缺失 = 系统默认下载目录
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
  downloadDir: string; // 自定义下载目录，空 = 系统默认
  systemDownloadDir: string;
  version: string;
}

export interface Cooldown {
  accountId: string;
  endsAt: number; // epoch ms
  minutes: number;
}

export interface AccountRuntime {
  id: string;
  state: 'active' | 'background' | 'sleeping' | 'not-created';
  memoryMB: number | null; // 近似值（账号渲染进程私有内存聚合）
  degraded?: boolean; // 空闲降级中（节流、视图保留）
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
  /** ComfyUI 式无限画板布局（节点/连线/视口）；null = 尚未初始化，渲染层首次打开时种子生成。 */
  board: BoardData | null;
}

// ---- 无限画板（节点画布）----
// 账号/员工/工单节点是真实台账的投影（refId 指向实体），群聊/笔记本/便签是画板自有节点。
// 布局随 store 落盘（forge-desk-store.json），备份导出一并带走。

export type BoardNodeKind = 'account' | 'employee' | 'job' | 'group' | 'notebook' | 'sticky' | 'episode' | 'shot';

/** 分镜卡状态：待生成 / 生成中 / 已出片 / 已定版。 */
export type ShotStatus = 'pending' | 'generating' | 'done' | 'locked';

export interface BoardNode {
  id: string; // 实体节点形如 account:<id> / employee:<handle> / job:<id>；自有节点 n-<uuid>
  kind: BoardNodeKind;
  refId?: string;
  x: number;
  y: number;
  title?: string; // 自有节点标题（群聊/笔记本/便签/一集/分镜）
  text?: string; // 笔记本/便签正文、群聊备注
  color?: string; // 便签颜色
  w?: number; // 可缩放节点（分镜卡/一集框）宽度，缺省 NODE_W
  h?: number; // 一集框高度
  // ---- 短剧分镜（kind='shot' / 'episode'）----
  episodeId?: string;
  shotNo?: number;
  prompt?: string;
  dialogue?: string;
  durationSec?: number;
  status?: ShotStatus;
  refImagePath?: string;
  refImageData?: string;
  outputPath?: string;
  dispatchAccountId?: string;
  dispatchNote?: string;
}

export interface BoardEdge {
  id: string;
  from: string; // 输出口所在节点 id
  to: string; // 输入口所在节点 id
}

export interface BoardData {
  version: 1;
  nodes: BoardNode[];
  edges: BoardEdge[];
  viewport: { x: number; y: number; zoom: number };
  /** 用户从画板移除过的实体节点 id，自动同步不再加回（工具栏可恢复）。 */
  hidden: string[];
  /** 用户删过的自动连线键 `${from}->${to}`，自动同步不再加回。 */
  removedAutoEdges: string[];
}

export interface SkillBundleInfo {
  bundleName: string;
  skills: { name: string; description: string }[];
  fileCount: number;
  prompt: string;
}

export const DEFAULT_URL = 'https://muse.ai';

// ---- Agent 后端台账 / 工单队列 / 事件日志（一期，纯台账不自动执行）----
// 方法参考 OpenHands Agent Canvas 的后端注册表与自动化台账思路（MIT），
// 本实现为自研代码，不搬运其代码、不引入其依赖。见 docs/agent-backends.md。

export type BackendKind = 'web-account';

export type BackendHealthState =
  | 'active'
  | 'background'
  | 'sleeping'
  | 'not-created'
  | 'cooldown'
  | 'logged-out'
  | 'locked';

export interface BackendDescriptor {
  id: string;
  kind: BackendKind;
  provider: string;
  displayName: string;
  url: string;
  active: boolean;
  capabilities: string[];
  sandbox: {
    level: 'account-partition';
    partition: string;
    /** 仅账号 URL 的 hostname；不是完整导航白名单（页面可跳转到登录域等）。 */
    allowedHosts: string[];
    fileRoots: string[];
    shell: false;
    evalJs: false;
  };
  health: {
    state: BackendHealthState;
    hasView: boolean;
    loggedOut: boolean;
    cooldownEndsAt: number | null;
    memoryMB: number | null;
    lastCheckedAt: number;
  };
}

export type JobStatus =
  | 'queued'
  | 'claimed'
  | 'running'
  | 'needs_approval'
  | 'done'
  | 'failed'
  | 'cancelled';

export interface Job {
  id: string;
  idempotencyKey: string;
  backendId: string | null;
  title: string | null;
  /** 明文落盘于 forge-desk-jobs.json，见 docs/agent-backends.md 安全硬线。 */
  prompt: string;
  status: JobStatus;
  requiresApproval: boolean;
  createdAt: number;
  updatedAt: number;
  claimedBy: string | null;
  leaseExpiresAt: number | null;
  attempts: number;
  result: string | null;
  error: string | null;
  finishedAt: number | null;
}

export interface JobEnqueueInput {
  idempotencyKey: string;
  prompt: string;
  backendId?: string | null;
  title?: string | null;
  requiresApproval?: boolean;
}

export interface ForgeEvent {
  seq: number;
  ts: number;
  type: string;
  route?: string;
  method?: string;
  status?: number;
  outcome?: 'ok' | 'rejected' | 'error';
  backendId?: string;
  jobId?: string;
  accountId?: string;
  /** 只记长度/计数，绝不记正文。 */
  length?: number;
  count?: number;
  durationMs?: number;
  errorCode?: string;
}

export type ForgeEventInput = Omit<ForgeEvent, 'seq' | 'ts'> & { ts?: number };

// ---- AI 员工档案（学 Muse4AI 的员工档案方法，MIT；自研实现）----
// 员工是持久档案（身份/风格/记忆/技能），与账号一对一绑定但可解绑迁移；
// 按 handle 派单，简报入工单队列。见 docs/ai-employees.md。

export interface Employee {
  /** 唯一派单名，形如 @scriptwriter（小写）。 */
  handle: string;
  displayName: string;
  role: string;
  /** 绑定的账号 id（backendId）；null = 未绑定。一个账号同时只供一个员工。 */
  accountId: string | null;
  /** 身份：是谁、负责什么。明文落盘，勿写密钥。 */
  identity: string;
  /** 风格与规矩：怎么说话、什么不能做。 */
  soul: string;
  /** 长期记忆：跨任务保留的事实与偏好。 */
  memory: string;
  /** 技能条目：每条一份 how-to 文本。 */
  skills: string[];
  /** 并发上限声明（1..20）；台账口径，执行席据此限流。 */
  concurrency: number;
  /** 已派单计数，任务编号序号来源。 */
  taskSeq: number;
  createdAt: number;
  updatedAt: number;
}

export interface EmployeeInput {
  handle: string;
  displayName?: string;
  role?: string;
  /** undefined = 保持原绑定；null = 解绑；字符串 = 绑定该账号。 */
  accountId?: string | null;
  identity?: string;
  soul?: string;
  memory?: string;
  skills?: string[];
  concurrency?: number;
}

/** 可移植档案包：默认不带账号绑定，换机/换号时档案跟人走、登录态不跟。 */
export interface EmployeeBundle {
  kind: 'forgedesk-employee';
  version: 1;
  exportedAt: number;
  employee: Required<Omit<EmployeeInput, 'handle'>> & { handle: string };
}
