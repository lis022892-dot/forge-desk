// Data directory resolution. MUST run before app 'ready' and before any
// session/store access, because app.setPath('userData', ...) only takes
// effect for paths resolved afterwards.
//
// Decision order (packaged builds):
//   1. Location pointer (.forgedesk-location.json): exe dir first, then the
//      default AppData dir. Written only from the local settings UI.
//      - pendingMigrationFrom set -> copy data over now (before any session
//        access), target with existing ForgeDesk data = switch, no merge.
//        Failure falls back to the old dir and keeps the pending pointer so
//        the settings UI can show the error / retry / cancel.
//      - plain dataDir -> use it if writable.
//   2. PORTABLE_EXECUTABLE_DIR (electron-builder portable sets this to the
//      directory the user actually placed the .exe in — process.execPath
//      points at a temp extraction dir for portable builds, never use it
//      for data). Data goes to <that dir>/ForgeDesk-data.
//   3. Otherwise the exe's own directory, if writable (e.g. NSIS installed
//      to D:\Apps). Data goes to <exe dir>/ForgeDesk-data.
//   4. Exe dir not writable (NSIS into Program Files) -> default AppData.
// Dev / unpackaged runs keep the default userData to avoid polluting the repo.
//
// Migration copies via a temp sibling + rename, skips pure caches, and the
// old directory is left untouched for the user to delete after checking.
// Any failure falls back to the old dir — never lose data, never fail to start.
import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import {
  POINTER_FILE,
  ensureWritableDir,
  findPointer,
  hasForgeData,
  migrateDataDir,
  writePointerFile,
} from './storageLogic';

export interface DataDirInfo {
  mode: 'portable' | 'default' | 'dev-default' | 'fallback' | 'custom';
  userDataDir: string;
  exeDir: string;
  /** 默认数据位置（exe 旁 ForgeDesk-data），恢复默认的目标。 */
  defaultDataDir: string;
  /** 指针文件实际位置（若已存在或将写入的位置）。 */
  pointerFile: string;
  /** 指针文件候选位置（exe 旁优先、AppData 次之），写指针时依次尝试。 */
  pointerCandidates: string[];
  migratedFrom?: string;
  /** 待迁移（重启后执行）或迁移失败待处理。 */
  pendingMigration?: { from: string; to: string };
  migrationError?: string;
  note?: string;
}

const DATA_DIR_NAME = 'ForgeDesk-data';

