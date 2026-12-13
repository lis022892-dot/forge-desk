// Local control API: lets the owner's assistant operate already-logged-in
// account pages inside ForgeDesk, plus a whitelisted local file proxy.
//
// Security boundaries (hard lines):
// - Binds 127.0.0.1 only. Every /api/* request needs header X-Forge-Token
//   matching the random token written to <userData>/control-token.txt.
// - No arbitrary-JS endpoint: page interaction is fixed scripts only
//   (read innerText / fill input / click selector / screenshot).
// - Never reads cookies, never exports sessions, never automates
//   login / QR / password / payment.
// - File access is confined to whitelist roots (exe dir + user-added dirs),
//   path traversal and symlink escapes are rejected, 5MB single-file cap.
// - When the PIN lock is engaged, page/file endpoints refuse (423).
// - Backend registry / job queue / event log are ledger-only in phase 1:
//   enqueueing a job never executes anything by itself.
//
// This module has no Electron runtime dependency (structural types only),
// so scripts/test-control-api.mjs can exercise it with fakes.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {
  MAX_BODY_BYTES,
  MAX_FILE_BYTES,
  MAX_READ_CHARS,
  humanDelayMs,
  isFileSizeAllowed,
  isPathInside,
  portCandidates,
  resolveWithinRoots,
  tokenMatches,
  truncateText,
} from './controlLogic';
import { QueueError, type ClaimOptions, type JobListFilter } from './queueLogic';
import { EmployeeError } from './employeeLogic';
import type {
  BackendDescriptor,
  Employee,
  EmployeeBundle,
  EmployeeInput,
  ForgeEvent,
  ForgeEventInput,
  Job,
  JobEnqueueInput,
} from './types';

export interface ControlWebContents {
  executeJavaScript(code: string): Promise<unknown>;
  capturePage(): Promise<{ toPNG(): Buffer; getSize(): { width: number; height: number } }>;
  getURL(): string;
  getTitle(): string;
  isLoading(): boolean;
  once(event: 'did-finish-load', listener: () => void): void;
}

/** 工单台账（一期纯台账，不自动执行）。可选：老 fake 不提供也不破。 */
export interface ControlJobs {
  enqueue(input: JobEnqueueInput): { job: Job; duplicate: boolean };
  list(filter?: JobListFilter): Job[];
  findByIdempotencyKey?(key: string): Job | null;
  claim(id: string, opts: ClaimOptions): Job;
  complete(id: string, opts: { workerId?: string; result?: string }): Job;
  fail(id: string, opts: { workerId?: string; error?: string }): Job;
  cancel(id: string): Job;
}

/** AI 员工档案（学 Muse4AI 方法）。可选：老 fake 不提供也不破。 */
export interface ControlEmployees {
  list(): Employee[];
  get(handle: string): Employee | null;
  upsert(input: EmployeeInput): { employee: Employee; created: boolean };
  remove(handle: string): Employee;
  exportBundle(handle: string, includeAccountBinding?: boolean): EmployeeBundle;
  importBundle(raw: unknown): { employee: Employee; created: boolean };
  brief(handle: string, task: string): { employee: Employee; code: string; prompt: string };
}

/** 事件日志（脱敏）。可选：老 fake 不提供也不破。 */
export interface ControlEvents {
  append(input: ForgeEventInput): ForgeEvent;
  read(since?: number, limit?: number): { events: ForgeEvent[]; lastSeq: number };
}

export interface ControlDeps {
  version: string;
  exeDir: string;
  userDataDir: string;
  listAccounts(): { id: string; name: string; url: string; active: boolean; loggedOut: boolean; hasView: boolean }[];
  getActiveId(): string | null;
  /** Switch view + persist active id. Returns false for unknown account. */
  activate(accountId: string): boolean;
  getWebContents(accountId: string): ControlWebContents | null;
  isLoggedOut(accountId: string): boolean;
  isLocked(): boolean;
  /** Extra whitelist roots from settings (exe dir is always included). */
  fileRoots(): string[];
  /** Backend registry snapshot (optional; absent -> GET /api/backends 501). */
  listBackends?: () => BackendDescriptor[];
  jobs?: ControlJobs;
  events?: ControlEvents;
  employees?: ControlEmployees;
}

