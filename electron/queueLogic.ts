// 工单队列纯状态机（无 Electron / 无 fs 依赖，可单测）。
// 方法参考 OpenHands 的自动化/任务台账思路（MIT，只学方法，见
// docs/agent-backends.md）；一期纯台账：入队不自动执行，执行仍走既有
// 控制 API 且过审批门（二期 dispatcher 才考虑自动派单）。
import type { Job, JobEnqueueInput, JobStatus } from './types';

export const MAX_PROMPT_CHARS = 20000;
export const MAX_RESULT_CHARS = 20000;
export const MAX_ERROR_CHARS = 2000;
export const MAX_TITLE_CHARS = 200;
export const MAX_IDEMPOTENCY_KEY_CHARS = 200;
export const DEFAULT_LEASE_MS = 5 * 60 * 1000;
export const MAX_LEASE_MS = 60 * 60 * 1000;
/** 终态工单只保留最近 N 条（非终态全保留）。 */
export const TERMINAL_RETENTION = 200;

export const TERMINAL_STATUSES: readonly JobStatus[] = ['done', 'failed', 'cancelled'];

/** 合法迁移表。needs_approval 只能经 claim(approve=true) 进入 claimed，
 *  或被 cancel；claimed 由同一 worker 再次 claim 进入 running（兼续租）。 */
export const TRANSITIONS: Record<JobStatus, readonly JobStatus[]> = {
  queued: ['claimed', 'cancelled'],
  needs_approval: ['claimed', 'cancelled'],
  claimed: ['running', 'claimed', 'done', 'failed', 'cancelled'],
  running: ['running', 'claimed', 'done', 'failed', 'cancelled'],
  done: [],
  failed: [],
  cancelled: [],
};

export function canTransition(from: JobStatus, to: JobStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export function isTerminal(status: JobStatus): boolean {
  return TERMINAL_STATUSES.includes(status);
}

export class QueueError extends Error {
  constructor(
    message: string,
    readonly status: number = 400,
    readonly code: string = 'queue_error',
  ) {
    super(message);
    this.name = 'QueueError';
  }
}

function requireString(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new QueueError(`${field} required`, 400, 'validation');
  }
  if (value.length > max) throw new QueueError(`${field} too long (max ${max})`, 400, 'validation');
  return value;
}

function optionalString(value: unknown, field: string, max: number): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw new QueueError(`${field} must be a string`, 400, 'validation');
  if (value.length > max) throw new QueueError(`${field} too long (max ${max})`, 400, 'validation');
  return value;
}

export function validateEnqueueInput(input: JobEnqueueInput): Required<Omit<JobEnqueueInput, 'backendId' | 'title'>> & {
  backendId: string | null;
  title: string | null;
} {
  if (!input || typeof input !== 'object') throw new QueueError('job body required', 400, 'validation');
  return {
    idempotencyKey: requireString(input.idempotencyKey, 'idempotencyKey', MAX_IDEMPOTENCY_KEY_CHARS),
    prompt: requireString(input.prompt, 'prompt', MAX_PROMPT_CHARS),
    backendId: optionalString(input.backendId, 'backendId', 200),
    title: optionalString(input.title, 'title', MAX_TITLE_CHARS),
    requiresApproval: input.requiresApproval === true,
  };
}

export function createJob(input: JobEnqueueInput, now: number, id: string): Job {
  const v = validateEnqueueInput(input);
  return {
    id,
    idempotencyKey: v.idempotencyKey,
    backendId: v.backendId,
    title: v.title,
    prompt: v.prompt,
    status: v.requiresApproval ? 'needs_approval' : 'queued',
    requiresApproval: v.requiresApproval,
    createdAt: now,
    updatedAt: now,
    claimedBy: null,
    leaseExpiresAt: null,
    attempts: 0,
    result: null,
    error: null,
    finishedAt: null,
  };
}

/** 保留策略：非终态全留；终态按 updatedAt 只留最近 TERMINAL_RETENTION 条。 */
export function pruneJobs(jobs: Job[], retention: number = TERMINAL_RETENTION): Job[] {
  const terminal = jobs
    .filter((j) => isTerminal(j.status))
    .sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt);
  const keepTerminal = new Set(terminal.slice(0, retention).map((j) => j.id));
  return jobs.filter((j) => !isTerminal(j.status) || keepTerminal.has(j.id));
}

export interface EnqueueResult {
  jobs: Job[];
  job: Job;
  duplicate: boolean;
}

/** 幂等入队：同 idempotencyKey 已存在（未被保留策略清掉）则返回原单。 */
export function enqueueJob(jobs: Job[], input: JobEnqueueInput, now: number, id: string): EnqueueResult {
  const v = validateEnqueueInput(input);
  const existing = jobs.find((j) => j.idempotencyKey === v.idempotencyKey);
  if (existing) return { jobs, job: existing, duplicate: true };
  const job = createJob(v, now, id);
  return { jobs: pruneJobs([...jobs, job]), job, duplicate: false };
}

