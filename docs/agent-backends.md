# Agent 后端台账（一期）

ForgeDesk 学习 OpenHands 一期落地说明。一期是**纯台账**：把已有的多账号
隔离与本地控制 API，补上后端注册表、工单队列、事件日志三本账。
**入队不自动执行任何东西**，执行仍走既有控制 API，由总控/用户决定。

## 学了 OpenHands 什么（来源与许可）

- 来源：[OpenHands/OpenHands](https://github.com/OpenHands/OpenHands)，
  MIT License。它现行定位是 Agent Canvas——自托管的编程代理总控台，
  可统一管理多个 agent 后端（本地/远程/云端）、切换后端、跑自动化。
- 只学方法，不搬代码、不引入依赖、不用 Docker：
  1. **后端注册表**：每个执行后端用统一描述符（类型/能力/沙箱/健康）
     暴露给总控，而不是让总控自己拼账号状态。
  2. **任务台账**：任务有明确状态机、幂等键、领取租约，可审计可重试。
  3. **事件流**：append-only 事件日志 + 单调序号，支持增量读取对账。
  4. **沙箱边界显式化**：每个后端声明自己能碰什么、不能碰什么。
- 本目录实现均为 ForgeDesk 自研代码（`electron/backendRegistry.ts`、
  `electron/queueLogic.ts`、`electron/jobStore.ts`、`electron/eventLog.ts`）。

## 四层分工

| 层 | 职责 | 现状 |
| --- | --- | --- |
| 总控层（Muse/用户） | 拆单、选后端、审批、验收、汇报 | 对话 + 控制 API |
| 台账层（本期新增） | 后端注册表、工单队列、事件日志 | 纯记录，不执行 |
| 执行层（既有） | 切号/读页/打字/点击/截图/文件代理 | controlServer 固定脚本 |
| 账号层（既有） | 每账号独立 session partition、冷却、PIN 锁 | viewManager |

台账层不进 `pushState` 全量推送、不加轮询；UI 面板是二期的事。

## API 清单

全部沿用既有安全门：只绑 `127.0.0.1`、每请求带 `X-Forge-Token`、
PIN 锁定时除 `GET /api/status` 外一律 `423`。未知路由 `404`，
`/api/eval` 永远 `404`（无任意 JS 端点）。

### 后端注册表

- `GET /api/backends` → `{ ok, backends: BackendDescriptor[] }`
  - `kind: "web-account"`、`provider`（由 hostname 派生：muse/grok/
    chatgpt/gemini/doubao，认不出就用 hostname 本身）、`displayName`、
    `capabilities`（switch/read/type/click/screenshot/files）。
  - `sandbox`：`level: "account-partition"`、
    `partition: "persist:forge-acct-<id>"`（与 viewManager 一致）、
    `allowedHosts` **只有账号 URL 的 hostname**——页面实际可跳转登录域等，
    这不是完整导航白名单，不要当白名单用；`fileRoots` 为文件代理白名单
    （exe 目录 + 用户附加目录）；`shell: false`、`evalJs: false`。
  - `health`：`state`（locked > cooldown > logged-out > 运行时状态）、
    `hasView`、`loggedOut`、`cooldownEndsAt`、`memoryMB`（近似）、
    `lastCheckedAt`。

### 工单队列

状态：`queued | claimed | running | needs_approval | done | failed | cancelled`

- `POST /api/jobs`：入队。必填 `idempotencyKey` + `prompt`
  （≤20000 字）；可选 `backendId`、`title`、`requiresApproval`。
  新单 `201`；同 `idempotencyKey` 重复入队返回原单 `200 {duplicate:true}`。
  `requiresApproval:true` 的单初始状态为 `needs_approval`。
- `GET /api/jobs?status=&backendId=&limit=`：列表（默认 100，上限 500）。
- `POST /api/jobs/:id/claim`：`{workerId, leaseMs?, approve?}` 领取。
  租约默认 5 分钟、上限 60 分钟；租约内他人 claim 返回 `409`。
  同一 worker 再次 claim：`claimed → running` 并续租。
  租约过期后他人可接管（`attempts+1`）。
  `needs_approval` 单必须带 `approve:true` 才能 claim（审批门）。
- `POST /api/jobs/:id/complete`：`{workerId?, result?}`，仅
  claimed/running 可完成；worker 不匹配或租约过期返回 `409`。
- `POST /api/jobs/:id/fail`：`{workerId?, error?}`，同上。
- `POST /api/jobs/:id/cancel`：非终态可取消；终态再迁移返回 `409`。
- 保留策略：非终态全保留，终态（done/failed/cancelled）只留最近 200 条。
- 落盘：`<userData>/forge-desk-jobs.json`，tmp + rename 原子写。

### 事件日志

- `GET /api/events?since=<seq>&limit=<n>`：增量读（limit 上限 1000），
  返回 `{events, lastSeq}`。
- 落盘：`<userData>/forge-desk-events.jsonl`，append-only、单调 `seq`、
  5MB 轮转只留一份 `.1`。
- 控制 API 的 handler 成功/拒绝自动埋点（`control.ok` /
  `control.rejected` / `control.error`）；`GET /api/status` 与
  `GET /api/events` 的成功响应不记，避免轮询刷爆与自我引用。

## 安全硬线

1. **prompt / result 明文落盘**在 `forge-desk-jobs.json`（userData 目录）。
   不要把密码、密钥、token 写进工单；需要保密的内容不要入队。
2. **事件日志绝不记正文**：只记类型、路由、方法、状态码、
   backendId/jobId、长度/计数。写入走字段白名单，调用方误传
   prompt/text/token/content 也会被丢弃。不记页面内容、不记截图。
3. 不新增执行能力：无 shell、无任意 JS（`evalJs:false`）、
   不自动登录/扫码/填密码/付款；登录永远是用户本人的事。
4. token + PIN 门不变：新端点与旧端点同门，PIN 锁定一律 `423`。
5. 性能红线：不加高频轮询、jobs/events 不进 `pushState` 全量推送、
   不引入新依赖。事件追加是单行 append；工单落盘只发生在状态变更时。

## 明确不做清单（一期）

- 不自动执行工单（无 dispatcher、无定时触发、无 webhook）。
- 不接 OpenHands 本体、不装 Docker、不引入其任何依赖或代码。
- 不做 UI 面板（工单/后端/事件的界面二期再说）。
- 不做多机/远程后端（注册表一期只有本机 web-account）。
- 不改版本号、不发 Release（发版由用户拍板）。

## 二期（待用户拍板）

1. **UI 面板**：ForgeDesk 内看后端健康、工单列表、事件流；
   审批按钮（approve）放 UI 上，审批动作本身也记事件。
2. **dispatcher**：总控或本地调度器按工单 claim → 过审批门 →
   调既有控制 API 执行 → complete/fail 回写；登录/发布/付款/
   不可逆动作仍停在用户确认，不因有队列而自动化。
3. 后端类型扩展（如本地模型、外部 agent）时沿用同一描述符形状，
   沙箱声明必须诚实（能碰什么写什么）。
