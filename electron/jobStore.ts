// 工单落盘：独立文件 forge-desk-jobs.json（userData 目录），
// tmp + rename 原子写。注意：prompt / result 为明文落盘（见
// docs/agent-backends.md），不要把密钥/密码写进工单。
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Job, JobEnqueueInput } from './types';
import {
  cancelJob,
  claimJob,
  completeJob,
  enqueueJob,
  failJob,
  listJobs,
  pruneJobs,
  type ClaimOptions,
  type JobListFilter,
} from './queueLogic';

export const JOBS_FILE = 'forge-desk-jobs.json';

interface JobsFileShape {
  version: 1;
  jobs: Job[];
}

export class JobStore {
  private jobs: Job[];

  constructor(
    private readonly filePath: string,
    private readonly now: () => number = Date.now,
    private readonly newId: () => string = () => randomUUID(),
  ) {
    this.jobs = this.load();
  }

  static inDir(dir: string): JobStore {
    return new JobStore(path.join(dir, JOBS_FILE));
  }

  private load(): Job[] {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as Partial<JobsFileShape>;
      if (!Array.isArray(parsed.jobs)) return [];
      // 只接受形状完整的记录，坏记录丢弃而不是整文件报废。
      const valid = parsed.jobs.filter(
        (j): j is Job =>
          Boolean(j) &&
          typeof j.id === 'string' &&
          typeof j.idempotencyKey === 'string' &&
          typeof j.prompt === 'string' &&
          typeof j.status === 'string',
      );
      return pruneJobs(valid);
    } catch {
      return [];
    }
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp-${process.pid}`;
    const body: JobsFileShape = { version: 1, jobs: this.jobs };
    fs.writeFileSync(tmp, JSON.stringify(body, null, 2), 'utf-8');
    fs.renameSync(tmp, this.filePath);
  }

  enqueue(input: JobEnqueueInput): { job: Job; duplicate: boolean } {
    const result = enqueueJob(this.jobs, input, this.now(), this.newId());
    if (!result.duplicate) {
      this.jobs = result.jobs;
      this.save();
    }
    return { job: result.job, duplicate: result.duplicate };
  }

  list(filter: JobListFilter = {}): Job[] {
    return listJobs(this.jobs, filter);
  }

  get(id: string): Job | null {
    return this.jobs.find((j) => j.id === id) ?? null;
  }

  findByIdempotencyKey(key: string): Job | null {
    return this.jobs.find((j) => j.idempotencyKey === key) ?? null;
  }

  claim(id: string, opts: ClaimOptions): Job {
    const result = claimJob(this.jobs, id, opts, this.now());
    this.jobs = result.jobs;
    this.save();
    return result.job;
  }

  complete(id: string, opts: { workerId?: string; result?: string }): Job {
    const result = completeJob(this.jobs, id, opts, this.now());
    this.jobs = result.jobs;
    this.save();
    return result.job;
  }

  fail(id: string, opts: { workerId?: string; error?: string }): Job {
    const result = failJob(this.jobs, id, opts, this.now());
    this.jobs = result.jobs;
    this.save();
    return result.job;
  }

  cancel(id: string): Job {
    const result = cancelJob(this.jobs, id, this.now());
    this.jobs = result.jobs;
    this.save();
    return result.job;
  }
}
