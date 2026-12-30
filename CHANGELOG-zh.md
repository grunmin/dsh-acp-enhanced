# 变更日志

`dsh-acp-enhanced` 的发布历史，由新到旧。版本号与 git tag（`vX.Y.Z`）及 npm 发布一致。
格式参照 [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)。

[README](README-zh.md) 只描述这个桥*是什么*、当前支持哪些 harness 线；逐版本的变更记在这里。
完整工程记录（测了什么、否决了什么、还剩什么要验）在 [`docs/plans/`](docs/plans/) 下，每条都链过去。
英文原件见 [CHANGELOG.md](CHANGELOG.md)。

## [0.15.0] - 2026-12-30

ACP 的 unstable `session/fork` 方法现在在具备 0.3+ SessionData 层的 harness 上暴露。桥在不恢复源会话的情况下观察它，按整会话切点 fork 已存储前缀，组合源预设，并持有生成的子 Agent handle，好让 `session/close` 与 `session/delete` 能释放它。完整工程记录见
[`docs/plans/2026-12-30-session-fork.md`](docs/plans/2026-12-30-session-fork.md)。

### 新增

- **`waitForSubagents`** —— `session/prompt` 现在会一直保持打开，直到根 agent 的整棵子 agent 树空闲，而不再只等待根自己的回合结束（`waitForSubagents: false` 或 `DSH_ACP_WAIT_SUBAGENTS=false` 可恢复立即返回）。取消、新 prompt 与错误会提前结束等待；宿主没有 `subagents.waitForTreeWork` 时，桥退化为只等待根自身的静默。同时新增 `waitForTreeWork` 公共表面声明与 `scripts/acp-subagent-wait-test.mjs`。
- **`session/fork`** —— 仅在宿主暴露 `sessionData`、`sessionQuery.observeSession` 与 `agents.createFromData` 时声明 `sessionCapabilities.fork`（dsh 0.3 与 0.4；0.2.2 及更早没有）。处理器校验 `cwd`、`additionalDirectories` 与 `mcpServers`；本桥不广播 ACP 会话游标，因此任何非空 `cursorId` 都按 invalid params 拒绝；通过 `sessionQuery` 观察冷或活源会话，把整会话切点定在最后一个已存储事件，以 `cwd` 与继承预设调用 `ReadonlySessionData.fork`，再通过 `agents.createFromData` 创建子会话（传 `mode: 'create'`，0.3 要求该字段、0.4 忽略它），返回 `sessionId`、`modes` 与 `configOptions`。源会话不存在映射为 `-32002`；源会话没有已存储事件或预设不可解析映射为 invalid params。
- **公共表面白名单** —— 登记 `agents.createFromData`、`sessionData` 服务与 `sessionQuery.observeSession` 及其上游出处。

### 测试

- **`scripts/acp-smoke-keyless.mjs`** 现在校验 `fork` 能力门控，断言未声明的游标返回 `-32602`，分别从已关闭（冷）源与活源 fork 出桥自有的子会话并继承源权限模式，对 fork 子会话发送 prompt、在 `session/list` 中看到它，并在广播 `session/delete` 的分支里删除活跃的 fork 子会话。在 0.2.1 上断言 `session/fork` 返回 method-not-found。
- 新增的 resume 权限模式断言同时钉住：持久化的模式切换在 `session/resume` 后保留，并由 `session/fork` 继承。

## [0.14.0] - 2026-12-30

ACP 的稳定会话生命周期方法现在按挂载的 harness 能力暴露。`session/resume` 重新挂载已持久化会话且不回放历史；`session/delete` 仅在持久化后端报告 `capabilities().delete` 时广播。完整工程记录见
[`docs/plans/2026-12-30-session-lifecycle.md`](docs/plans/2026-12-30-session-lifecycle.md)。

### 新增

- **`session/resume`** —— 在 `sessionCapabilities.resume` 中声明，与 `session/load` 共用挂载路径；支持 `cwd`、`additionalDirectories` 与 `mcpServers`，返回 `configOptions` 与 `modes`，历史回放仍由 `session/load` 负责。
- **条件性 `session/delete`** —— 仅在挂载的持久化后端报告 `capabilities().delete` 时声明 `sessionCapabilities.delete`（0.4 JSONL；SQLite 后端报告 false，0.3 及更早没有删除 API）。它先取消失活记录并释放，再预留并删除持久化日志；会话仍被占用映射为 invalid params，不支持的 backend 映射为 method-not-found；不存在的会话删除保持幂等。

### 测试

- **`scripts/acp-smoke-keyless.mjs`** 现在钉住 `resume` 能力，关闭会话后带附加根 resume 且验证无历史回放；在广播删除能力的分支里删除活跃的 resumed 会话（列表移除、resume 失败、重复删除幂等），在能力缺失的分支里断言 method-not-found。
- **`scripts/acp-resume-test.mjs`** 校验 `resume` 能力，并在广播时执行 `session/delete`；旧线仍保留列表不变的断言。

## [0.13.0] - 2026-12-30

0.3.0 与 0.4.0 线现在已声明、已启动并纳入 CI 矩阵。这两条线都没有改动桥导入的 API：变化在 patch
拷贝自 `@deepseek-ai/dsh-web-app` 的预设内容。0.3 新增 `chat` 预设与 `tool-cordis`、`tool-document`、`tool-registry-ptc` 三行（`tool-office` 与 `tool-executor-ptc` 到此为止），0.4 新增 `progress-updates` 并去掉 `delegation`/workflow 组。拷贝按这个形状走，每个某条线解析不到的行都带版本门控；子代理行同时携带 0.1.7–0.2.1 与 0.2.2+ 的配置键，各线自己的 schema 会保留它认识的那一对。完整工程记录见
[`docs/plans/2026-12-30-dsh-0.3-0.4-support.md`](docs/plans/2026-12-30-dsh-0.3-0.4-support.md)。