export interface ControlInfo {
  enabled: boolean;
  port: number | null;
  tokenPath: string;
  userDataDir: string;
  exeDir: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface EventMeta {
  route: string;
  method: string;
  backendId?: string;
  jobId?: string;
  length?: number;
  count?: number;
}

export class ControlServer {
  private server: http.Server | null = null;
  private eventMeta = new WeakMap<http.ServerResponse, EventMeta>();
  private port: number | null = null;
  private token = '';
  private readonly tokenPath: string;

  constructor(private deps: ControlDeps) {
    this.tokenPath = path.join(deps.userDataDir, 'control-token.txt');
  }

  info(): ControlInfo {
    return {
      enabled: this.server !== null,
      port: this.port,
      tokenPath: this.tokenPath,
      userDataDir: this.deps.userDataDir,
      exeDir: this.deps.exeDir,
    };
  }

  /** Generate a fresh token, write it to userData, bind 127.0.0.1 (port scan). */
  async start(basePort?: number): Promise<ControlInfo> {
    if (this.server) return this.info();
    this.token = randomBytes(32).toString('hex');
    fs.mkdirSync(this.deps.userDataDir, { recursive: true });
    fs.writeFileSync(this.tokenPath, this.token + '\n', { encoding: 'utf-8', mode: 0o600 });
    try {
      fs.chmodSync(this.tokenPath, 0o600);
    } catch {
      /* Windows ACLs: best effort only */
    }

    let lastErr: unknown = null;
    for (const port of portCandidates(basePort)) {
      try {
        await this.listen(port);
        this.port = port;
        console.log(`[ForgeDesk] control API on http://127.0.0.1:${port} (token: ${this.tokenPath})`);
        return this.info();
      } catch (err) {
        lastErr = err;
        if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE') break;
      }
    }
    this.server = null;
    this.port = null;
    throw lastErr instanceof Error ? lastErr : new Error('control API failed to bind');
  }

