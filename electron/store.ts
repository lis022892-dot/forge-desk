import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { StoreData } from './types';

const FILE = 'forge-desk-store.json';

function defaults(): StoreData {
  return {
    accounts: [],
    settings: { autoHibernateMinutes: 30, memoryBudgetMB: 10240, pinEnabled: false, lockOnStart: false, controlEnabled: true, fileRoots: [], downloadDir: '' },
    cooldowns: [],
    pinHash: null,
    activeAccountId: null,
    split: null,
    board: null,
  };
}

export class Store {
  private data: StoreData;
  private filePath: string;

  constructor() {
    this.filePath = path.join(app.getPath('userData'), FILE);
    this.data = this.load();
  }

  private load(): StoreData {
    try {
      const raw = fs.readFileSync(this.filePath, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<StoreData>;
      return { ...defaults(), ...parsed, settings: { ...defaults().settings, ...(parsed.settings ?? {}) } };
    } catch {
      return defaults();
    }
  }

  get(): StoreData {
    return this.data;
  }

  save(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf-8');
    fs.renameSync(tmp, this.filePath);
  }

  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  /** 防抖落盘：高频小改动（如分屏比例拖动）合并为一次写盘 */
  saveSoon(delayMs = 800): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.save();
    }, delayMs);
  }

  update(mutator: (d: StoreData) => void): StoreData {
    mutator(this.data);
    this.save();
    return this.data;
  }
}