### 新增

- **支持 dsh 0.3.0 与 0.4.0** —— peer 范围扩为 `^0.3.0-rc.5 || ^0.4.0-rc.2`，两条线加入 CI 启动矩阵
  （仅 node 24，因为 manifest 要求 ≥24），并加入 `scripts/compat-check.mjs` 的链接代际；
  `scripts/support-claim-test.mjs` 覆盖全部七条声明线与新的上限边界。
- **预设对齐 `dsh-web-app@0.4.0-rc.2`** —— `chat` 预设（0.3+）进入 ACP 下拉；拷贝的预设补上
  `progress-updates`（0.4+）、`tool-cordis` 与 `tool-document`（0.3+）、`tool-registry-ptc`（0.3+，替代 `tool-executor-ptc`），以及按 profile 启用的 `tool-plugin-market` 行（0.2.2+）。`delegation` 组从 0.4 起关闭，上游在 0.4 移除了 `workflow-ptc`/`tool-workflow`；`tool-presentation` 只在 0.2.2 以下保留。
- **每条线的子代理配置** —— 拷贝的子代理行同时发出旧的 `modelSelectionSettings`/`backgroundMode` 与
  0.2.2+ 的 `modelSelection`/`modelDiscovery`；非严格 schema 保留各线认识的那一对，于是 0.2.2–0.4
  重新获得旧拷贝悄悄丢掉的模型选择。
- **预置门控测试覆盖** —— `scripts/preset-gate-test.mjs` 对七条线求值九个带锚点的门，覆盖 0.3/0.4
  的行边界与 fail-open/fail-closed 方向。

### 变更

- 拷贝的预设文案与配置跟随 0.4：plan-mode 段落、cordis persona 句子、standard/ptc 的
  `skill-filesystem.customSkillDirs`、cordis 的 `excludedSkills`（旧线非严格 schema 会忽略）。

### 测试

- **0.1.6 链接探针不再被新解析带偏** —— `framesNext` 代际固定 cordis 4.0.2 / plugin-include 1.0.7 / plugin-loader 1.0.3（0.1.6 manifest 声明的下限），让干净安装复现该线，不再解析到导出列表已不匹配的 2026-11-04 cordis 版本。
- keyless smoke 在 0.2.2-rc.5、0.3.0-rc.5、0.4.0-rc.2 上通过；在 0.3/0.4 探针上还能用
  `DSH_ACP_PRESET` 强制组合 `chat`、`ptc`、`minimal`、`cordis` 四个预设。0.4.0-rc.2 上
  quiet 切换与 MCP 挂载通过；离线守卫、包完整性与启动器契约通过。

## [0.12.2] - 2026-11-25

0.1.6 线上任何调用工具的回合都会崩：桥安装的是自己 node_modules 里的
`installModelSelection`，它的 0.2.2 监听器读取 `modelSelection` 字段，而 0.1.6 的循环从不发送它，
于是这类回合的第二步以 `Cannot read properties of undefined (reading 'provider')` 结束。现在这个
helper 从正在运行的 CLI 自己的树里解析。按仓库策略属于 patch 版本：只打 tag + 发 npm，不发
GitHub release。

### 修复

- **0.1.6 上调用工具的回合**——`installModelSelection` 不是纯值 helper：它安装的循环监听器，payload
  形状由宿主定义。本包自带的那份（0.2.2-rc.5）注册的 `agent/pre-step` 监听器读取
  `modelSelection`，0.1.6 的循环不传这个字段，监听器在第二步抛错并带走整个回合。桥现在从宿主树
  解析该 helper（`createRequire(profileContext.installAnchor)('@deepseek-ai/dsh-agent')`），只有
  anchor 缺失或解析失败时才回退到自带副本，让每条线都用它自己交付的实现。`profileContext` 连同
  上游出处加入公共表面白名单；preset 门控本来就读同一个 anchor。

### 测试

- 新增 `docs/plans/2026-11-25-host-line-helper-binding.md` 记录诊断与离线复现：本地
  OpenAI 兼容 mock 第一次请求回工具调用、第二次回文本，于是用 0.1.6-alpha.2 的临时 home 就能在
  没有 API key 的情况下复现崩溃。修复后该往返以 `end_turn` 结束，且 mock 的 wire 日志能看到
  `set_config_option('model', …)`——0.1.6 的路由耦合恢复了，而「跳过这个 helper」的修法会丢掉它。
- 在 0.2.1 宿主上复验：往返与切模型都 `end_turn`，另外 keyless smoke 与离线套件全过。

## [0.12.1] - 2026-11-25

0.12.0 之后的两个修复：0.2.2 线上的模型选择回归——`/model` 与底部下拉只更新了桥自己的记账，
会话实际跑在另一条路由上；以及 quiet 档位在编辑器重载线程时退回 profile 默认值。
`/status` 也在这次改成了新的遥测读数。两份 README 同时补上了 ACP 2.x 表面与 `/quiet` 命令。
按仓库策略属于 patch 版本：只打 tag + 发 npm，不发 GitHub release。

### 修复

