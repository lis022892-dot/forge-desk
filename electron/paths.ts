// Portable data directory resolution. MUST run before app 'ready' and before
// any session/store access, because app.setPath('userData', ...) only takes
// effect for paths resolved afterwards.
//
// Decision order (packaged builds):
//   1. PORTABLE_EXECUTABLE_DIR (electron-builder portable sets this to the
//      directory the user actually placed the .exe in — process.execPath
//      points at a temp extraction dir for portable builds, never use it
//      for data). Data goes to <that dir>/ForgeDesk-data.
//   2. Otherwise the exe's own directory, if writable (e.g. NSIS installed
//      to D:\Apps). Data goes to <exe dir>/ForgeDesk-data.
//   3. Exe dir not writable (NSIS into Program Files) -> default AppData.
// Dev / unpackaged runs keep the default userData to avoid polluting the repo.
//
// Migration: if the portable dir has no ForgeDesk data yet but the old
// default dir does, copy everything over (via a temp sibling + rename so a
// failed copy never leaves a half-migrated dir that later looks "valid").
// The old directory is left untouched for the user to delete after checking.
// Any failure falls back to the old default dir — never lose data, never
// fail to start.
import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

export interface DataDirInfo {
  mode: 'portable' | 'default' | 'dev-default' | 'fallback';
  userDataDir: string;
  exeDir: string;
  migratedFrom?: string;
  note?: string;
}

const DATA_DIR_NAME = 'ForgeDesk-data';
const STORE_FILE = 'forge-desk-store.json';
const MIGRATION_MARKER = '.forgedesk-migrated.json';

function hasForgeData(dir: string): boolean {
  try {
    if (fs.existsSync(path.join(dir, STORE_FILE))) return true;
    const partitions = path.join(dir, 'Partitions');
    if (fs.existsSync(partitions) && fs.readdirSync(partitions).length > 0) return true;
  } catch {
    /* unreadable counts as no data */
  }
  return false;
}

/** Create dir if needed and probe writability with a temp file. */
function ensureWritableDir(dir: string): boolean {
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

export function setupUserData(): DataDirInfo {
  const defaultDir = app.getPath('userData');
  const portableDir = process.env.PORTABLE_EXECUTABLE_DIR || null;
  const exeDir = portableDir ?? path.dirname(app.getPath('exe'));

  if (!app.isPackaged || process.defaultApp) {
    return { mode: 'dev-default', userDataDir: defaultDir, exeDir: process.cwd(), note: 'dev run: default userData' };
  }

  const candidate = path.join(exeDir, DATA_DIR_NAME);

  // Already migrated / already in use: just point at it.
  if (hasForgeData(candidate)) {
    if (!ensureWritableDir(candidate)) {
      return { mode: 'fallback', userDataDir: defaultDir, exeDir, note: `portable data dir not writable: ${candidate}` };
    }
    app.setPath('userData', candidate);
    return { mode: 'portable', userDataDir: candidate, exeDir };
  }

  // Fresh portable dir. Need the exe dir itself writable to create it.
  if (!ensureWritableDir(exeDir)) {
    return {
      mode: 'default',
      userDataDir: defaultDir,
      exeDir,
      note: portableDir ? 'PORTABLE_EXECUTABLE_DIR not writable' : 'exe dir not writable (e.g. Program Files), using AppData',
    };
  }

  // Migrate old AppData data if present.
  if (hasForgeData(defaultDir) && path.resolve(defaultDir) !== path.resolve(candidate)) {
    const tmp = `${candidate}.migrating-${process.pid}`;
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
      fs.cpSync(defaultDir, tmp, { recursive: true });
      fs.writeFileSync(
        path.join(tmp, MIGRATION_MARKER),
        JSON.stringify({ from: defaultDir, to: candidate, at: new Date().toISOString() }, null, 2),
      );
      // Candidate may exist as an empty shell from earlier probes.
      fs.rmSync(candidate, { recursive: true, force: true });
      fs.renameSync(tmp, candidate);
      app.setPath('userData', candidate);
      console.log(`[ForgeDesk] data migrated: ${defaultDir} -> ${candidate} (old dir kept, delete manually after verifying)`);
      return { mode: 'portable', userDataDir: candidate, exeDir, migratedFrom: defaultDir };
    } catch (err) {
      try {
        fs.rmSync(tmp, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
      console.error('[ForgeDesk] data migration failed, falling back to old dir:', err);
      return { mode: 'fallback', userDataDir: defaultDir, exeDir, note: `migration failed: ${String(err)}` };
    }
  }

  // Brand-new install in a writable location: start portable.
  if (!ensureWritableDir(candidate)) {
    return { mode: 'fallback', userDataDir: defaultDir, exeDir, note: `cannot create portable data dir: ${candidate}` };
  }
  app.setPath('userData', candidate);
  return { mode: 'portable', userDataDir: candidate, exeDir };
}
