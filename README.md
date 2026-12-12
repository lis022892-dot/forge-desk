# ForgeDesk — 多 Muse 账号桌面工作台

把多个 Muse 账号装进一个桌面应用：每个账号独立登录、互不串号，快捷键秒切，分屏双开，休眠省内存。数据全部保存在本机，零遥测，无自动更新。

## 功能

- **账号隔离秒切**：每账号独立 Electron session 分区（Cookie/LocalStorage/缓存全隔离），切换只切视图显隐、不刷新页面。`Ctrl+1~9` 直达、`Ctrl+Tab` 轮换。
- **分屏双开**：两账号左右并排，中间分割线可拖（25%–75%）。
- **休眠与内存**：手动休眠/唤醒后台账号（销毁视图、保留登录 session），可设自动休眠分钟数，置顶账号防休眠。侧边栏显示每账号内存占用（近似值，基于渲染进程工作集）。
- **掉登录提醒**：检测到页面跳到 login/signin/auth 路径时弹系统通知，侧边栏账号亮红点。
- **额度冷却**：手动给账号设定冷却分钟数，侧边栏倒计时，到期系统通知。
- **迷你小窗**：`Ctrl+M` 缩成 420×680 置顶小窗，再按还原。
- **页内查找/缩放**：`Ctrl+F` 查找、`Ctrl+R` 刷新、`Ctrl+=/-` 缩放、`Ctrl+0` 还原。
- **PIN 隐私锁**：scrypt 哈希存储，可设启动锁定/手动锁定，可关闭。
- **环境备份**：一键导出 zip（账号配置 + 各分区登录数据），换电脑导入即恢复；导入前校验 manifest。PIN 哈希不随备份导出。
- **技能包导入**：选择 `muse-skill-bundle` zip，解析技能清单，生成导入提示词一键填入当前账号聊天框（填入失败自动复制到剪贴板）。全程不处理任何凭证，连接器需在新账号本人重新授权。
- **形象同步**：尽力从页面抓 Muse 名字/头像显示在侧边栏，抓不到用默认头像，不报错。

## 安装（Windows）

从 GitHub Releases 下载：

- **便携版** `ForgeDesk-<版本>-portable.exe`：双击即用，不写注册表。
- **安装版** `ForgeDesk-<版本>-x64.exe`（NSIS）：可自选安装目录、建桌面快捷方式。

无自动更新：出新版时手动下载新文件替换即可（设置里有「检查新版」外链按钮）。

## 开发

```bash
npm install
npm run dev        # Vite + Electron 联调
npm run typecheck  # TS 类型检查（渲染进程 + 主进程）
npm run build      # vite build + 主进程 tsc
npm run dist       # electron-builder 打 Windows 便携版 + NSIS
```

技术栈：Electron 36 + React 19 + Vite 6 + TypeScript。发版：打 `v*` tag 触发 GitHub Actions 在 Windows 云端打包并发布 Release。

## 安全说明

- **数据全本地**：账号配置存 `userData/forge-desk-store.json`；每个账号的 cookie 只存在本机对应分区目录（`userData/Partitions/forge-acct-<id>`），不上传、不外传。
- **零遥测、零分析**：代码里没有任何第三方统计/上报请求；网络请求只有你打开的 muse.ai 页面本身。
- **导航白名单**：应用内只允许 muse.ai 及其子域与常见登录域（Google/Apple/Facebook/GitHub）；白名单外链接一律走系统浏览器打开。
- **视图隔离**：所有页面 `contextIsolation=true`、`nodeIntegration=false`、沙箱开启；权限请求（摄像头/麦克风/通知等）默认拒绝。
- **备份即凭证**：导出的备份 zip 含有登录 cookie，等同账号凭证，请妥善保管、不要外发。
- **PIN 锁**：PIN 以 scrypt 哈希存储，不存明文；它防的是顺手翻看，不防本机文件级攻击。

## 与 MuseDesk 的关系

本项目受开源项目 MuseDesk（github.com/Uki1206/muse-desk）的机制启发：我们学习了它的 session 分区隔离、掉登录检测、休眠/内存管理等公开做法，并做了安全审计。ForgeDesk 的代码全部自写、UI 自创，未复制其代码、视觉与文案；差异：无自动更新、无国内镜像预设、技能同步走本地技能包导入。MuseDesk 仓库未附 LICENSE 文件（package.json 标注 MIT），本项目按自研实现处理。

## 待真机验证清单（Windows 实机）

以下项目已在无头环境完成构建与逻辑验证，GUI 交互需在 Windows 真机确认：

- [ ] 真实 muse.ai 登录流程（Google/Apple OAuth 弹窗继承分区）
- [ ] Ctrl+1~9 / Ctrl+Tab 在页面聚焦时的快捷键响应
- [ ] 分屏分割线拖动的手感与比例持久化
- [ ] 迷你小窗置顶与还原
- [ ] 系统通知（掉登录/冷却到期）在 Windows 通知中心的表现
- [ ] 技能包提示词自动填入 muse.ai 输入框的成功率（失败走剪贴板兜底）
- [ ] 形象同步抓取（名字/头像）在 muse.ai 当前页面结构下是否命中
- [ ] 便携版/NSIS 安装包在干净 Windows 上的启动
- [ ] 备份导出→另一台机器导入→登录态恢复全流程

## 已知限制

- 内存占用为近似值（渲染进程工作集），多视图共享 GPU/网络进程的部分无法精确拆分。
- 形象同步与提示词填入依赖 muse.ai 页面 DOM，官网改版后可能失效（已做失败兜底）。
- 掉登录检测基于 URL 路径匹配，官网改登录路由后需更新正则。
- 额度冷却为手动设定（应用不读取账号真实额度）。