- **0.2.2 线上的模型选择**——该线从 agent 自己持久的选择（`agent.model.current()`）固定每一步
  的请求路由，而本桥依赖的两参数 `installModelSelection(ctx, selection)` 在那条线上忽略第二个
  参数，所以 `/model` 与编辑器下拉只改到了桥侧的记账。分发继续用创建时的兜底或上一次记录的
  请求，`/status` 与下拉于是显示了一条会话并没有跑的路由。现在选择在每次切换时都经
  `agent.model.select()` 进入分发，并在建记录时、尚无任何东西路由该 agent 的情况下补写一次
  （带守卫，绝不覆盖已恢复会话记录的选择）；回读优先 `agent.model.current()`，显示与分发共用
  同一个事实源。适配器在日志请求里补默认的 effort，回读时不再把它钉住。
- **`/status` 读数**——k/M 单位加用量条与百分比；从已提交的 `assistant/message` usage 折叠出
  会话累计 token；最近一次采样的 in/out/reasoning/cache 明细；生成速度（tok/s）、缓存命中率与
  工具耗时。会话还没产生的事实读作 `—`；没有声明窗口的路由显示 `window unreported`，
  不再拿分子当分母。
- **quiet 档位跨重载保留**——档位原本只存在于内存里的会话记录，每次 `session/load` 都从 profile
  默认值重建；重开一个已切到 `quiet` 的线程，思考块和工具卡又全被回放出来，正是这个档位要隐藏
  的东西。现在档位按会话 id 记在 profile 旁边的一张小表里（`DSH_ACP_PROFILE_DIR`），建记录时
  恢复、历史回放直接使用，所以重载的线程回到上次阅读时的档位。从未选过档位的线程仍从
  profile/env 默认值起步。
- **公共表面守卫**——`scripts/api-surface-check.mjs` 把 `fallback.model` 读成了
  `agentDefaultModel` 服务的一个成员（别名追踪看不到 `?.currentSelection?.()` 的调用边界），
  让 `main` 上的 CI 失败；这处读取统一改用可选链，守卫恢复绿色。

### 测试

- 新增 `scripts/status-text-test.mjs` 钉住读数的格式（单位、用量条夹取、累计折叠、未知事实），
  以及 `scripts/quiet-memory-test.mjs` 钉住按会话的档位表（跨重启、500 条上界、损坏与不可读
  文件、写入失败）。`status-text-test.mjs` 此前没有被任何 CI 步骤引用，从未在 PR 上跑过；
  现在两者都接进了语法检查和离线单测步骤。
- 在一条存有 403 次工具调用、268 个思考块的会话上实测回放：`full` 回放 403 张卡与 268 个
  思考块，`quiet` 回放 0 与 0。进程重启后以 `DSH_ACP_QUIET=full` 启动、而线程记住的档位是
  `quiet`，回放仍是 0 与 0，且 `configOptions.quiet` 报 `quiet`；把线程切回 `full` 后
  403 张卡恢复。

## [0.12.0] - 2026-11-24

0.11.2 之后的第一个版本把三件事放在一起发：支持 dsh 0.2.2 线（以及该线引入到本桥的一个回归）、
迁移到 ACP SDK 2.x、以及 quiet mode。每一块的长篇记录都在 [`docs/plans/`](docs/plans/) 下，这里只
是发布说明。

### 新增

- **dsh 0.2.2 线**——命名、启动、进矩阵：`^0.2.2-rc.2` 加入 peer 范围，CI 矩阵增加 0.2.2-rc.5 腿
  （仅 node 24：0.2.2 把 `engines.node` 提到 `>=24.9.0`），`scripts/compat-check.mjs` 增加
  `framesRegistry022` 代际（cordis `~4.1.0`，include 与 loader `~1.1.0`）。该线在 0.2.2-alpha.2
  删掉了 `@deepseek-ai/dsh-tool-subagent-control/list-agents`——引用它的行会让该线每个
  `session/new` 都失败——现在这几行按正在启动的 CLI 自身 manifest（`profileContext.installAnchor`）
  做版本门控。
- **该线新增的 preset 行**——`time-context`（每条已声明线都作为 CLI 依赖交付）、`tool-schedule`
  （0.2.1 起）、`tool-office`（0.2.2 起），各自按能解析它的线门控；两个新门都是失败即关闭，因为
  某条线解析不到的行会让整个 preset 组装失败，而安装器不会拦住它。`tool-plugin-market` 有意不带：
  上游那一行本来就是 `disabled: true`，带上只会多一个要解析的名字、不改变行为。
- **preset 替换的 `notice`**——配置的 preset 已不存在、空会话在替代 preset 下组装时，声明了
  `session.notices` 的客户端现在还会收到一条 `notice`，排在 `session/new` 响应之后（客户端对还没
  拿到 id 的会话通知没有路由）。stderr 那行保留给更早的客户端。
- **quiet mode**——`quiet` 配置项、`/quiet full|quiet|summary`、`DSH_ACP_QUIET` 的 profile/env
  默认值。默认 `full`，与之前输出一致；`quiet` 去掉思考块和逐个工具卡片；`summary` 把每轮折叠成
  一张 `Worked · N tools` 卡片。ACP 没有收回消息的机制，所以按级别在发送时过滤，回放路径同样适用；
  需要审批的调用会即时物化，带完整标题，并保证收到结果更新。

### 变更

- **ACP SDK 1.3.0 → 2.9.1**（schema v1.20.0 → v1.34.0），线协议仍是 v1。2.0 删掉了
  `AgentSideConnection` 与 `Agent` 接口，服务端改用
  `agent().onRequest(…).onNotification(…).connect(stream)`，出站调用走连接的 client 上下文。导入
  路径是 `@agentclientprotocol/sdk/unstable`，因为 2.x 把 `session/new|load|resume` 上的
  `configOptions` 移出了稳定 v1 入口。
