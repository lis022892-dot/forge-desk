// 多账号内存预算与休眠策略的纯逻辑层（无 Electron 依赖，可单测）。
// ViewManager 只负责把真实进程指标/账号状态喂进来、执行返回的休眠名单。

export interface MemoryEntryInput {
  id: string;
  /** 该账号渲染进程内存 MB；null = 读不到（进程刚启动/指标缺失）。 */
  memoryMB: number | null;
  lastActiveAt: number;
  /** 当前/分屏/置顶/忙碌（生成中、播放中）账号：预算再紧也不休眠。 */
  protected: boolean;
}

export interface BudgetPlan {
  evict: string[];
  totalBeforeMB: number;
  totalAfterMB: number;
}

/** 读不到指标的账号按此估算计入预算，避免预算被未知占用绕过。 */
export const UNKNOWN_MEMORY_ESTIMATE_MB = 350;

const round1 = (n: number) => Math.round(n * 10) / 10;

/**
 * 内存预算淘汰计划：总占用超预算时，按最久未用（LRU）依次休眠未受保护的
 * 后台账号，直到回到预算内或没有可淘汰者。budgetMB <= 0 表示不设预算。
 * 受保护账号的占用计入总量但永不进淘汰名单——预算压不下去时如实返回
 * totalAfterMB > budgetMB，不误杀当前账号。
 */
export function planBudgetEvictions(
  entries: MemoryEntryInput[],
  budgetMB: number,
  unknownEstimateMB: number = UNKNOWN_MEMORY_ESTIMATE_MB,
): BudgetPlan {
  const sizeOf = (e: MemoryEntryInput) => e.memoryMB ?? unknownEstimateMB;
  const totalBeforeMB = round1(entries.reduce((sum, e) => sum + sizeOf(e), 0));
  if (budgetMB <= 0 || totalBeforeMB <= budgetMB) {
    return { evict: [], totalBeforeMB, totalAfterMB: totalBeforeMB };
  }
  const candidates = entries
    .filter((e) => !e.protected)
    .sort((a, b) => a.lastActiveAt - b.lastActiveAt);
  const evict: string[] = [];
  let total = totalBeforeMB;
  for (const c of candidates) {
    if (total <= budgetMB) break;
    evict.push(c.id);
    total = round1(total - sizeOf(c));
  }
  return { evict, totalBeforeMB, totalAfterMB: total };
}

export type IdleTier = 'active' | 'degraded' | 'hibernate';

/**
 * 空闲分级：先降级（后台节流+停资料抓取，视图保留、切回零等待），
 * 再休眠（销毁视图、保留 session）。hibernateMinutes <= 0 = 永不自动休眠；
 * degradeMinutes <= 0 或 >= hibernateMinutes 时跳过降级档。
 */
export function idleTier(
  lastActiveAt: number,
  now: number,
  degradeMinutes: number,
  hibernateMinutes: number,
): IdleTier {
  if (hibernateMinutes <= 0) return 'active';
  const idleMs = now - lastActiveAt;
  if (idleMs >= hibernateMinutes * 60_000) return 'hibernate';
  if (degradeMinutes > 0 && degradeMinutes < hibernateMinutes && idleMs >= degradeMinutes * 60_000) {
    return 'degraded';
  }
  return 'active';
}

/** 降级档默认取休眠时长的一半、上限 5 分钟；休眠 <=2 分钟时不设降级档。 */
export function defaultDegradeMinutes(hibernateMinutes: number): number {
  if (hibernateMinutes <= 2) return 0;
  return Math.min(5, Math.floor(hibernateMinutes / 2));
}

export interface ProcessMetricLike {
  pid: number;
  type: string;
  memory: {
    /** KB */
    workingSetSize: number;
    /** KB，Windows 上为私有字节；其它平台可能为 0/缺失。 */
    privateBytes?: number;
  };
}

export interface AggregatedMemory {
  /** accountId -> MB（一位小数） */
  byAccountMB: Map<string, number>;
  totalMB: number;
}

/**
 * 把 app.getAppMetrics() 的进程指标聚合到账号。
 * - 优先用 privateBytes（私有内存，不含共享页），为 0/缺失时回退 workingSetSize；
 * - 同一 pid 被多个账号共用（极少见，如弹窗复用渲染进程）时均分，避免重复计数；
 * - pidOwners 里没有的进程（GPU/网络/主进程等共享进程）不计入账号总量。
 */
export function aggregateAccountMemory(
  metrics: ProcessMetricLike[],
  pidOwners: Map<number, string[]>,
): AggregatedMemory {
  const byPid = new Map(metrics.map((m) => [m.pid, m]));
  const byAccountMB = new Map<string, number>();
  for (const [pid, owners] of pidOwners) {
    const metric = byPid.get(pid);
    if (!metric || owners.length === 0) continue;
    const kb = metric.memory.privateBytes && metric.memory.privateBytes > 0
      ? metric.memory.privateBytes
      : metric.memory.workingSetSize;
    const shareMB = kb / 1024 / owners.length;
    for (const id of owners) {
      byAccountMB.set(id, round1((byAccountMB.get(id) ?? 0) + shareMB));
    }
  }
  const totalMB = round1([...byAccountMB.values()].reduce((s, v) => s + v, 0));
  return { byAccountMB, totalMB };
}
