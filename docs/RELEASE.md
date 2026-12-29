# ForgeDesk 发版清单（含自动更新配套）

自动更新（v1.5.0 起）读 GitHub 仓库 `lis022892-dot/forge-desk` 的
**Latest Release**：按安装形态挑资产（便携版 `ForgeDesk-<版本>-portable.exe` /
安装版 `ForgeDesk-<版本>-x64.exe`），用 GitHub 资产自带的 sha256 digest 校验。
所以发版只要保证 Release 资产命名不变、且是 Latest，更新器就能工作，
不需要 latest.yml（那是 electron-updater 的格式，本项目便携版它不支持，没用它）。

## 发一版的步骤

1. `package.json` 版本号升一版，README 功能说明同步。
2. 本地验证：`npm run typecheck`、`npm test`（含 `scripts/test-update.mjs`）。
3. 推送代码到 `main`（批准卡攒批递单）。
4. 打 tag `v<版本>` 并推送，触发 GitHub Actions（`.github/workflows/release.yml`，
   Windows 云端）打包便携版 + NSIS 并发布 Release。
   - 注意：连接器没有 workflows 权限，workflow 文件改不了只能走浏览器/用户手动；
     现有 release.yml 是用户亲手提交的，能正常触发就别动它。
   - Actions 产出的资产名必须保持 `ForgeDesk-<版本>-portable.exe` 与
     `ForgeDesk-<版本>-x64.exe`（package.json 的 artifactName 已定死，别改）。
5. 回读 Release：确认是 Latest、两个 exe 资产都在、大小正常。
6. 真机验证自动更新（装着上一版的机器）：启动等约 8 秒出更新横幅 →
   下载更新（看进度）→ 重启完成更新 → 版本号变新、账号登录态还在。
   验不过就把 Release 改回上一版 Latest，用户端不会被推坏包。

## 更新器行为备忘

- 启动 8 秒后静默检查；失败不打扰，设置里可手动「检查更新」。
- 下载到 `<数据目录>/updates/`，sha256 与 GitHub digest 对不上直接丢弃。
- 便携版：退出后 PowerShell 助手把旧 exe 改名 `.bak`、新 exe 换到原文件名
  再启动；新版起不来自动回滚 `.bak`。`ForgeDesk-data` 永不触碰。
- 安装版：下载 NSIS 安装包校验后静默安装（`/S`）并退出本程序。
- 开发模式只检查不应用。