- elicitation 改走已稳定的 `elicitation/create` 请求（`unstable_createElicitation` 已删除）。
- 未知会话 id 回 `-32002` 且带 `data.sessionId`（`RequestError.sessionNotFound`），不再是
  `-32602`，客户端可以据此丢弃过期线程，而不是重试一个注定失败的请求。

### 修复

- **0.2.2 上的 `ask_user_question`**——该线把 `userQuestions` 挂在本插件之后，启动期捕获拿到的是
  `undefined`，带 elicitation 的工具与它的应答者都被跳过；模型转而调用 harness 自带的同名行，那一行
  在 ACP 下没有 UI 应答者，于是每个问题都以 `NO_PROVIDER` 失败。现在改为按需解析。
- `scripts/cancel-cause-test.mjs` 改为匹配 `agent.cancel(`（新 handler 链里的
  `handlers.cancel(params)` 曾被当成调用点）；`scripts/api-surface-check.mjs` 要求标识符边界，
  `request.questions.map` 不再被读成别名成员。

### 测试

- `scripts/acp-smoke-keyless.mjs`：36 项，含四个 preset 门、notice 及其顺序、`-32002` 与
  `data.sessionId`、peer 门跳过行。
- 新增：`scripts/preset-gate-test.mjs`（每个带锚点的 `!!js` 门对每条已声明线求值）、
  `scripts/service-order-test.mjs`、`scripts/lib/acp-client-adapter.mjs`（两个 SDK 驱动的测试保留
  其 mock 编辑器对象）、`scripts/quiet-test.mjs`、`scripts/quiet-switch-test.mjs`、
  `scripts/acp-quiet-demo.mjs`。
- 在 0.2.1-rc.2 与 0.2.2-rc.5 上重测——keyless smoke、`acp-client-tools`（编辑器 fs、终端、审批、
  elicitation）、`acp-resume-test`、`acp-mcp-test`、`acp-message-fallback-test`——并在 `alpha` 线
  0.2.3-alpha.2 上复验。

## [0.11.2] - 2026-11-04

一个上下文附件不再能带走整个会话：编辑器光标/选区块折进 prompt，而不是被拒绝。
按仓库策略属于 patch 版本：只打 tag + 发 npm，不发 GitHub release。

### 修复

- 内嵌文本 `resource` 块转成用户消息的一部分，不再以 `-32602` 让整轮失败。JetBrains 的 ACP
  客户端把编辑器光标/选区按这种形态发来（即使桥 advertise 的是 `embeddedContext: false`），
  并把 `session/prompt` 的失败判为不可恢复——直接杀掉 agent 进程再重连——所以一个上下文
  附件就能结束会话（#19）。payload 以 `<context ref="…" mimeType="…">` 标签内联：标签标示
  出处，模型按参考资料而不是指令读正文。同一个 union 里的二进制（`blob`）半仍然按名字拒绝，
  而且拒绝发生在准入扫描阶段——在更早的图片被写进 attachment store 之前，正是 0.11.0 图片
  支持建立的那条不变量。
- `displayText` 改用 URI 叶子（`@sample.py`），不再把完整的 `file://` 地址带进会话标题与记录。

### 测试

- keyless smoke 用带 `resource` 的 `/status` 跑一遍：文本块不得被拒，二进制块仍须返回
  `-32602`，且之后会话继续应答。codec 单测钉住折入、blob/畸形拒绝、无孤儿落盘的顺序，以及
  图片两侧的文本交替。
- 0.1.6-alpha.2 这个 CI cell 改为按 2026-11-01 解析依赖树。2026-11-04 发布的
  `@deepseek-ai/cordis` 4.1.0 / plugin-* 1.1.0 让这条老线在任何全新安装上都挂不上 preset
  （宿主侧问题：干净 checkout 可复现，0.1.7+ 正常），此前该 cell 的红与本桥无关。

## [0.11.1] - 2026-10-22

逐 token 流式成为默认；选中一个无法路由的模型时，现在会说明原因，并且不会动当前路由。
按仓库策略属于 patch 版本：只打 tag + 发 npm，不发 GitHub release。

### 变更

- `streamDeltas` 默认值改为 `true`：回复与思考过程在模型还在写的时候就到达客户端（75ms 合并
  一次上线），而不是把每个块攒到 commit 才发。块提交前什么都不渲染的桥，在任何长回复上都会被
  读成卡住；而块缓冲换来的东西——藏起被重试的那次尝试留下的半截文本——既罕见、现在也已可见。
  取舍本身没变，变的只是默认值：已经发出去的文字收不回来，所以中途重试（或取消）会保留它已
  交付的半截，并用可见的 `_[stream interrupted — retrying]_` 标记与重试结果隔开。想要旧的
  块粒度行为，把 `streamDeltas: false` 写进 acp-enhanced 行，或在 profile 环境里设
  `DSH_ACP_STREAM_DELTAS=false`。

### 新增

- `DSH_ACP_INCLUDE_ALL_PROVIDERS=true` 会让模型下拉列出 `llm` 服务已注册的**所有** provider，
  而不只是当前路由的那个（issue #7）。这个开关本来就有，但只在文档里、不改 profile patch 就
  够不到；现在它和其它 `DSH_ACP_*` 路由变量一起接在随包发布的那一行上。默认仍然关闭——没有
  可用凭据的 provider 也会出现，选中它会让会话停在一个派发不出去的路由上——两份 README 都
  写明了这个代价。

### 修复

