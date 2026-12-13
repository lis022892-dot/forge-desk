# AI 员工档案（学 Muse4AI）

ForgeDesk 学习 Muse4AI 的落地说明。员工是**持久档案**，不是账号：
身份、风格、记忆、技能存在档案里，与某个账号一对一绑定，
换号/换机时档案跟人走、登录态不跟。派单按 handle 派，
简报自动组装入工单队列，任务有编号可对账。

## 学了 Muse4AI 什么（来源与许可）

- 来源：[andrew-babo/muse4ai](https://github.com/andrew-babo/muse4ai)，
  MIT License，2026-12-13 实查 2,603 星 / 135 fork（帖子称 2.6K 属实）。
  它把每个 Muse 账号变成有名有姓的 AI 员工（identity/soul/memory/
  skills 文件），Claude/ChatGPT/Cursor 经 MCP（33 工具）/REST/CLI
  按名字派单，任务编号如 `V-0012`，结果与文件存本地。
- 只学方法，自研实现，不搬代码、不引入依赖：
  1. **员工 ≠ 账号**：档案独立存在，一对一绑定，可解绑迁移。
  2. **按 handle 派单**：派单方只认 `@scriptwriter`，不认账号 id。
  3. **简报自包含**：身份+风格+记忆+技能+本次任务组装成一份 prompt，
     执行席不依赖聊天上下文。
  4. **任务编号 + requestId 幂等**：每单有编号（`C-0001`），
     重试同 requestId 不重复派单、不烧编号。
  5. **档案备份轮转**：每次覆盖前备份，留最近 30 份。
  6. **可移植档案包**：导出默认不带账号绑定，导入校验形状。

## 明确不学什么

- **不自动驱动 Muse 网页会话执行**。Muse4AI 的核心是把登录态
  Muse 会话包装成可调用接口批量跑（作者自测一员工 20 并发）；
  ForgeDesk 的硬线不变：入队不自动执行，执行由总控/用户决定，
  登录/扫码/付款永远是用户本人的事。并发数在我们这里只是档案
  声明（1..20），执行席据此限流，不做真人节奏之外的批量轰炸。
- **不做每-agent 独立 key 与权限分级**（它的 read/generate/staff）。
  现行单 token + PIN 门不变；真要给外部 agent 开口时再单独过审批。
- **不做 MCP server**。控制 API 已有同等派单面；MCP 包装是二期选项，
  不是缺口。

## API 清单

全部沿用既有安全门：只绑 `127.0.0.1`、每请求带 `X-Forge-Token`、
PIN 锁定时除 `GET /api/status` 外一律 `423`。

- `GET /api/employees` → `{ ok, employees }`
- `POST /api/employees`：按 handle 新建/更新（upsert）。
  字段：`handle`（必填，形如 `@scriptwriter`）、`displayName`、`role`、
  `accountId`（省略=保持绑定，`null`=解绑，字符串=绑定）、
  `identity`、`soul`、`memory`（各 ≤8000 字）、
  `skills`（字符串数组，≤32 条，每条 ≤4000 字）、
  `concurrency`（1..20，默认 1）。
  更新时未提供的字段保留原值。账号已被别的员工绑定 → `409`。
- `GET /api/employees/:handle`：读单个档案。
- `POST /api/employees/:handle/brief`：按 handle 派单。
  必填 `task` + `requestId`（幂等键）；可选 `requiresApproval`。
  返回 `{ employee, code, job, duplicate }`；job 的 prompt 是组装好的
  简报，backendId 是员工绑定的账号，title 带任务编号。
  同 requestId 重试返回原单 `200 {duplicate:true}`。
- `POST /api/employees/:handle/export`：导出档案包
  （`includeAccountBinding:true` 才带账号绑定，默认不带）。
- `POST /api/employees/import`：`{ bundle }` 导入档案包（upsert）。
- `POST /api/employees/:handle/delete`：删除档案（账号与工单不受影响）。

落盘：`<userData>/forge-desk-employees.json`（tmp + rename 原子写），
备份在 `<userData>/employees-backups/`，留最近 30 份。

## 安全硬线

1. **档案明文落盘**：identity/soul/memory/skills 不要写密码、密钥、token。
2. 派单不执行：brief 只是入队，`requiresApproval` 的单仍走审批门。
3. 事件日志只记 backendId/jobId/长度，不记档案与简报正文。
4. 不新增执行能力：无 shell、无任意 JS、不自动登录/扫码/付款。

## 起步员工建议（总控按需创建，不自动种子）

与现有九人团队/三模型调度对齐的最小集，创建前由用户拍板：

| handle | 角色 | 绑定 |
| --- | --- | --- |
| `@researcher` | 核查/深研（Grok 情报、Gemini 长文档的回收口） | 对应账号 |
| `@copywriter` | X 文案（引用重写/新闻拆解两套写法进 skills） | Muse 账号 |
| `@scriptwriter` | 短视频分镜（PromptForge 规格进 skills） | Muse 账号 |
| `@designer` | 封面/配图（B 分屏标准进 skills） | Muse 账号 |

## 二期（待用户拍板）

1. **UI 面板**：员工列表、档案编辑、派单框、任务编号流水。
2. **MCP 包装**：把 employees/brief/jobs 暴露成 MCP 工具，
   让 Claude Code/Cursor 直接按 handle 派单（仍停审批门）。
3. **每-agent key + 权限分级**：外部 agent 接入前单独设计与审批。
4. **dispatcher**：与 agent-backends 二期合并考虑，不单独自动化。
