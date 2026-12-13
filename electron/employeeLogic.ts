// AI 员工档案（纯函数，无 Electron 依赖）。
// 方法参考 Muse4AI（https://github.com/andrew-babo/muse4ai，MIT）的
// 「员工 = 持久档案（身份/灵魂/记忆/技能）+ 按 handle 派单 + 任务编号」
// 思路；本文件为自研实现，不搬运其代码、不引入其依赖。
// 与 Muse4AI 的关键区别：ForgeDesk 不驱动 Muse 网页会话自动执行，
// 派单只是把组装好的简报入工单队列（纯台账），执行仍由总控/用户决定。
// 见 docs/ai-employees.md。
import type { Employee, EmployeeBundle, EmployeeInput } from './types';

export class EmployeeError extends Error {
  constructor(
    message: string,
    readonly status: number = 400,
  ) {
    super(message);
    this.name = 'EmployeeError';
  }
}

export const MAX_EMPLOYEES = 50;
export const MAX_FIELD_CHARS = 8000;
export const MAX_SKILLS = 32;
export const MAX_SKILL_CHARS = 4000;
export const MAX_TASK_CHARS = 12000;
export const DEFAULT_CONCURRENCY = 1;
export const MAX_CONCURRENCY = 20;

const HANDLE_RE = /^@[a-z0-9][a-z0-9_-]{1,31}$/;

/** handle 统一成 @小写 形式；不合法返回 null。 */
export function normalizeHandle(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let h = raw.trim().toLowerCase();
  if (!h.startsWith('@')) h = `@${h}`;
  return HANDLE_RE.test(h) ? h : null;
}

function cleanText(value: unknown, field: string, max = MAX_FIELD_CHARS): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new EmployeeError(`${field} must be a string`);
  const text = value.trim();
  if (text.length > max) throw new EmployeeError(`${field} exceeds ${max} chars`);
  return text;
}

function cleanSkills(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new EmployeeError('skills must be an array of strings');
  if (value.length > MAX_SKILLS) throw new EmployeeError(`skills exceeds ${MAX_SKILLS} entries`);
  return value.map((s, i) => {
    const text = cleanText(s, `skills[${i}]`, MAX_SKILL_CHARS);
    if (!text) throw new EmployeeError(`skills[${i}] must not be empty`);
    return text;
  });
}

function cleanConcurrency(value: unknown): number {
  if (value === undefined || value === null) return DEFAULT_CONCURRENCY;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > MAX_CONCURRENCY) {
    throw new EmployeeError(`concurrency must be an integer 1..${MAX_CONCURRENCY}`);
  }
  return value;
}

/**
 * 新建或更新员工（按 handle upsert）。
 * 硬约束（学 Muse4AI 的一对一绑定）：一个员工同时只绑一个账号，
 * 一个账号同时只供一个员工；冲突返回 409，不静默抢绑。
 * 更新时未提供的字段保留原值；accountId 传 null 表示解绑。
 */
export function upsertEmployee(
  employees: Employee[],
  input: EmployeeInput,
  now: number,
): { employees: Employee[]; employee: Employee; created: boolean } {
  const handle = normalizeHandle(input.handle);
  if (!handle) throw new EmployeeError('handle must look like @scriptwriter (letters/digits/-/_ , 2-32 chars)');
  const existing = employees.find((e) => e.handle === handle) ?? null;
  if (!existing && employees.length >= MAX_EMPLOYEES) {
    throw new EmployeeError(`employee limit reached (${MAX_EMPLOYEES})`, 409);
  }

  const accountId =
    input.accountId === undefined ? (existing?.accountId ?? null) : input.accountId === null ? null : cleanText(input.accountId, 'accountId', 200) || null;
  if (accountId) {
    const holder = employees.find((e) => e.handle !== handle && e.accountId === accountId);
    if (holder) {
      throw new EmployeeError(`account already bound to ${holder.handle}; unbind it first`, 409);
    }
  }

  const employee: Employee = {
    handle,
    displayName: input.displayName === undefined ? (existing?.displayName ?? handle.slice(1)) : cleanText(input.displayName, 'displayName', 120) || handle.slice(1),
    role: input.role === undefined ? (existing?.role ?? '') : cleanText(input.role, 'role', 200),
    accountId,
    identity: input.identity === undefined ? (existing?.identity ?? '') : cleanText(input.identity, 'identity'),
    soul: input.soul === undefined ? (existing?.soul ?? '') : cleanText(input.soul, 'soul'),
    memory: input.memory === undefined ? (existing?.memory ?? '') : cleanText(input.memory, 'memory'),
    skills: input.skills === undefined ? [...(existing?.skills ?? [])] : cleanSkills(input.skills),
    concurrency: input.concurrency === undefined ? (existing?.concurrency ?? DEFAULT_CONCURRENCY) : cleanConcurrency(input.concurrency),
    taskSeq: existing?.taskSeq ?? 0,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };

  const next = existing
    ? employees.map((e) => (e.handle === handle ? employee : e))
    : [...employees, employee];
  return { employees: next, employee, created: !existing };
}