- 无法路由的模型选择现在以 ACP **invalid params 并点明路由** 返回，而不是通用的 wire internal
  error（issue #7 第 3 项；PR #10，作者 @luckzylp）。在下拉里选中不可路由的
  `provider/model` 会报 `Invalid params: cannot switch to <route>: …`，并让会话保留原来的路由；
  `/model <route>` 也把同样的原因作为命令文本返回，不再抛异常。@luckzylp 已记入
  `contributors`。
- keyless 启动 smoke 钉住了两条否则会静默回归的 wire 契约：`session/load` 必须继续同时返回
  `configOptions` 与 `modes`（issue #13）；不可路由的模型必须回 `-32602`，而不是 `-32603`。

## [0.11.0] - 2026-10-22

支持 dsh **0.2.1**。没有放宽任何东西——`^0.2.0-rc.2` 本来就包含 `0.2.1-rc.2`——
`lib/` 一行未改：这个版本把这条线命名出来、在 CI 里真正启动它，并移除
`@deepseek-ai/dsh-invariants`。迁移记录：
[`docs/plans/2026-10-18-dsh-0.2.1-support.md`](docs/plans/2026-10-18-dsh-0.2.1-support.md)。

`dsh` 0.2.1（RC 线；自 2026-10-19 的 registry 变动起，`latest` 与 `next` 都指向它）带来两处
用户可见的变化，都不需要本桥做任何事。其一是**宿主侧的 DeepSeek 搜索与抓取**：harness 的 `dsh-base` bundle——本桥
bundle 所扩展的那一层——新增了 `web-deepseek-api` 行，让 `web_search`/`web_fetch` 走 DeepSeek 专用
的 Search 与 Fetch 端点，而不是一次完整的辅助模型请求。它从 `DEEPSEEK_API_KEY` 取凭据，并在 harness
自己的网页搜索设置里选择启用；本桥没有任何行、peer 或 import 参与其中，在用户打开那个开关之前，
已有 profile 的搜索配置也不会被改动。其二是纯 UI：新增的客户端插件只为模型选择器里的 1017 检查点
加标签，而它挂在 **web/桌面** bundle 层，ACP profile 根本不加载它。

本桥链接的一切都没变：在其导入的包上，0.2.1 与 0.2.0 的差别只有 `package.json` 版本号；
agent-preset roster 仍是 0.1.7 引入的「registry + 声明行」形状；`cordis.patch.yml` 里的代际门控
（`minor > 1`）本来就把 0.2.1 归为 registry-roster 线。所以这次发布是声明变更加它的证据：

- 每个 `@deepseek-ai/dsh*` peer 加上 `|| ^0.2.1-rc.2`。这一段**什么都不放宽**：`^0.2.0-rc.2` 的上界
  是 `<0.3.0-0`，本来就包含 `0.2.1-rc.2`。之所以仍然写出来，是因为这个范围同时是守卫检查的「线
  清单」，而 `scripts/support-claim-test.mjs` 要求**每一段**都对应一个 CI 矩阵版本与一个链接检查
  代际——把线写进声明，才是让它背后真有一次启动的机制；
- `@deepseek-ai/dsh-invariants` 从 `peerDependencies` **和** `devDependencies` 里移除。它一直是纯
  版本跟踪的 peer（`lib/` 从不 import 它，也从不是 patch 行），而上游在 0.2.0-rc.2 之后就没再发布
  它，0.2.1 的闭包里没有它。留着这个声明只会让 pnpm 装进一个该线并不存在的包——正是 0.10.0 记录过
  的 ≤ 0.1.6 名册包的失效模式；
- 第四代 `compat-check`（`framesRegistry021`）按 `dsh-invariants` **缺席**来钉住 0.2.1 那一套，于是
  链接检查描述的是该线真实解析出的闭包，而不是上一条线的；
- 启动矩阵与链接检查现在覆盖四条线，canary 的注释也记录了各 dist-tag 分别指向哪条线；
- 有一处行为差异是**如实记录、本次不改**：本桥内联的四条 preset 声明是它自己对宿主组合的拷贝，
  而 0.2.1-rc.2 把上游那四份全部重写了——去掉 `persona.config.suffix` 与两个子代理的
  `backgroundMode`，给 `standard` 加 `time-context`、`tool-schedule`、`tool-plugin-market`，
  给 `minimal` 加 `compaction` 组与 `tool-fs`，并改写了 plan mode 的措辞。这份拷贝在 0.2.1 上
  **挂得上**（keyless 冒烟会开一个会话，从而组合默认 preset），但「挂得上」只能证明挂载：它仍然
  携带的 suffix 不是过时而已，而是让该线每一个回合都死掉（见下方「修复」），而 `backgroundMode`
  与那些新增行仍未跟进——所以 0.2.1 上的 ACP 会话组合的是 **0.2.0** 那套：没有 `time-context`、
  没有 `tool-schedule`，plan mode 文案也是旧的。跟进其余部分需要按线声明，因为新增行里有两个包
  只在 0.2.1 存在，而安装路径会在每条声明线上解析每一行 `name`——见
  `docs/plans/2026-10-18-dsh-0.2.1-support.md` §2.3 与 §7。

验证的形状与 0.10.0 相同，同样把两件事留给维护者：需要模型的两条腿，以及一次真实的 Zed 会话。
本次发布在本机实测的部分：五个离线守卫（本版本给原来四个加上
`scripts/docs-claim-test.mjs`）、四代链接检查、安装路径、doctor，以及 0.2.1-rc.2 上的
keyless 启动冒烟——见 `docs/plans/2026-10-18-dsh-0.2.1-support.md` §5。

### 修复

