// 事件日志：append-only JSONL，单调 seq，5MB 轮转留一份（.1）。
// 脱敏硬线：只记类型/路由/状态/backendId/jobId/长度等元数据，
// 绝不记正文、页面内容、token、截图。写入走字段白名单，
// 调用方就算误传 prompt/text/token 也会被丢弃。
import fs from 'node:fs';
import path from 'node:path';
import type { ForgeEvent, ForgeEventInput } from './types';

export const EVENTS_FILE = 'forge-desk-events.jsonl';
export const MAX_EVENT_LOG_BYTES = 5 * 1024 * 1024;
export const MAX_EVENT_READ_LIMIT = 1000;

const STRING_FIELDS = ['route', 'method', 'backendId', 'jobId', 'accountId', 'errorCode'] as const;
const NUMBER_FIELDS = ['status', 'length', 'count', 'durationMs'] as const;

/** 白名单脱敏：只保留已知安全字段，其余一律丢弃。 */
export function sanitizeEvent(input: ForgeEventInput): Omit<ForgeEvent, 'seq' | 'ts'> {
  const type = typeof input?.type === 'string' && input.type.trim() ? input.type.trim().slice(0, 100) : 'unknown';
  const out: Record<string, unknown> = { type };
  for (const field of STRING_FIELDS) {
    const value = (input as Record<string, unknown>)?.[field];
    if (typeof value === 'string' && value) out[field] = value.slice(0, 200);
  }
  for (const field of NUMBER_FIELDS) {
    const value = (input as Record<string, unknown>)?.[field];
    if (typeof value === 'number' && Number.isFinite(value)) out[field] = value;
  }
  if (input?.outcome === 'ok' || input?.outcome === 'rejected' || input?.outcome === 'error') {
    out.outcome = input.outcome;
  }
  return out as Omit<ForgeEvent, 'seq' | 'ts'>;
}

export class EventLog {
  private lastSeq: number;

  constructor(
    private readonly filePath: string,
    private readonly maxBytes: number = MAX_EVENT_LOG_BYTES,
    private readonly now: () => number = Date.now,
  ) {
    this.lastSeq = this.scanLastSeq();
  }

  static inDir(dir: string): EventLog {
    return new EventLog(path.join(dir, EVENTS_FILE));
  }

  private rotatedPath(): string {
    return `${this.filePath}.1`;
  }

  /** 只读文件尾部找最大 seq，避免启动时全量解析（文件上限 5MB×2）。 */
  private scanLastSeq(): number {
    let max = 0;
    for (const file of [this.rotatedPath(), this.filePath]) {
      try {
        const size = fs.statSync(file).size;
        const readBytes = Math.min(size, 64 * 1024);
        const buf = Buffer.alloc(readBytes);
        const fd = fs.openSync(file, 'r');
        try {
          fs.readSync(fd, buf, 0, readBytes, size - readBytes);
        } finally {
          fs.closeSync(fd);
        }
        for (const line of buf.toString('utf-8').split('\n')) {
          try {
            const parsed = JSON.parse(line) as Partial<ForgeEvent>;
            if (typeof parsed.seq === 'number' && parsed.seq > max) max = parsed.seq;
          } catch {
            /* 尾部截断行/坏行跳过 */
          }
        }
      } catch {
        /* 文件不存在：seq 从 0 起 */
      }
    }
    return max;
  }

  append(input: ForgeEventInput): ForgeEvent {
    const event: ForgeEvent = {
      seq: this.lastSeq + 1,
      ts: typeof input?.ts === 'number' ? input.ts : this.now(),
      ...sanitizeEvent(input),
    };
    const line = JSON.stringify(event) + '\n';
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    try {
      const size = fs.statSync(this.filePath).size;
      if (size > 0 && size + Buffer.byteLength(line, 'utf-8') > this.maxBytes) {
        // 轮转只留一份：旧 .1 被覆盖。
        fs.renameSync(this.filePath, this.rotatedPath());
      }
    } catch {
      /* 文件尚不存在 */
    }
    fs.appendFileSync(this.filePath, line, 'utf-8');
    this.lastSeq = event.seq;
    return event;
  }

  /** 增量读：seq > since，按 seq 升序，limit 封顶 1000。跨轮转文件合并。 */
  read(since: number = 0, limit: number = 100): { events: ForgeEvent[]; lastSeq: number } {
    const capped = Math.min(Math.max(Math.floor(limit) || 100, 1), MAX_EVENT_READ_LIMIT);
    const events: ForgeEvent[] = [];
    for (const file of [this.rotatedPath(), this.filePath]) {
      let raw: string;
      try {
        raw = fs.readFileSync(file, 'utf-8');
      } catch {
        continue;
      }
      for (const line of raw.split('\n')) {
        if (!line.trim()) continue;
        try {
          const parsed = JSON.parse(line) as ForgeEvent;
          if (typeof parsed.seq === 'number' && parsed.seq > since) events.push(parsed);
        } catch {
          /* 坏行跳过 */
        }
      }
    }
    events.sort((a, b) => a.seq - b.seq);
    return { events: events.slice(0, capped), lastSeq: this.lastSeq };
  }
}
