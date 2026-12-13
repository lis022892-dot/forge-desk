// 存储位置纯逻辑（无 Electron 依赖，可单测）：
// - 数据目录指针文件解析/写入（启动前决定 userData 用）
// - 目标目录校验（防套娃/不可写）
// - 数据迁移复制（跳纯缓存、目标已有数据不覆盖、失败不留半成品）
// - 目录占用计算、下载唯一文件名
import fs from 'node:fs';
import path from 'node:path';

export const POINTER_FILE = '.forgedesk-location.json';
export const STORE_FILE = 'forge-desk-store.json';
export const MIGRATION_MARKER = '.forgedesk-migrated.json';

/** 纯缓存目录：迁移时跳过，丢了会自动重建，不影响登录态。 */
export const CACHE_DIRS = new Set([
  'Cache',
  'Code Cache',
  'GPUCache',
  'DawnGraphiteCache',
  'DawnWebGPUCache',
  'ShaderCache',
  'GrShaderCache',
  'blob_storage',
  // Local Storage / Session Storage / IndexedDB 可能含站点登录态，保留复制
]);

export interface LocationPointer {
  dataDir: string;
  pendingMigrationFrom?: string;
}

export function parsePointer(raw: string): LocationPointer | null {
  try {
    const parsed = JSON.parse(raw) as Partial<LocationPointer>;
    if (!parsed || typeof parsed.dataDir !== 'string' || !parsed.dataDir.trim()) return null;
    const pointer: LocationPointer = { dataDir: parsed.dataDir };
    if (typeof parsed.pendingMigrationFrom === 'string' && parsed.pendingMigrationFrom.trim()) {
      pointer.pendingMigrationFrom = parsed.pendingMigrationFrom;
    }
    return pointer;
  } catch {
    return null;
  }
}

export function readPointerFile(file: string): LocationPointer | null {
  try {
    return parsePointer(fs.readFileSync(file, 'utf-8'));
  } catch {
    return null;
  }
}

/** 按顺序找第一个可解析的指针（exe 旁优先，AppData 次之）。 */
export function findPointer(candidates: string[]): { pointer: LocationPointer; file: string } | null {
  for (const file of candidates) {
    const pointer = readPointerFile(file);
    if (pointer) return { pointer, file };
  }
  return null;
}

export function writePointerFile(file: string, pointer: LocationPointer): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(pointer, null, 2), 'utf-8');
  fs.renameSync(tmp, file);
}

/** 目录里是否有 ForgeDesk 数据（store 文件或账号分区）。 */
export function hasForgeData(dir: string): boolean {
  try {
    if (fs.existsSync(path.join(dir, STORE_FILE))) return true;
    const partitions = path.join(dir, 'Partitions');
    if (fs.existsSync(partitions) && fs.readdirSync(partitions).length > 0) return true;
  } catch {
    /* unreadable counts as no data */
  }
  return false;
}