- **内联 preset 仍在发送 `{{cwd}}`，而 0.2.1 已不再接受它——每个回合都会失败。** roster 里的
  `dsh-persona` 行带着这个变量，而 0.2.1 线上的 `dsh-agent-loop` 只注册 `provider` 与 `model`
  两个提示词变量（`cwd` 一直注册到 0.1.7）。插值是严格的，所以凡是走本桥内联
  `standard` / `ptc` / `cordis` roster 的会话，都在首个模型请求之前的提示词组装阶段死于
  `unknown prompt variable "{{cwd}}"`：启动正常，挂载也正常，回合全灭。这三条 persona 行现在与
  上游 0.2.1 自己的 preset 文件一致，只保留模型前缀。`profile/cordis.yml`（手写参考组合）的
  spine persona 也删去了同一句。这是 §2.3 preset 对照表里唯一从来不算「保真度差异」的一行，也是
  本次发布唯一跟进的上游 preset 变更。

  目录要由谁提供，按线不同，本版本不掩饰这点：`dsh-agent-loop` 在 0.1.6-alpha.2、0.1.7-rc.2 与
  0.2.0-rc.2 上仍注册 `cwd`，但这三条线的 `dsh-base` 都没有 `working-directory` 行，所以它们的
  **单根**会话不再从提示词里得知工作目录。多根会话仍由本桥自己的 `acp:workspace-roots` 上下文
  覆盖（单根时该上下文为空）；只有 0.2.1 由宿主提供（`Current working directory: …`）。之所以
  不做版本门控：为了一句话，在 boot 路径上加三处 `!!js` 探测是更差的取舍，而模型仍可用 `pwd`
  读到目录。

  这也解释了这次修复为何紧急而非锦上添花：`latest` 现在装的就是这条线，而已发布的 0.10.0 既在
  peer 范围里放行它（`^0.2.0-rc.2` 包含 `0.2.1-rc.2`），又仍带着这个后缀——所以用默认方式安装
  已发布版本的用户，在 npm 默认给出的这条线上，第一个回合就会失败。

## [0.10.0] - 2026-10-01

支持 dsh **0.2.0**，同时把**下限上移到 `0.1.6-alpha.1`**（放弃 0.1.5-rc.2：它的启动冒烟在
GitHub runner 上从未通过）。新增守卫让声明范围、CI 矩阵与链接代际保持一致。迁移记录：
[`docs/plans/2026-09-30-dsh-0.2.0-support.md`](docs/plans/2026-09-30-dsh-0.2.0-support.md)。

`dsh` 0.2.0（RC 线，尚无 stable）是一次 **客户端/UI 版本**。本桥 import 的一切除版本号外都没变：
它链接的 harness 包与 0.1.7-rc.2 的差异只在 `package.json`（逐包审计覆盖十个包），`@deepseek-ai/dsh-session`
多了一个导出（`ToolCallRecovery`，上游修「工具调度失败后会话无法继续」），两份生成目录新增
`ctx.otel` 与 `ctx.productAnalytics`，**没有任何删除**——0 个服务、0 个事件消失。

真正变了的是宿主的 **peer 门控**，这次发版就是为它：

| | ≤ 0.1.7 | 对停在 0.1.7 的桥，≥ 0.2.0 会怎样 |
|---|---|---|
| `dsh plugin add` 安装该 bundle | 正常安装 | 硬失败 **`incompatible-version`**，并提示可申请精确版本豁免 |
| 启动已带该 bundle 的 profile | bundle 正常加载 | CLI **整层丢掉该 bundle 的 patch 层**，只打一行 stderr：`dsh: skipping profile bundle "dsh-acp-enhanced": … peerDependencies {…}` |
| launcher 自己的告警 | — | *什么也没有*：旧辅助函数的上界没有带 semver 的 `-0`，于是它把 `0.2.0-rc.2` 报成「支持」，而宿主早已丢弃桥 |

修了五处，都不在 `lib/`：

- 其余每个 `@deepseek-ai/dsh*` peer 都加上 `|| ^0.2.0-rc.2`；门控是拿*运行版本*逐个比对声明的
  范围，所以只要有一条没放宽，整个 bundle 就没了；
- `@deepseek-ai/dsh-agent-presets` 从 `peerDependencies` 中**移除**。它是 ≤ 0.1.6 各线的名册，而
  0.1.6 之后再无发布，把它声明成 peer 会让 pnpm 在**每个** 0.2.0 profile 里装上它——而*安装*路径
  检查的不只是清单：`bundleComponentManifests` 会把 bundle 各 patch 文件里**每一行的 `name`** 解析
  出来，对解析到的包跑同一个门控，于是那个根本没被 import 的 0.1.6 包会让整个安装以
  `incompatible-version` 失败——即使范围已经放宽也一样。被拒的是**要装进去的东西**（新装的包，以及它
  自己的行与 peer 解析到的包）；profile 里只是**已经有**一个不兼容的第三方成员时，只会收到警告、照常
  留在安装里，但在启动时被拒（升级它、移除它，或授予精确版本豁免——实测见迁移记录
  `docs/plans/2026-09-30-dsh-0.2.0-support.md` §5 row 23）。行本身保留（在后续各代由代际门控设为
  `disabled`），它仍然从运行中 CLI 自己的安装闭包里解析——这正是自 0.9.1 起兄弟行
  `@deepseek-ai/dsh-agent-preset-registry` 一直用的机制。各线实测：旧名册包能从 0.1.6 的
  安装里解析到，从 0.1.7 与 0.2.0 解析不到，所以 0.1.6 上日志仍是*旧名册*的
  `preset "…" not found`，0.1.7/0.2.0 上则是注册表的 `Unknown agent preset`；
