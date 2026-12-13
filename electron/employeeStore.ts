// AI 员工档案落盘：独立文件 forge-desk-employees.json（userData 目录），
// tmp + rename 原子写。每次覆盖前把旧文件备份到 employees-backups/，
// 只留最近 30 份（学 Muse4AI 的档案备份思路，自研实现）。
// 注意：identity/soul/memory/skills 为明文落盘，不要把密码/密钥写进档案。
import fs from 'node:fs';
import path from 'node:path';
import type { Employee, EmployeeBundle, EmployeeInput } from './types';
import {
  EmployeeError,
  composeBrief,
  exportBundle,
  findEmployee,
  parseBundle,
  removeEmployee,
  taskCode,
  upsertEmployee,
} from './employeeLogic';

export const EMPLOYEES_FILE = 'forge-desk-employees.json';
export const EMPLOYEE_BACKUP_DIR = 'employees-backups';
export const MAX_EMPLOYEE_BACKUPS = 30;

interface EmployeesFileShape {
  version: 1;
  employees: Employee[];
}

export class EmployeeStore {
  private employees: Employee[];

  constructor(
    private readonly filePath: string,
    private readonly now: () => number = Date.now,
  ) {
    this.employees = this.load();
  }

  static inDir(dir: string): EmployeeStore {
    return new EmployeeStore(path.join(dir, EMPLOYEES_FILE));
  }

  private load(): Employee[] {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as Partial<EmployeesFileShape>;
      if (!Array.isArray(parsed.employees)) return [];
      return parsed.employees.filter(
        (e): e is Employee =>
          Boolean(e) && typeof e.handle === 'string' && typeof e.displayName === 'string',
      );
    } catch {
      return [];
    }
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    this.backupCurrent();
    const tmp = `${this.filePath}.tmp-${process.pid}`;
    const body: EmployeesFileShape = { version: 1, employees: this.employees };
    fs.writeFileSync(tmp, JSON.stringify(body, null, 2), 'utf-8');
    fs.renameSync(tmp, this.filePath);
  }

  /** 覆盖前备份旧档案并轮转；备份失败不阻断保存（档案本体优先）。 */
  private backupCurrent(): void {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const dir = path.join(path.dirname(this.filePath), EMPLOYEE_BACKUP_DIR);
      fs.mkdirSync(dir, { recursive: true });
      const stamp = new Date(this.now()).toISOString().replace(/[:.]/g, '-');
      fs.copyFileSync(this.filePath, path.join(dir, `employees-${stamp}.json`));
      const backups = fs
        .readdirSync(dir)
        .filter((n) => n.startsWith('employees-') && n.endsWith('.json'))
        .sort();
      for (const stale of backups.slice(0, Math.max(0, backups.length - MAX_EMPLOYEE_BACKUPS))) {
        fs.rmSync(path.join(dir, stale), { force: true });
      }
    } catch {
      /* best effort */
    }
  }

  list(): Employee[] {
    return this.employees.map((e) => ({ ...e, skills: [...e.skills] }));
  }

  get(handle: string): Employee | null {
    const found = findEmployee(this.employees, handle);
    return found ? { ...found, skills: [...found.skills] } : null;
  }

  upsert(input: EmployeeInput): { employee: Employee; created: boolean } {
    const result = upsertEmployee(this.employees, input, this.now());
    this.employees = result.employees;
    this.save();
    return { employee: result.employee, created: result.created };
  }

  remove(handle: string): Employee {
    const result = removeEmployee(this.employees, handle);
    this.employees = result.employees;
    this.save();
    return result.removed;
  }

  exportBundle(handle: string, includeAccountBinding = false): EmployeeBundle {
    const employee = this.get(handle);
    if (!employee) throw new EmployeeError(`unknown employee: ${handle}`, 404);
    return exportBundle(employee, this.now(), includeAccountBinding);
  }

  importBundle(raw: unknown): { employee: Employee; created: boolean } {
    return this.upsert(parseBundle(raw));
  }

  /**
   * 按 handle 派单：组装简报并生成任务编号，序号随档案落盘。
   * 只产出简报文本与编号，不入队、不执行——入队由 controlServer
   * 拿简报调工单队列完成（幂等键去重在那一层）。
   */
  brief(handle: string, task: string): { employee: Employee; code: string; prompt: string } {
    const employee = findEmployee(this.employees, handle);
    if (!employee) throw new EmployeeError(`unknown employee: ${handle}`, 404);
    const seq = employee.taskSeq + 1;
    const code = taskCode(employee, seq);
    const prompt = composeBrief(employee, task, code); // 先组装，校验不过不烧序号
    employee.taskSeq = seq;
    employee.updatedAt = this.now();
    this.save();
    return { employee: { ...employee, skills: [...employee.skills] }, code, prompt };
  }
}
