// Auto-update pure logic (no Electron imports, unit-testable in plain Node).
//
// Why self-built instead of electron-updater: electron-updater does not
// support the electron-builder "portable" target, and the portable exe is
// the primary distribution here. One updater handles both shapes:
//   portable -> download new portable exe, verify, swap file after exit
//   nsis     -> download installer, verify, launch it and quit
// Update source is the public GitHub repo releases API; integrity comes
// from the sha256 digest GitHub reports for each release asset.

export const UPDATE_REPO = 'lis022892-dot/forge-desk';
export const UPDATE_API_URL = `https://api.github.com/repos/${UPDATE_REPO}/releases/latest`;

export type InstallMode = 'portable' | 'nsis' | 'dev';

export interface ReleaseAsset {
  name: string;
  size: number;
  browser_download_url: string;
  digest?: string | null;
}

export interface ReleaseInfo {
  tag_name: string;
  name?: string;
  html_url?: string;
  body?: string;
  assets: ReleaseAsset[];
}

export interface UpdatePlan {
  available: boolean;
  currentVersion: string;
  latestVersion: string;
  asset: ReleaseAsset | null;
  /** sha256 hex from the asset digest, null when GitHub did not report one. */
  sha256: string | null;
  notes: string;
  releaseUrl: string;
}

/** "v1.4.1" / "1.4.1-beta.2" -> [1,4,1]; unparseable -> null. */
export function parseVersion(v: string): number[] | null {
  const m = String(v ?? '').trim().replace(/^v/i, '').match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** -1 / 0 / 1. Unparseable versions compare as 0.0.0 (never "newer"). */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a) ?? [0, 0, 0];
  const pb = parseVersion(b) ?? [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
  }
  return 0;
}

/** GitHub asset digest "sha256:<hex>" -> hex, anything else -> null. */
export function parseDigest(digest: string | null | undefined): string | null {
  const m = String(digest ?? '').trim().match(/^sha256:([0-9a-fA-F]{64})$/);
  return m ? m[1].toLowerCase() : null;
}

/**
 * Pick the asset matching how this copy was installed.
 * portable: ForgeDesk-<ver>-portable.exe
 * nsis:     ForgeDesk-<ver>-x64.exe (anything .exe that is not portable)
 */
export function pickAsset(assets: ReleaseAsset[], mode: InstallMode): ReleaseAsset | null {
  const exes = (assets ?? []).filter((a) => /\.exe$/i.test(a.name));
  if (mode === 'portable') {
    return exes.find((a) => /-portable\.exe$/i.test(a.name)) ?? null;
  }
  return exes.find((a) => !/-portable\.exe$/i.test(a.name)) ?? null;
}

export function planUpdate(currentVersion: string, release: ReleaseInfo, mode: InstallMode): UpdatePlan {
  const latestVersion = String(release.tag_name ?? '').replace(/^v/i, '');
  const asset = pickAsset(release.assets ?? [], mode);
  const newer = compareVersions(latestVersion, currentVersion) > 0;
  return {
    available: newer && asset !== null,
    currentVersion,
    latestVersion,
    asset,
    sha256: asset ? parseDigest(asset.digest) : null,
    notes: String(release.body ?? '').slice(0, 2000),
    releaseUrl: String(release.html_url ?? `https://github.com/${UPDATE_REPO}/releases`),
  };
}

/** Human-readable failure text; never leak raw stack/HTML to the user. */
export function friendlyUpdateError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|fetch failed|network/i.test(msg)) {
    return '连不上更新服务器，检查网络后重试。旧版不受影响。';
  }
  if (/HTTP 403|rate limit/i.test(msg)) return 'GitHub 暂时限流，过一会儿再检查。旧版不受影响。';
  if (/HTTP 404/.test(msg)) return '更新源里没找到新版文件。旧版不受影响。';
  if (/sha256|digest|校验/i.test(msg)) return '下载的文件校验没通过，已丢弃，旧版原样保留。';
  if (/ENOSPC|no space/i.test(msg)) return '磁盘空间不够，清理后再更新。旧版不受影响。';
  return `更新失败：${msg.slice(0, 160)}。旧版不受影响。`;
}