- `scripts/lib/dsh-version.mjs` 现在把 caret 上界展开成 `<x.y.0-0`，与
  `semver.satisfies(…, { includePrerelease: true })` 一致，因此上界版本自身的预发布版
  （`0.2.0-rc.2` 对 `^0.1.7-alpha.1`）被正确判为*范围外*；doctor 的失败信息也区分「CLI 太旧」与
  「该 CLI 线未经验证」；
- `scripts/support-claim-test.mjs`（新增，CI 阻塞项）断言声明的范围、CI 启动矩阵、`compat-check`
  各代与辅助函数完全一致，辅助函数在每条线边界上与 npm 自己的 semver 一致，并且**每个声明的 peer
  都同时是 devDependency**——也就是 `lib/` 真正链接的那份闭包。最后这条保证了「只被某代 patch 行
  需要」的包不会再次混进 `peerDependencies`。
- **doctor 与启动器**会把它报出来。`acp-doctor.mjs` 只在 boot 确实因此挂掉时归为 `LAYER manifest-gate`
  （崩溃签名优先于它；若 boot 仍开了线程则报 `DEGRADED <n> inactive items`——被跳过是少了项能力，
  不等于 profile 一定死），其 `FIX` 区分*本桥*与*第三方*；启动器把同一行 stderr 翻译成
  `dsh-acp-zed: MANIFEST-GATE …`，且不占用它唯一那条致命提示的名额。
  这一步很关键：它是唯一一类不是堆栈的失败——启动会带着缺层继续跑，日志里不会有别的东西提醒你。

两条门控路径都有覆盖：安装路径由四个矩阵格各自执行 `dsh plugin add`，而
`scripts/acp-smoke-keyless.mjs` 断言启动 stderr 里**没有** `skipping profile bundle` 行。

`cordis.patch.yml` 的代际门控不需要新边界：`minor > 1` 已把 0.2.0 归为注册表名册线，四条内联的
preset 声明与 `@deepseek-ai/dsh-web-app@0.2.0-rc.2` 的 `config` 子树相同（声明行本身另带本桥的
`disabled` 代际门控与展示元数据）。

**第三方 bundle 只能自己放宽门控。** 声明只含 0.1.x 的第三方 bundle 会在 0.2.0 profile 上被跳过，
直到它的发布者自己放宽范围——本包修不了这个。被跳过的代价是**那条 bundle 的能力**，不是 profile。实测：用 0.1.6 CLI 建出的一个 profile
（桥 + 这样一条 bundle，在 0.1.7-rc.2 上是 `RESULT READY`），改由 0.2.0-rc.2 启动时，一个
直接 spawn CLI 的独立 ACP 探针（不经 doctor／启动器）在 ~0.5s 内应答了 `initialize`、进程存活、开出了
`session/new` 线程，`session/prompt` 一路走到模型调用——用户层为空、以及用户层带一行配置被跳过 bundle 的
条目（正是「别的行依赖它」那种形状）两种情况下都是如此。`scripts/acp-doctor.mjs`
报的就是这个：`BOOT OK` + `DEGRADED <n> inactive items`。只有当 boot 确实因此挂掉时它才打
`LAYER manifest-gate`，而这对本桥意味着**自跳过**（连握手都没有），其 `FIX` 会区分两种情况，不会在被跳过
的是别人的 bundle 时叫你去升级本桥。上游还有一条逃生口：当某个 bundle 在新线上没有发布时，可以用精确版本
豁免 `dsh plugin allow-version <pkg@ver> --dsh-version <exact> --accept-risk --profile <p>`——实测能撤掉
跳过、boot 照常稳定；但授予它就等于接下警告里写的崩溃/数据损坏风险，而那条 bundle 的代码在新线上是否真的
能用，恰恰是没有验证的部分。

## [0.9.1] - 2026-09-25

支持 dsh **0.1.7**：上游把 agent-preset roster 换了包，所以桥同时下发两种形状（代际门控行），
并把四条 preset 声明内联进 patch。迁移记录：
[`docs/plans/2026-09-24-dsh-0.1.7-support.md`](docs/plans/2026-09-24-dsh-0.1.7-support.md)。

`dsh` 0.1.7 **重新打包了 agent-preset roster**。`@deepseek-ai/dsh-agent-presets`（把
standard/ptc/minimal/cordis 组合打进去、并作为只读 `system` root 前置的那个包）在 0.1.7 线
完全没有发布；该线改为 `@deepseek-ai/dsh-agent-preset-registry` 加上每个 preset 一条
`@deepseek-ai/dsh-agent-preset` 声明行。三处表面发生了位移，桥在不放弃任何受支持线的前提下
全部吸收：

| 表面 | ≤ 0.1.6 | ≥ 0.1.7 | 桥的做法 |
|---|---|---|---|
| roster 行 | `@deepseek-ai/dsh-agent-presets` + `config.default` | `@deepseek-ai/dsh-agent-preset-registry` + `config.default` | 两行都下发，各自由代际门控 `disabled`，因此恰好只有一行激活（两者提供同一个服务名，第二次 `provide` 会抛错）。两行都从运行中 CLI 自己的安装闭包里解析——它们都不是本包的 `peerDependency`，0.10.0 正是为此移除了旧名册那条（见下） |
| 随包 preset | 打在 roster 包内（`system` root） | 每个 preset 一条 `@deepseek-ai/dsh-agent-preset` 声明，谁需要谁下发（`@deepseek-ai/dsh-web-app` 以 `presets/*.patch.yml` 层下发） | 四条声明按 web-app 组合包原样（MIT，0.1.7-rc.2）内联进 `cordis.patch.yml`，并补回旧 roster 每个 preset 的 `preset.yml` 里的展示元数据——0.1.7 对内置 id 不再发布 `name` |
| 可挂载解析 | 私有 `presets.resolveMountable(id)` | `presets.resolve(id)` 会**故意**返回损坏行；各挂载路径在解析之后才拒绝 | 成员探测：有 `resolveMountable` 就用它，否则 `resolve()` 加该行自身的 `broken` 理由 |