/** 创建目录并用临时文件探可写性。 */
export function ensureWritableDir(dir: string): boolean {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.forgedesk-write-probe-${process.pid}`);
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

function isInside(child: string, parent: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export type TargetValidation =
  | { ok: true; hasExistingData: boolean }
  | { ok: false; error: string };

/**
 * 校验迁移目标：不能等于当前目录、不能在当前目录内（套娃）、
 * 不能是当前目录的父目录（复制时会把自己套进去）、必须可写。
 * 目标已有 ForgeDesk 数据不算错误——切换过去用那份数据，不覆盖合并，
 * 由 UI 二次确认。
 */
export function validateDataDirTarget(currentDir: string, targetDir: string): TargetValidation {
  const current = path.resolve(currentDir);
  const target = path.resolve(targetDir);
  if (target === current) return { ok: false, error: '目标就是当前数据目录，无需迁移' };
  if (isInside(target, current)) return { ok: false, error: '目标在当前数据目录里面，会套娃，请选外面的文件夹' };
  if (isInside(current, target)) return { ok: false, error: '目标是当前数据目录的父目录，会套娃，请选一个独立文件夹' };
  // 目标已存在且是文件
  try {
    if (fs.existsSync(target) && !fs.statSync(target).isDirectory()) {
      return { ok: false, error: '目标不是文件夹' };
    }
  } catch {
    return { ok: false, error: '目标无法访问' };
  }
  if (!ensureWritableDir(target)) return { ok: false, error: '目标文件夹不可写' };
  return { ok: true, hasExistingData: hasForgeData(target) };
}

export type MigrationResult =
  | { ok: true; action: 'copied' | 'switched-existing'; from: string; to: string }
  | { ok: false; error: string; from: string; to: string };

/**
 * 把数据从 from 迁到 to。安全规则：
 * - to 已有 ForgeDesk 数据：不复制、不覆盖，直接切换（switched-existing）。
 * - to 非空但没有 ForgeDesk 数据：拒绝（不删用户已有文件）。
 * - 复制走临时兄弟目录 + rename，失败清掉临时目录，from 原封不动。
 * - 跳过纯缓存目录；校验 store 文件（源有则目标必须有）。
 */
export function migrateDataDir(from: string, to: string): MigrationResult {
  const src = path.resolve(from);
  const dst = path.resolve(to);
  if (src === dst) return { ok: true, action: 'switched-existing', from: src, to: dst };
  if (hasForgeData(dst)) return { ok: true, action: 'switched-existing', from: src, to: dst };
  try {
    if (fs.existsSync(dst) && fs.readdirSync(dst).length > 0) {
      return { ok: false, error: '目标文件夹非空且不是 ForgeDesk 数据目录，为防误删已中止，请选空文件夹', from: src, to: dst };
    }
  } catch (err) {
    return { ok: false, error: `目标文件夹无法读取：${String(err)}`, from: src, to: dst };
  }
  if (!ensureWritableDir(path.dirname(dst))) {
    return { ok: false, error: '目标文件夹的父目录不可写', from: src, to: dst };
  }
  const tmp = `${dst}.migrating-${process.pid}`;
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.mkdirSync(tmp, { recursive: true });
    copyTreeSkippingCaches(src, tmp);
    // 校验关键文件
    if (fs.existsSync(path.join(src, STORE_FILE)) && !fs.existsSync(path.join(tmp, STORE_FILE))) {
      throw new Error('校验失败：迁移副本缺少 forge-desk-store.json');
    }
    fs.writeFileSync(
      path.join(tmp, MIGRATION_MARKER),
      JSON.stringify({ from: src, to: dst, at: new Date().toISOString() }, null, 2),
    );
    // dst 此时只可能是空目录或不存在
    fs.rmSync(dst, { recursive: true, force: true });
    fs.renameSync(tmp, dst);
    return { ok: true, action: 'copied', from: src, to: dst };
  } catch (err) {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
    return { ok: false, error: `迁移失败，已回退旧目录：${String(err)}`, from: src, to: dst };
  }
}

function copyTreeSkippingCaches(src: string, dst: string): void {
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.isDirectory() && CACHE_DIRS.has(entry.name)) continue;
    // 跳过写探针/临时文件残留
    if (entry.name.startsWith('.forgedesk-write-probe-')) continue;
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      fs.mkdirSync(d, { recursive: true });
      copyTreeSkippingCaches(s, d);
    } else if (entry.isSymbolicLink()) {
      // 符号链接不跟随复制内容，按链接本身复制（失败则跳过，不阻断迁移）
      try {
        fs.symlinkSync(fs.readlinkSync(s), d);
      } catch {
        /* ignore */
      }
    } else if (entry.isFile()) {
      fs.copyFileSync(s, d);
    }
  }
}

/** 递归计算目录占用字节（按需调用，不轮询）。读不到的条目跳过。 */
export function dirSizeBytes(dir: string): number {
  let total = 0;
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop() as string;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const p = path.join(cur, entry.name);
      if (entry.isDirectory()) stack.push(p);
      else if (entry.isFile()) {
        try {
          total += fs.statSync(p).size;
        } catch {
          /* ignore */
        }
      }
    }
  }
  return total;
}

/** 下载文件名清洗：只留 basename，去掉路径分隔与 Windows 非法字符。 */
export function sanitizeDownloadName(name: string): string {
  const base = path.basename(name.replace(/[\\/]+/g, '/')) || 'download';
  const cleaned = base.replace(/[<>:"|?*\u0000-\u001f]/g, '_').trim();
  return cleaned || 'download';
}

/** 同名自动加 (1)(2)…，绝不覆盖已有文件。exists 可注入便于测试。 */
export function uniqueDownloadPath(
  dir: string,
  filename: string,
  exists: (p: string) => boolean = (p) => fs.existsSync(p),
): string {
  const safe = sanitizeDownloadName(filename);
  const ext = path.extname(safe);
  const stem = ext ? safe.slice(0, -ext.length) : safe;
  let candidate = path.join(dir, safe);
  for (let i = 1; exists(candidate); i += 1) {
    candidate = path.join(dir, `${stem} (${i})${ext}`);
  }
  return candidate;
}