function findJob(jobs: Job[], id: string): Job {
  const job = jobs.find((j) => j.id === id);
  if (!job) throw new QueueError('unknown job id', 404, 'not_found');
  return job;
}

function replace(jobs: Job[], next: Job): Job[] {
  return pruneJobs(jobs.map((j) => (j.id === next.id ? next : j)));
}

function assertTransition(job: Job, to: JobStatus): void {
  if (!canTransition(job.status, to)) {
    throw new QueueError(`illegal transition ${job.status} -> ${to}`, 409, 'illegal_transition');
  }
}

export interface ClaimOptions {
  workerId: string;
  leaseMs?: number;
  /** needs_approval 工单必须显式 approve=true 才可 claim（审批门）。 */
  approve?: boolean;
}

export function claimJob(jobs: Job[], id: string, opts: ClaimOptions, now: number): { jobs: Job[]; job: Job } {
  const workerId = requireString(opts?.workerId, 'workerId', 200);
  const leaseMs = Math.min(Math.max(opts.leaseMs ?? DEFAULT_LEASE_MS, 1000), MAX_LEASE_MS);
  const job = findJob(jobs, id);
  if (isTerminal(job.status)) assertTransition(job, 'claimed'); // 必抛 409

  if (job.status === 'needs_approval' && opts.approve !== true) {
    throw new QueueError('job needs approval; claim with approve=true after approval', 409, 'needs_approval');
  }

  const leaseValid = job.leaseExpiresAt !== null && job.leaseExpiresAt > now;
  if ((job.status === 'claimed' || job.status === 'running') && leaseValid && job.claimedBy !== workerId) {
    throw new QueueError('job already claimed by another worker (lease valid)', 409, 'lease_held');
  }

  // 同一 worker 在租约内再次 claim：claimed -> running（开工/续租）；
  // running 再次 claim 只续租。租约过期后他人可接管（attempts+1）。
  const sameWorker = job.claimedBy === workerId && leaseValid;
  const to: JobStatus = sameWorker ? 'running' : 'claimed';
  assertTransition(job, to);
  const next: Job = {
    ...job,
    status: to,
    claimedBy: workerId,
    leaseExpiresAt: now + leaseMs,
    attempts: sameWorker ? job.attempts : job.attempts + 1,
    updatedAt: now,
  };
  return { jobs: replace(jobs, next), job: next };
}

function assertWorker(job: Job, workerId: string | undefined, now: number): void {
  if (workerId !== undefined && workerId !== null && workerId !== '' && job.claimedBy !== workerId) {
    throw new QueueError('workerId does not match claim holder', 409, 'lease_held');
  }
  if (job.leaseExpiresAt !== null && job.leaseExpiresAt <= now) {
    throw new QueueError('lease expired; re-claim before finishing', 409, 'lease_expired');
  }
}

export function completeJob(
  jobs: Job[],
  id: string,
  opts: { workerId?: string; result?: string },
  now: number,
): { jobs: Job[]; job: Job } {
  const job = findJob(jobs, id);
  assertTransition(job, 'done');
  assertWorker(job, opts?.workerId, now);
  const next: Job = {
    ...job,
    status: 'done',
    result: optionalString(opts?.result, 'result', MAX_RESULT_CHARS),
    error: null,
    leaseExpiresAt: null,
    updatedAt: now,
    finishedAt: now,
  };
  return { jobs: replace(jobs, next), job: next };
}

export function failJob(
  jobs: Job[],
  id: string,
  opts: { workerId?: string; error?: string },
  now: number,
): { jobs: Job[]; job: Job } {
  const job = findJob(jobs, id);
  assertTransition(job, 'failed');
  assertWorker(job, opts?.workerId, now);
  const next: Job = {
    ...job,
    status: 'failed',
    error: optionalString(opts?.error, 'error', MAX_ERROR_CHARS) ?? 'failed',
    leaseExpiresAt: null,
    updatedAt: now,
    finishedAt: now,
  };
  return { jobs: replace(jobs, next), job: next };
}

export function cancelJob(jobs: Job[], id: string, now: number): { jobs: Job[]; job: Job } {
  const job = findJob(jobs, id);
  assertTransition(job, 'cancelled');
  const next: Job = {
    ...job,
    status: 'cancelled',
    leaseExpiresAt: null,
    updatedAt: now,
    finishedAt: now,
  };
  return { jobs: replace(jobs, next), job: next };
}

export interface JobListFilter {
  status?: string;
  backendId?: string;
  limit?: number;
}

export function listJobs(jobs: Job[], filter: JobListFilter = {}): Job[] {
  const limit = Math.min(Math.max(filter.limit ?? 100, 1), 500);
  return jobs
    .filter((j) => !filter.status || j.status === filter.status)
    .filter((j) => !filter.backendId || j.backendId === filter.backendId)
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, limit);
}