export function removeEmployee(employees: Employee[], handleRaw: unknown): { employees: Employee[]; removed: Employee } {
  const handle = normalizeHandle(handleRaw);
  const removed = handle ? employees.find((e) => e.handle === handle) : undefined;
  if (!removed) throw new EmployeeError(`unknown employee: ${String(handleRaw)}`, 404);
  return { employees: employees.filter((e) => e.handle !== removed.handle), removed };
}

export function findEmployee(employees: Employee[], handleRaw: unknown): Employee | null {
  const handle = normalizeHandle(handleRaw);
  return handle ? (employees.find((e) => e.handle === handle) ?? null) : null;
}

/** 任务编号：handle 首字母大写 + 四位序号，如 @scriptwriter 第 12 单 → S-0012。 */
export function taskCode(employee: Employee, seq: number): string {
  const letter = employee.handle.replace('@', '').charAt(0).toUpperCase() || 'T';
  return `${letter}-${String(seq).padStart(4, '0')}`;
}

/**
 * 把员工档案 + 本次任务组装成一份自包含简报（入工单 prompt）。
 * 档案是「人设与规矩」，任务是「这次干什么」，分开写清，
 * 执行席拿到简报即可开工，不依赖聊天上下文。
 */
export function composeBrief(employee: Employee, taskRaw: unknown, code: string): string {
  const task = cleanText(taskRaw, 'task', MAX_TASK_CHARS);
  if (!task) throw new EmployeeError('task required');
  const parts: string[] = [
    `# 任务 ${code} → ${employee.handle}（${employee.displayName}${employee.role ? `，${employee.role}` : ''}）`,
  ];
  if (employee.identity) parts.push(`## 身份\n${employee.identity}`);
  if (employee.soul) parts.push(`## 风格与规矩\n${employee.soul}`);
  if (employee.memory) parts.push(`## 长期记忆\n${employee.memory}`);
  if (employee.skills.length) {
    parts.push(`## 技能\n${employee.skills.map((s, i) => `### 技能 ${i + 1}\n${s}`).join('\n\n')}`);
  }
  parts.push(`## 本次任务\n${task}`);
  parts.push('## 交付要求\n完成任务后把结果完整交回；做不到或信息不足时明确说清卡在哪，不要编造。');
  return parts.join('\n\n');
}

/** 导出可移植档案包：默认不带账号绑定（换机/换号时档案跟人走，登录态不跟）。 */
export function exportBundle(employee: Employee, now: number, includeAccountBinding = false): EmployeeBundle {
  return {
    kind: 'forgedesk-employee',
    version: 1,
    exportedAt: now,
    employee: {
      handle: employee.handle,
      displayName: employee.displayName,
      role: employee.role,
      accountId: includeAccountBinding ? employee.accountId : null,
      identity: employee.identity,
      soul: employee.soul,
      memory: employee.memory,
      skills: [...employee.skills],
      concurrency: employee.concurrency,
    },
  };
}

/** 校验并解包导入的档案包；形状不对直接拒绝，不猜。 */
export function parseBundle(raw: unknown): EmployeeInput {
  if (!raw || typeof raw !== 'object') throw new EmployeeError('bundle must be an object');
  const bundle = raw as Partial<EmployeeBundle>;
  if (bundle.kind !== 'forgedesk-employee' || bundle.version !== 1 || !bundle.employee) {
    throw new EmployeeError('not a forgedesk-employee v1 bundle');
  }
  const e = bundle.employee as EmployeeInput;
  if (!normalizeHandle(e.handle)) throw new EmployeeError('bundle employee.handle invalid');
  // 字段级校验交给 upsertEmployee，这里只回传输入形状。
  return {
    handle: e.handle,
    displayName: e.displayName,
    role: e.role,
    accountId: e.accountId ?? null,
    identity: e.identity,
    soul: e.soul,
    memory: e.memory,
    skills: e.skills,
    concurrency: e.concurrency,
  };
}
