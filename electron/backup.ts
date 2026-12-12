import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';
import type { StoreData } from './types';

export const BACKUP_MANIFEST = 'forge-desk-backup.json';
export const BACKUP_VERSION = 1;

export interface BackupManifest {
  app: 'forge-desk';
  version: number;
  createdAt: string;
  accounts: { id: string; name: string }[];
}

export function partitionDir(accountId: string): string {
  // Electron persist 分区数据位于 userData/Partitions/<分区名去 persist: 前缀>
  return path.join(app.getPath('userData'), 'Partitions', `forge-acct-${accountId}`);
}

function addDir(zip: AdmZip, dir: string, arcPrefix: string): void {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const arc = `${arcPrefix}/${entry.name}`;
    if (entry.isDirectory()) addDir(zip, full, arc);
    else if (entry.isFile()) {
      try {
        zip.addFile(arc, fs.readFileSync(full));
      } catch {
        // 占用中的文件跳过（Chromium 锁文件等），不中断备份
      }
    }
  }
}

export function exportBackup(destPath: string, data: StoreData): BackupManifest {
  const zip = new AdmZip();
  const manifest: BackupManifest = {
    app: 'forge-desk',
    version: BACKUP_VERSION,
    createdAt: new Date().toISOString(),
    accounts: data.accounts.map((a) => ({ id: a.id, name: a.name })),
  };
  // 备份不含 PIN 哈希，避免哈希随备份外流
  const storeCopy: StoreData = { ...data, pinHash: null };
  zip.addFile('store.json', Buffer.from(JSON.stringify(storeCopy, null, 2), 'utf-8'));
  zip.addFile(BACKUP_MANIFEST, Buffer.from(JSON.stringify(manifest, null, 2), 'utf-8'));
  for (const account of data.accounts) {
    addDir(zip, partitionDir(account.id), `partitions/${account.id}`);
  }
  zip.writeZip(destPath);
  return manifest;
}

export function readBackupManifest(zipPath: string): BackupManifest {
  const zip = new AdmZip(zipPath);
  const entry = zip.getEntry(BACKUP_MANIFEST);
  if (!entry) throw new Error('不是 ForgeDesk 备份包：缺少 manifest');
  const manifest = JSON.parse(entry.getData().toString('utf-8')) as BackupManifest;
  if (manifest.app !== 'forge-desk') throw new Error('备份包标识不匹配');
  if (manifest.version !== BACKUP_VERSION) throw new Error(`备份版本不支持：${manifest.version}`);
  if (!zip.getEntry('store.json')) throw new Error('备份包缺少 store.json');
  return manifest;
}

export function importBackup(zipPath: string): StoreData {
  readBackupManifest(zipPath); // 先校验
  const zip = new AdmZip(zipPath);
  const storeEntry = zip.getEntry('store.json');
  if (!storeEntry) throw new Error('备份包缺少 store.json');
  const data = JSON.parse(storeEntry.getData().toString('utf-8')) as StoreData;
  const userData = app.getPath('userData');
  for (const entry of zip.getEntries()) {
    if (!entry.entryName.startsWith('partitions/') || entry.isDirectory) continue;
    const rel = entry.entryName.slice('partitions/'.length);
    const target = path.join(userData, 'Partitions', `forge-acct-${rel.split('/')[0]}`, ...rel.split('/').slice(1));
    // 防路径穿越
    if (!target.startsWith(path.join(userData, 'Partitions'))) continue;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, entry.getData());
  }
  return data;
}