门控读的是**正在启动的这套安装自身的身份**：打开 `profileContext.installAnchor`（即运行中 CLI
自己的 `package.json`），用它的 `version` 决定形状（registry roster 从 0.1.x 线的 0.1.7 开始）。
更老的线上根本没有 `profileContext`（`≤ 0.1.6`），这本身就是答案；任何读不到、解析不了、
归类不了的情况都保留旧行。`!!js` 表达式以 `with (ctx)` 在 loader context 加全局上求值，因此版本
只能「读」而不能「问」——作用域里没有任何东西暴露它。

最初的做法是解析器探测（`ctx.pluginPackages.packageOf(…, <profile URL>)`），它对 `link:`
安装的桥是**错的**：那种解析从 profile 出发，能够触达*被 link 的检出目录*自己的依赖树，于是
一个带着 0.1.7 包的开发检出会让 0.1.6 宿主误以为 registry 存在——它禁用了本来可用的 roster 行，
随后五个 0.1.7 行全部导入失败（`agent-preset-registry: failed to import`）。安装锚点没有这种
触达范围：它是运行中 CLI 内部的固定路径，与 profile、link 目标、以及布局（npm 扁平或 pnpm 严格）
都无关。这里没有任何一处能让启动失败——最坏情况就是 0.1.7 在本版之前本来就有的优雅降级（只是
不提供 `agent_preset`）。

`DSH_ACP_PRESET`、`agent_preset` 配置项与 `/preset` 在每条线上行为一致。

### 0.1.7 对「会话库很大」意味着什么

0.1.7 上读一个已存会话日志的代价高得多（约 217ms/个，0.1.5 约 9ms），而 `session/list` 需要
给每个已存会话一个标题。修复前，这个调用会对每个会话同时做 `stat()` **和**一次完整解码，
于是几百个会话的库会让该调用耗时约 **60 秒**——超过客户端 30 秒的线路超时，侧边栏会话列表
因此空白。临时 profile 看不到这个问题：全新的 home 会话太少。

现在列表只从**一次**存储遍历里取每个会话的体积与 revision，并且只解码「短预算」内放行的
那些日志，**按最近活动优先**（也就是侧边栏展示的顺序）。预算没覆盖到的部分会继续在后台解析，
以 `session_info_update` 逐条送达；标题按 revision 缓存，因此再次列取就是一次 map 查找。在真实
的 302 会话库上实测：每次调用 **60s → 2.7s**，其余标题随后陆续到达。可用
`DSH_ACP_LIST_BUDGET_MS` 调整预算（默认 2500）。

### 升级到 0.1.7 前要检查的两件事

两者出错时都是静默的：

- **每条第三方 bundle 都要有为该线发布的版本**。旧版本可能 import `SettingsProvider`，而 0.1.7 的
  `dsh-settings` 把它换成了 `SettingsForms`；该条目 import 失败、loader 继续跑，那个能力
  就这么消失了。`scripts/acp-doctor.mjs` 现在会把这种启动报告成降级（`RESULT DEGRADED` 并列出
  条目名、退出码 1），而不是 `RESULT READY`。
- **`$DSH_HOME/.agent-presets/` 里的自建 preset 不再被发现**——见上文「自建 preset」。

## [0.9.0] - 2026-09-19

**破坏性变更**：只消费已声明表面，下限 `0.1.5-rc.2`，移除 `session/delete`，launcher 不再改写
`DSH_HOME`。迁移记录：
[`docs/plans/2026-09-20-public-api-only-migration.md`](docs/plans/2026-09-20-public-api-only-migration.md)。

| 变更 | 影响 | 中招了怎么办 |
|---|---|---|
| 下限提升到 dsh **≥ 0.1.5-rc.2** | 更老的宿主在挂载期就以具名错误失败，而不是静默降级 | 升级 CLI（`npm install -g @deepseek-ai/dsh@0.1.5-rc.2`），或留在 `feat/dsh-0.1.3-plus-support` 分支（≤ 0.1.2-rc.1） |
| **移除 `session/delete`** | 不再广播该能力，也永不删除已持久化的会话——harness 未声明公开的持久化删除接口 | 文件仍在 `$DSH_HOME/sessions/<slug>/<id>/`，确有需要请手工删除。上游已有 issue 追踪公开删除 API |
| 启动器**不再改写 `DSH_HOME`** | ACP profile 在启动器所处的 home 中启动（`${DSH_HOME:-$HOME/.dsh}`），与 `dsh web` 共享凭据、设置、会话与 preset | 之前用的是隐式隔离的 `~/.dsh-acp`？在 Zed 的 `agent_servers.env` 里显式指回它（`"DSH_HOME": "<home>/.dsh-acp"`），或迁回共享 home |
| `assistant/chunk` seam 移除 | 实时流只剩 `agent/assistant-stream`（下限已覆盖该代） | 升级 CLI；完全不发流的宿主仍由已提交的 `assistant/message` 兜底 |

## [0.8.x] - 未发布

0.1.3+ 实时 seam 与 0.1.5 持久化 handle API。从未发布，被 0.9.0
取代。

## [0.7.0] - 2026-09-04

运行期同时探测两代（≤ 0.1.2-rc.1）。更早的版本早于本 changelog。