export function setupUserData(): DataDirInfo {
  const defaultDir = app.getPath('userData');
  const portableDir = process.env.PORTABLE_EXECUTABLE_DIR || null;
  const exeDir = portableDir ?? path.dirname(app.getPath('exe'));
  const candidate = path.join(exeDir, DATA_DIR_NAME);
  const pointerCandidates = [path.join(exeDir, POINTER_FILE), path.join(defaultDir, POINTER_FILE)];
  const base = { exeDir, defaultDataDir: candidate, pointerCandidates };

  if (!app.isPackaged || process.defaultApp) {
    return {
      ...base,
      mode: 'dev-default',
      userDataDir: defaultDir,
      exeDir: process.cwd(),
      pointerFile: pointerCandidates[1],
      note: 'dev run: default userData',
    };
  }

  // 1) 自定义存储位置指针
  const found = findPointer(pointerCandidates);
  if (found) {
    const { pointer, file } = found;
    const target = path.resolve(pointer.dataDir);
    if (pointer.pendingMigrationFrom && path.resolve(pointer.pendingMigrationFrom) !== target) {
      const from = path.resolve(pointer.pendingMigrationFrom);
      const result = migrateDataDir(from, target);
      if (result.ok && ensureWritableDir(target)) {
        // 清掉 pending，保留自定义位置
        try {
          writePointerFile(file, { dataDir: target });
        } catch {
          /* 指针清 pending 失败不阻断启动，下次启动会识别为已有数据直接切换 */
        }
        app.setPath('userData', target);
        console.log(`[ForgeDesk] data dir (${result.action}): ${from} -> ${target} (old dir kept)`);
        return {
          ...base,
          mode: 'custom',
          userDataDir: target,
          pointerFile: file,
          migratedFrom: result.action === 'copied' ? from : undefined,
          note: result.action === 'switched-existing' ? 'switched to existing data at custom location' : undefined,
        };
      }
      // 迁移失败：回退旧目录，保留 pending 指针供设置界面显示/重试/取消
      const error = result.ok ? '目标文件夹不可写' : result.error;
      console.error('[ForgeDesk] custom data migration failed, falling back:', error);
      const fromUsable = ensureWritableDir(from);
      if (fromUsable) app.setPath('userData', from);
      return {
        ...base,
        mode: 'fallback',
        userDataDir: fromUsable ? from : defaultDir,
        pointerFile: file,
        pendingMigration: { from, to: target },
        migrationError: error,
        note: `custom migration failed: ${error}`,
      };
    }
    if (ensureWritableDir(target)) {
      app.setPath('userData', target);
      return { ...base, mode: 'custom', userDataDir: target, pointerFile: file };
    }
    console.error('[ForgeDesk] custom data dir not writable, falling back:', target);
    return {
      ...base,
      mode: 'fallback',
      userDataDir: defaultDir,
      pointerFile: file,
      migrationError: `自定义存储位置不可写：${target}`,
      note: `custom data dir not writable: ${target}`,
    };
  }

  const pointerFile = pointerCandidates[0];

  // 2) 已在便携目录使用：直接指向它
  if (hasForgeData(candidate)) {
    if (!ensureWritableDir(candidate)) {
      return { ...base, mode: 'fallback', userDataDir: defaultDir, pointerFile, note: `portable data dir not writable: ${candidate}` };
    }
    app.setPath('userData', candidate);
    return { ...base, mode: 'portable', userDataDir: candidate, pointerFile };
  }

  // 新便携目录需要 exe 目录本身可写
  if (!ensureWritableDir(exeDir)) {
    return {
      ...base,
      mode: 'default',
      userDataDir: defaultDir,
      pointerFile: pointerCandidates[1],
      note: portableDir ? 'PORTABLE_EXECUTABLE_DIR not writable' : 'exe dir not writable (e.g. Program Files), using AppData',
    };
  }

  // 旧 AppData 数据迁移过来
  if (hasForgeData(defaultDir) && path.resolve(defaultDir) !== path.resolve(candidate)) {
    const result = migrateDataDir(defaultDir, candidate);
    if (result.ok) {
      app.setPath('userData', candidate);
      console.log(`[ForgeDesk] data migrated: ${defaultDir} -> ${candidate} (old dir kept, delete manually after verifying)`);
      return { ...base, mode: 'portable', userDataDir: candidate, pointerFile, migratedFrom: defaultDir };
    }
    console.error('[ForgeDesk] data migration failed, falling back to old dir:', result.error);
    return { ...base, mode: 'fallback', userDataDir: defaultDir, pointerFile, migrationError: result.error, note: `migration failed: ${result.error}` };
  }

  // 全新安装且位置可写：便携起步
  if (!ensureWritableDir(candidate)) {
    return { ...base, mode: 'fallback', userDataDir: defaultDir, pointerFile, note: `cannot create portable data dir: ${candidate}` };
  }
  app.setPath('userData', candidate);
  return { ...base, mode: 'portable', userDataDir: candidate, pointerFile };
}

/**
 * 写存储位置指针（仅本地 UI 调用）。依次尝试候选位置：
 * exe 目录可写就写 exe 旁，否则写默认 AppData 目录。
 * 返回实际写入的指针文件路径；全失败抛错。
 */
export function writeLocationPointer(info: DataDirInfo, pointer: { dataDir: string; pendingMigrationFrom?: string }): string {
  let lastErr: unknown = null;
  for (const file of info.pointerCandidates) {
    try {
      writePointerFile(file, pointer);
      // 清掉其他候选位置的旧指针，避免下次启动读到过期值
      for (const other of info.pointerCandidates) {
        if (other !== file) {
          try {
            fs.unlinkSync(other);
          } catch {
            /* 不存在即可 */
          }
        }
      }
      return file;
    } catch (err) {
      lastErr = err;
    }
  }
  throw new Error(`无法写入存储位置指针：${String(lastErr)}`);
}

/** 删除所有候选位置的指针（恢复默认且无需迁移时）。 */
export function clearLocationPointer(info: DataDirInfo): void {
  for (const file of info.pointerCandidates) {
    try {
      fs.unlinkSync(file);
    } catch {
      /* 不存在即可 */
    }
  }
}