  private listen(port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const srv = http.createServer((req, res) => {
        this.handle(req, res).catch((err) => {
          this.send(res, 500, { ok: false, error: String(err) });
        });
      });
      srv.once('error', reject);
      srv.listen(port, '127.0.0.1', () => {
        srv.removeListener('error', reject);
        this.server = srv;
        resolve();
      });
    });
  }

  stop(): void {
    this.server?.close();
    this.server = null;
    this.port = null;
  }

  /** 给本次响应补脱敏事件元数据（只记 id/长度，绝不记正文）。 */
  private markEvent(res: http.ServerResponse, patch: Partial<EventMeta>): void {
    const meta = this.eventMeta.get(res);
    if (meta) Object.assign(meta, patch);
  }

  private send(res: http.ServerResponse, status: number, body: unknown): void {
    const raw = JSON.stringify(body);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(raw);
    // handler 成功/拒绝埋点（脱敏）。status/events 的成功响应不记：
    // 前者常被轮询、后者会自我引用，避免日志被刷爆。
    const meta = this.eventMeta.get(res);
    this.eventMeta.delete(res);
    if (!meta || !this.deps.events) return;
    if (status < 400 && (meta.route === 'GET /api/status' || meta.route === 'GET /api/events')) return;
    try {
      this.deps.events.append({
        type: status < 400 ? 'control.ok' : status < 500 ? 'control.rejected' : 'control.error',
        route: meta.route,
        method: meta.method,
        status,
        outcome: status < 400 ? 'ok' : status < 500 ? 'rejected' : 'error',
        backendId: meta.backendId,
        jobId: meta.jobId,
        length: meta.length,
        count: meta.count,
      });
    } catch {
      /* 事件日志写失败绝不影响 API 响应 */
    }
  }

  private readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let size = 0;
      req.on('data', (c: Buffer) => {
        size += c.length;
        if (size > MAX_BODY_BYTES) {
          reject(new Error('body too large'));
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf-8').trim();
        if (!raw) return resolve({});
        try {
          resolve(JSON.parse(raw) as Record<string, unknown>);
        } catch {
          reject(new Error('invalid JSON body'));
        }
      });
      req.on('error', reject);
    });
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const route = `${req.method} ${url.pathname}`;
    this.eventMeta.set(res, { route, method: req.method ?? '' });

    if (!url.pathname.startsWith('/api/')) return this.send(res, 404, { ok: false, error: 'not found' });
    if (!tokenMatches(req.headers['x-forge-token'] as string | undefined, this.token)) {
      return this.send(res, 401, { ok: false, error: 'invalid or missing X-Forge-Token' });
    }

    // PIN lock engaged: status only, everything else refuses.
    if (this.deps.isLocked() && route !== 'GET /api/status') {
      return this.send(res, 423, { ok: false, error: 'ForgeDesk is PIN-locked' });
    }

    try {
      switch (route) {
        case 'GET /api/status':
          return this.send(res, 200, {
            ok: true,
            version: this.deps.version,
            accounts: this.deps.listAccounts(),
            activeId: this.deps.getActiveId(),
            locked: this.deps.isLocked(),
            dataDir: this.deps.userDataDir,
            exeDir: this.deps.exeDir,
          });
        case 'POST /api/switch': {
          const body = await this.readBody(req);
          const accountId = String(body.accountId ?? '');
          this.markEvent(res, { backendId: accountId || undefined });
          if (!this.deps.activate(accountId)) return this.send(res, 404, { ok: false, error: 'unknown accountId' });
          return this.send(res, 200, { ok: true, activeId: this.deps.getActiveId() });
        }
        case 'GET /api/read':
          return await this.handleRead(url, res);
        case 'POST /api/type':
          return await this.handleType(req, res);
        case 'POST /api/click':
          return await this.handleClick(req, res);
        case 'GET /api/screenshot':
          return await this.handleScreenshot(url, res);
        case 'GET /api/files/list':
          return this.handleFilesList(url, res);
        case 'POST /api/files/read':
          return await this.handleFilesRead(req, res);
        case 'POST /api/files/write':
          return await this.handleFilesWrite(req, res);
        case 'GET /api/backends':
          return this.handleBackends(res);
        case 'POST /api/jobs':
          return await this.handleJobsCreate(req, res);
        case 'GET /api/jobs':
          return this.handleJobsList(url, res);
        case 'GET /api/events':
          return this.handleEvents(url, res);
        case 'GET /api/employees':
          return this.handleEmployeesList(res);
        case 'POST /api/employees':
          return await this.handleEmployeesUpsert(req, res);
        case 'POST /api/employees/import':
          return await this.handleEmployeesImport(req, res);
        default: {
          const jobAction = url.pathname.match(/^\/api\/jobs\/([^/]+)\/(claim|complete|fail|cancel)$/);
          if (req.method === 'POST' && jobAction) {
            return await this.handleJobAction(req, res, decodeURIComponent(jobAction[1]), jobAction[2]);
          }
          const empAction = url.pathname.match(/^\/api\/employees\/([^/]+)\/(brief|export|delete)$/);
          if (req.method === 'POST' && empAction) {
            return await this.handleEmployeeAction(req, res, decodeURIComponent(empAction[1]), empAction[2]);
          }
          const empGet = url.pathname.match(/^\/api\/employees\/([^/]+)$/);
          if (req.method === 'GET' && empGet) {
            return this.handleEmployeeGet(res, decodeURIComponent(empGet[1]));
          }
          return this.send(res, 404, { ok: false, error: `unknown route: ${route}` });
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const status =
        err instanceof QueueError || err instanceof EmployeeError
          ? err.status
          : msg === 'body too large'
            ? 413
            : msg === 'invalid JSON body'
              ? 400
              : 500;
      return this.send(res, status, { ok: false, error: msg });
    }
  }

  /** Resolve accountId -> webContents, waiting briefly for first load. */
  private async requirePage(
    accountId: string,
    res: http.ServerResponse,
  ): Promise<ControlWebContents | null> {
    if (!accountId) {
      this.send(res, 400, { ok: false, error: 'accountId required' });
      return null;
    }
    const wc = this.deps.getWebContents(accountId);
    if (!wc) {
      this.send(res, 404, { ok: false, error: 'unknown accountId' });
      return null;
    }
    if (wc.isLoading()) {
      await Promise.race([new Promise<void>((r) => wc.once('did-finish-load', r)), sleep(8000)]);
    }
    return wc;
  }

  private async handleRead(url: URL, res: http.ServerResponse): Promise<void> {
    const accountId = url.searchParams.get('accountId') ?? '';
    this.markEvent(res, { backendId: accountId || undefined });
    const wc = await this.requirePage(accountId, res);
    if (!wc) return;
    const result = (await wc.executeJavaScript(`/*forge:read*/ (() => ({
      text: (document.body ? document.body.innerText : '').slice(0, ${MAX_READ_CHARS}),
      url: location.href,
      title: document.title,
    }))()`)) as { text: string; url: string; title: string };
    this.markEvent(res, { length: (result.text ?? '').length });
    this.send(res, 200, {
      ok: true,
      accountId,
      loggedOut: this.deps.isLoggedOut(accountId),
      url: result.url,
      title: result.title,
      text: truncateText(result.text ?? ''),
    });
  }

  private async handleType(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const body = await this.readBody(req);
    const accountId = String(body.accountId ?? '');
    const text = typeof body.text === 'string' ? body.text : '';
    const submit = body.submit === true;
    this.markEvent(res, { backendId: accountId || undefined, length: text.length });
    if (!text) return this.send(res, 400, { ok: false, error: 'text required' });
    const wc = await this.requirePage(accountId, res);
    if (!wc) return;

    await sleep(humanDelayMs()); // human pace before typing
    const literal = JSON.stringify(text);
    const result = (await wc.executeJavaScript(`/*forge:type*/ (() => {
      const visible = (el) => {
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && !el.disabled && !el.readOnly;
      };
      const candidates = [...document.querySelectorAll('textarea, [contenteditable="true"], [contenteditable=""], [role="textbox"]')].filter(visible);
      const el = candidates[candidates.length - 1];
      if (!el) return { filled: false, submitted: false, method: null };
      el.focus();
      if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
        const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (setter) setter.call(el, ${literal}); else el.value = ${literal};
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      } else {
        document.execCommand('selectAll', false, null);
        document.execCommand('insertText', false, ${literal});
      }
      let submitted = false, method = null;
      if (${submit ? 'true' : 'false'}) {
        const btns = [...document.querySelectorAll('button, [role="button"]')].filter(visible);
        const send = btns.find((b) => /send|发送|提交|submit/i.test(
          (b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('title') || '') + ' ' + (b.textContent || '').trim().slice(0, 20)));
        if (send) { send.click(); submitted = true; method = 'button'; }
        else {
          for (const type of ['keydown', 'keypress', 'keyup']) {
            el.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
          }
          submitted = true; method = 'enter';
        }
      }
      return { filled: true, submitted, method };
    })()`)) as { filled: boolean; submitted: boolean; method: string | null };
    if (!result.filled) return this.send(res, 409, { ok: false, error: 'no visible input found on page', ...result });
    this.send(res, 200, { ok: true, accountId, ...result });
  }

  private async handleClick(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const body = await this.readBody(req);
    const accountId = String(body.accountId ?? '');
    const selector = typeof body.selector === 'string' ? body.selector : '';
    this.markEvent(res, { backendId: accountId || undefined, length: selector.length });
    if (!selector || selector.length > 500) return this.send(res, 400, { ok: false, error: 'selector required (max 500 chars)' });
    const wc = await this.requirePage(accountId, res);
    if (!wc) return;
    await sleep(humanDelayMs());
    let clicked: boolean;
    try {
      clicked = (await wc.executeJavaScript(`/*forge:click*/ (() => {
        let el;
        try { el = document.querySelector(${JSON.stringify(selector)}); } catch { return 'invalid'; }
        if (!el) return false;
        el.scrollIntoView({ block: 'center' });
        el.click();
        return true;
      })()`)) as boolean;
    } catch {
      return this.send(res, 400, { ok: false, error: 'invalid selector' });
    }
    if ((clicked as unknown) === 'invalid') return this.send(res, 400, { ok: false, error: 'invalid selector' });
    this.send(res, 200, { ok: true, accountId, clicked: clicked === true });
  }

  private async handleScreenshot(url: URL, res: http.ServerResponse): Promise<void> {
    const accountId = url.searchParams.get('accountId') ?? '';
    this.markEvent(res, { backendId: accountId || undefined });
    const wc = await this.requirePage(accountId, res);
    if (!wc) return;
    const image = await wc.capturePage();
    const size = image.getSize();
    if (size.width === 0 || size.height === 0) {
      return this.send(res, 409, { ok: false, error: 'view has no size (background/hidden view); switch to it first' });
    }
    this.send(res, 200, {
      ok: true,
      accountId,
      mime: 'image/png',
      width: size.width,
      height: size.height,
      data: image.toPNG().toString('base64'),
    });
  }


  // ---- 后端注册表 / 工单台账 / 事件日志（一期纯台账，不自动执行）----

  private handleBackends(res: http.ServerResponse): void {
    if (!this.deps.listBackends) return this.send(res, 501, { ok: false, error: 'backend registry not available' });
    const backends = this.deps.listBackends();
    this.markEvent(res, { count: backends.length });
    this.send(res, 200, { ok: true, backends });
  }

  private async handleJobsCreate(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!this.deps.jobs) return this.send(res, 501, { ok: false, error: 'job queue not available' });
    const body = await this.readBody(req);
    const input: JobEnqueueInput = {
      idempotencyKey: body.idempotencyKey as string,
      prompt: body.prompt as string,
      backendId: (body.backendId as string | null | undefined) ?? null,
      title: (body.title as string | null | undefined) ?? null,
      requiresApproval: body.requiresApproval === true,
    };
    this.markEvent(res, {
      backendId: typeof input.backendId === 'string' ? input.backendId : undefined,
      length: typeof input.prompt === 'string' ? input.prompt.length : undefined,
    });
    const { job, duplicate } = this.deps.jobs.enqueue(input); // QueueError -> handle() 映射状态码
    this.markEvent(res, { jobId: job.id });
    this.send(res, duplicate ? 200 : 201, { ok: true, job, duplicate });
  }

  private handleJobsList(url: URL, res: http.ServerResponse): void {
    if (!this.deps.jobs) return this.send(res, 501, { ok: false, error: 'job queue not available' });
    const limitParam = Number(url.searchParams.get('limit'));
    const jobs = this.deps.jobs.list({
      status: url.searchParams.get('status') ?? undefined,
      backendId: url.searchParams.get('backendId') ?? undefined,
      limit: Number.isFinite(limitParam) && limitParam > 0 ? limitParam : undefined,
    });
    this.markEvent(res, { count: jobs.length });
    this.send(res, 200, { ok: true, jobs });
  }

  private async handleJobAction(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    jobId: string,
    action: string,
  ): Promise<void> {
    if (!this.deps.jobs) return this.send(res, 501, { ok: false, error: 'job queue not available' });
    const body = await this.readBody(req);
    this.markEvent(res, {
      jobId,
      length:
        typeof body.result === 'string' ? body.result.length : typeof body.error === 'string' ? body.error.length : undefined,
    });
    let job: Job;
    switch (action) {
      case 'claim':
        job = this.deps.jobs.claim(jobId, {
          workerId: body.workerId as string,
          leaseMs: typeof body.leaseMs === 'number' ? body.leaseMs : undefined,
          approve: body.approve === true,
        });
        break;
      case 'complete':
        job = this.deps.jobs.complete(jobId, {
          workerId: typeof body.workerId === 'string' ? body.workerId : undefined,
          result: typeof body.result === 'string' ? body.result : undefined,
        });
        break;
      case 'fail':
        job = this.deps.jobs.fail(jobId, {
          workerId: typeof body.workerId === 'string' ? body.workerId : undefined,
          error: typeof body.error === 'string' ? body.error : undefined,
        });
        break;
      default:
        job = this.deps.jobs.cancel(jobId);
        break;
    }
    this.markEvent(res, { backendId: job.backendId ?? undefined });
    this.send(res, 200, { ok: true, job });
  }

  private handleEvents(url: URL, res: http.ServerResponse): void {
    if (!this.deps.events) return this.send(res, 501, { ok: false, error: 'event log not available' });
    const since = Number(url.searchParams.get('since') ?? 0);
    const limit = Number(url.searchParams.get('limit') ?? 100);
    const result = this.deps.events.read(
      Number.isFinite(since) && since > 0 ? since : 0,
      Number.isFinite(limit) && limit > 0 ? limit : 100,
    );
    this.send(res, 200, { ok: true, events: result.events, lastSeq: result.lastSeq });
  }

  // ---- AI 员工档案（学 Muse4AI 方法：档案/按 handle 派单/任务编号）----
  // 派单只把组装好的简报入工单队列，不自动执行；执行仍由总控/用户决定。

  private handleEmployeesList(res: http.ServerResponse): void {
    if (!this.deps.employees) return this.send(res, 501, { ok: false, error: 'employees not available' });
    const employees = this.deps.employees.list();
    this.markEvent(res, { count: employees.length });
    this.send(res, 200, { ok: true, employees });
  }

  private handleEmployeeGet(res: http.ServerResponse, handle: string): void {
    if (!this.deps.employees) return this.send(res, 501, { ok: false, error: 'employees not available' });
    const employee = this.deps.employees.get(handle);
    if (!employee) return this.send(res, 404, { ok: false, error: `unknown employee: ${handle}` });
    this.markEvent(res, { backendId: employee.accountId ?? undefined });
    this.send(res, 200, { ok: true, employee });
  }

  private async handleEmployeesUpsert(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!this.deps.employees) return this.send(res, 501, { ok: false, error: 'employees not available' });
    const body = await this.readBody(req);
    const { employee, created } = this.deps.employees.upsert(body as unknown as EmployeeInput);
    this.markEvent(res, { backendId: employee.accountId ?? undefined });
    this.send(res, created ? 201 : 200, { ok: true, employee, created });
  }

  private async handleEmployeesImport(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!this.deps.employees) return this.send(res, 501, { ok: false, error: 'employees not available' });
    const body = await this.readBody(req);
    const { employee, created } = this.deps.employees.importBundle(body.bundle ?? body);
    this.markEvent(res, { backendId: employee.accountId ?? undefined });
    this.send(res, created ? 201 : 200, { ok: true, employee, created });
  }

  private async handleEmployeeAction(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    handle: string,
    action: string,
  ): Promise<void> {
    if (!this.deps.employees) return this.send(res, 501, { ok: false, error: 'employees not available' });
    const body = await this.readBody(req);
    if (action === 'delete') {
      const removed = this.deps.employees.remove(handle);
      this.markEvent(res, { backendId: removed.accountId ?? undefined });
      return this.send(res, 200, { ok: true, removed: removed.handle });
    }
    if (action === 'export') {
      const bundle = this.deps.employees.exportBundle(handle, body.includeAccountBinding === true);
      return this.send(res, 200, { ok: true, bundle });
    }
    // brief：按 handle 派单。必填 task + requestId（幂等键，学 Muse4AI
    // task_create 的 unique request_id：重试不重复派单、不烧任务编号）。
    if (!this.deps.jobs) return this.send(res, 501, { ok: false, error: 'job queue not available' });
    const task = typeof body.task === 'string' ? body.task : '';
    const requestId = typeof body.requestId === 'string' ? body.requestId.trim() : '';
    if (!task.trim()) return this.send(res, 400, { ok: false, error: 'task required' });
    if (!requestId) return this.send(res, 400, { ok: false, error: 'requestId required (idempotency key)' });
    const existing = this.deps.jobs.findByIdempotencyKey?.(requestId) ?? null;
    if (existing) {
      this.markEvent(res, { jobId: existing.id, backendId: existing.backendId ?? undefined });
      return this.send(res, 200, { ok: true, job: existing, duplicate: true });
    }
    const { employee, code, prompt } = this.deps.employees.brief(handle, task);
    const { job, duplicate } = this.deps.jobs.enqueue({
      idempotencyKey: requestId,
      prompt,
      backendId: employee.accountId,
      title: `[${code}] ${employee.handle} ${task.trim().slice(0, 60)}`,
      requiresApproval: body.requiresApproval === true,
    });
    this.markEvent(res, { jobId: job.id, backendId: employee.accountId ?? undefined, length: prompt.length });
    this.send(res, duplicate ? 200 : 201, { ok: true, employee, code, job, duplicate });
  }

  // ---- whitelisted file proxy ----

  private roots(): string[] {
    const extra = this.deps.fileRoots().filter((r) => typeof r === 'string' && r.trim());
    return [this.deps.exeDir, ...extra];
  }

  /**
   * Resolve + whitelist-check a requested path, also defeating symlink
   * escapes: the realpath of the target (or its nearest existing parent,
   * for writes to new files) must still be inside a root.
   */
  private resolveAllowed(requested: string): string | null {
    const roots = this.roots();
    const abs = resolveWithinRoots(requested, roots);
    if (!abs) return null;
    let probe = abs;
    while (!fs.existsSync(probe)) {
      const parent = path.dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }
    try {
      const real = fs.realpathSync(probe);
      const suffix = path.relative(probe, abs);
      const realTarget = suffix ? path.join(real, suffix) : real;
      if (!roots.some((r) => isPathInside(r, realTarget))) return null;
    } catch {
      return null;
    }
    return abs;
  }

  private handleFilesList(url: URL, res: http.ServerResponse): void {
    const dirParam = url.searchParams.get('dir') ?? this.deps.exeDir;
    const dir = this.resolveAllowed(dirParam);
    if (!dir) return this.send(res, 403, { ok: false, error: 'directory outside whitelist roots', roots: this.roots() });
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      return this.send(res, 404, { ok: false, error: `cannot list: ${String(err)}` });
    }
    const list = entries.slice(0, 1000).map((e) => {
      const full = path.join(dir, e.name);
      let size: number | null = null;
      let mtime: number | null = null;
      try {
        const st = fs.statSync(full);
        size = e.isFile() ? st.size : null;
        mtime = st.mtimeMs;
      } catch {
        /* broken symlink etc. */
      }
      return { name: e.name, path: full, isDirectory: e.isDirectory(), size, mtime };
    });
    this.send(res, 200, { ok: true, dir, roots: this.roots(), entries: list, truncated: entries.length > 1000 });
  }

  private async handleFilesRead(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const body = await this.readBody(req);
    const requested = String(body.path ?? '');
    const abs = this.resolveAllowed(requested);
    if (!abs) return this.send(res, 403, { ok: false, error: 'path outside whitelist roots', roots: this.roots() });
    let st: fs.Stats;
    try {
      st = fs.statSync(abs);
    } catch {
      return this.send(res, 404, { ok: false, error: 'file not found' });
    }
    if (!st.isFile()) return this.send(res, 400, { ok: false, error: 'not a file' });
    if (!isFileSizeAllowed(st.size)) {
      return this.send(res, 413, { ok: false, error: `file exceeds ${MAX_FILE_BYTES} bytes`, size: st.size });
    }
    const content = fs.readFileSync(abs, 'utf-8');
    this.send(res, 200, { ok: true, path: abs, size: st.size, content });
  }

  private async handleFilesWrite(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const body = await this.readBody(req);
    const requested = String(body.path ?? '');
    const content = typeof body.content === 'string' ? body.content : null;
    if (content === null) return this.send(res, 400, { ok: false, error: 'content (string) required' });
    const bytes = Buffer.byteLength(content, 'utf-8');
    this.markEvent(res, { length: bytes });
    if (!isFileSizeAllowed(bytes)) {
      return this.send(res, 413, { ok: false, error: `content exceeds ${MAX_FILE_BYTES} bytes`, size: bytes });
    }
    const abs = this.resolveAllowed(requested);
    if (!abs) return this.send(res, 403, { ok: false, error: 'path outside whitelist roots', roots: this.roots() });
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const tmp = `${abs}.forge-tmp-${process.pid}`;
    fs.writeFileSync(tmp, content, 'utf-8');
    fs.renameSync(tmp, abs);
    this.send(res, 200, { ok: true, path: abs, size: bytes });
  }
}
