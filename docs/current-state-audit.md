# AgentWeave 现状审计与可复现基线

**Phase 0 · 0.20.0 · Windows x64 · Node.js v24.22.3**

基线为本地 `main` 的 `8f1a871`，审计前工作树干净，与本地跟踪的 `origin/main` 无已显示差异。未联网刷新远端。以下路径相对仓库根目录，符号与行号以此提交为准。

**核心判断**　已经有可工作的手动阶段路由和多种执行路径。最影响下一步研究的是，同一条需求在不同路径中被转换成不同的数据，缺少能校验、持久化并由接收方独立恢复的统一任务记录。建议先做一次可测量的跨模型交接，再引入自动选模。当前结果不能证明节约了费用或两个独立 Agent 共同完成了工程。

## 1. 范围与证据

完整阅读外部路线图 `AgentWeave_Codex_Development_Roadmap.md`。对照 `AGENTS.md`、`README.md`、`DESIGN.md`、`PLANS.md`、`dsh/README.md`、`docs/compatibility.md`、历史实验及代码。最近五次提交从旧到新为 `a234d12` Windows 路径、`e6e6562` 输入区、`f7c69ae` 通用工程、`2d441a9` 四阶段、`8f1a871` Windows 校验。以源码和本轮测试决定实现状态。历史文档、模拟回执、真实供应商计费分开看。

| 范围 | 入口与职责 |
|---|---|
| 根目录与 `web/` | `demo.mjs` + `workflow.mjs` 是固定样例。正式模拟入口为 `cli.ts`、`server.ts`、`web/app.js` 和 `src/runtime.ts`。另有 `develop.ts`、`register.ts`、`doctor.ts`、`deliver.ts` 等工程命令 |
| `src/`（31 个文件） | 编排与执行、项目边界、上下文拼装、校验、报告和交付。关键符号见下文 |
| `dsh/`（11 个文件） | `setup.mjs` 安装，`desktop/host.mjs` 和 `desktop/client.js` 集成输入区，`panel.*` 独立面板，`weave.mjs` 处理宿主，`worker.mjs` 处理受控任务 |
| `probe.mjs`、`probe/`、`lab/` | 配置探针与模拟宿主分开。15 个实验脚本含 `sidebar.mjs`、`dsh.mjs`、`projects.mjs` 和浏览器实验，不能从默认单测通过推断全部运行过 |
| `examples/`、`test/`、`docs/` | 样例、18 个测试文件、兼容记录、历史 CSV 与 `docs/evidence/` 补丁及报告。历史材料可帮助回放，不能充当本轮在线测量 |
| `scripts/`、`.github/workflows/checks.yml` | 本地工具、打包及证据脚本。CI 配置 Windows、Ubuntu 两组。运行产物 `.agentweave/` 与依赖目录不作为源码证据，不读取用户密钥和私有会话 |

## 2. 当前系统架构

图中实线表示已有调用关系。DSH 通用工程、单文档与受控工程的状态机不同。

```mermaid
flowchart TD
  UI[DSH 输入区 / 命令 / 面板] --> Host[dsh/weave.mjs]
  Host --> Native[agent-handoff.mjs / runProject]
  Native -->|规划和审查| LLM[DSH llm / generate]
  Native -->|编程和返工| Session[DSH 当前会话 / 原生工具]
  Session -->|回合报告和工具差异| Native
  Host --> Doc[document-workspace.mjs / 单文档]
  Doc -->|通过宿主请求正文| LLM
  Host --> Worker[dsh/worker.mjs]
  Worker --> Project[development.ts / develop]
  Worker --> Site[web-project.mjs / webProject]
  Project --> Flow[core.ts / runFlow]
  Site --> Flow
  CLI[CLI / 本机控制台] --> Runtime[runtime.ts / SQLite]
  Runtime --> Flow
  Flow --> Adapter[Adapter.execute]
  Flow --> Verify[Workspace + Verifier]
  Adapter -->|受控 DSH 请求经 worker 回传宿主| LLM
  Adapter --> Local[local.ts / gateway.ts]
  Adapter --> Fake[adapter.ts / 模拟 ACP]
  Project --> Files[报告 / 快照 / 补丁]
  Site --> Files
```

### 核心接口与职责

- `src/core.ts:1–121` 定义 `Spec`、`Stage`、`Route`、`Target`、`Run`、`Report`、`ResponseReceipt` 和 `Adapter / Workspace / TaskDefinition / Verifier / Store`。可路由的是 plan、build、repair、review。approval、check、restore 属于流程事件。不存在单独持久化的强类型 StageAttempt，当前用 `Run.events: any[]`。
- `runFlow` 预解析目标、保存事件、提交阶段、核对回执、写候选、复核版本和验收报告。失败后按策略返工。只有验收通过才进入已启用的审查。一般工程审查拒绝转 `needs_review`，启用 `repairAfterReview` 时才自动送修。中断写入可能进入 `reconcile`，不会直接重发。
- `src/discovery.ts:discover`、`module-index.ts`、`dependencies.ts:includeImports` 处理工程范围。`project.ts:validateProject / planChecks / projectWorkspace / checkModules`、`edits.ts`、`project-check.mjs` 处理文件、用例、受控修改和验证。`development.ts:develop` 编排工程产物，`delivery.ts:inspectDelivery / deliver / recoverPatch` 处理复测与交付。
- `src/web-project.mjs:webProject` 为网页配置自己的适配器、工作区与验证器。`browser-check.mjs:checkSite` 检查可见性、运行错误、窄屏、约定交互等。通过冒烟测试不能证明所有交互正确。`document-workspace.mjs` 单独处理命名及排他新建，与 DSH 共用 `checked-directory.mjs`。
- `src/agent-handoff.mjs:createHandoff / advanceHandoff / runProject` 是独立的通用工程流程。模型审批与会话观察主要在 `dsh/weave.mjs`。相比 `DESIGN.md` 的薄插件构想，现有插件承担了相当多的编排、会话、存储和交互职责。`PLANS.md` 中的 C#、ASP.NET 和单一外部编排器不代表当前技术栈。

## 3. 从输入到结果

### 主路径：DSH 通用工程

1. `dsh/desktop/client.js` 读取草稿和四个选择值，按规划、编程、返工、审查的槽位顺序提交。用户显式选择通用工程，或由 `projectRoute` 根据文件和意图分流。新建 TXT/Markdown 可能走单文档路径。分流没有为用户计算最优模型。
2. `dsh/weave.mjs:apply` 注册命令和 `/agentweave/launch`，核对调用者、会话和工作目录。`desktop` 从目录匹配四个绑定，建立内存预览。启动调用 `planningRequest`，仅提交需求，解析步骤和验收目标，生成待批准消息。
3. 用户可编辑这条消息。批准时核对版本、会话、目录和路由，调用 `agent.model.select/current` 核对供应商及模型。`submitNative` 经 `sessionController.prompt` 入队。入队成功只说明 DSH 收到请求。
4. `dsh/weave.mjs:2355` 附近的 `execute` 通过 `session.readEvents`、请求 ID、回合号、助手来源和结束原因核对执行，收集报告和变更。写操作由原生工具执行，可能已经修改用户工程。此路径没有统一的补丁确认闸门。
5. `runProject` 用独立的只读生成请求审查。通过则结束，拒绝则将意见和批准文本交给返工模型，在当前会话继续，随后再次审查。最多两轮返工。输出不合法、会话变化或无法确认执行时中止。最终状态由卡片和 `journal` 展示。原生工具停止需另行核对。

### 对照路径：受控 JS/TS 工程

`dsh/worker.mjs:work` 核对目标与项目，建立 `inferenceAdapter`，调用 `develop → runFlow`。规划后按配置批准用例，模型返回文件或编辑数据，宿主生成候选并测试。失败断言进入返工，复测通过再审查。成功生成 `changes.patch`，应用前重新核对文件和测试。直接调用 `develop` 的可复现用例见第 8 节。此路径的验证证据比通用工程更强，但支持的工程和测试形态有限。

## 4. 上下文交接审计

判断接收方能看到什么，必须同时查领域入参和最终请求。保存到事件、存在于上个会话、随本次请求发送，是三种不同状态。

### DSH 通用工程

| 边界 | 明确传递 | 缺失或不可靠 |
|---|---|---|
| 用户 → 规划 | `planningRequest(task)` 发送原需求、格式约束，返回 steps、checks | 不读取工程，没有独立的预算、时限、约束及可信验收字段 |
| 规划 → 编程 | `handoffText` 校验 1–6 条步骤和 1–4 条目标，拼入原需求。实际提交用户批准的 `state.message` | `state.task` 仍在内存，但编辑消息可删掉目标或约束。没有按字段记录批准差异或防丢校验 |
| 编程 → 审查 | `runProject` 明确发送 `{request: state.message, evidence}`。累计每轮 `{report,diffs}`，报告取本轮最后一次助手文本，差异取成功工具结果的 `meta.diffs`，部分新文件从匹配的 write 参数补内容 | 不附完整对话、完整仓库或独立测试报告。无差异元数据的 shell 修改、删除、外部更改可能遗漏。助手声称测试通过不能作为独立验收 |
| 审查 → 返工 | 校验 `passed:boolean` 与非空且最长 2000 字符的 `feedback`，传最近意见和批准文本，要求限定范围 | 未显式携带累计证据、历次意见、未解决事项或文件版本。返工能否看到旧工具结果取决于 DSH 会话历史、截断和压缩策略 |
| 返工 → 复审 | 追加本轮报告和差异，再传同一批准文本 | 不单列上一轮审查问题及关闭状态。证据按轮累积，缺少内容指纹、完整性判定和上下文窗口管理 |

原生编程和返工复用会话，因此既可能丢失必要信息，也可能将无关历史暴露给另一个供应商。独立审查只看到显式输入。当前未测真实供应商的历史裁剪行为，无法断言某次切换必然遗忘了具体消息。

### 受控工程及网页

| 边界 | 核心持有与实际发送的差别 |
|---|---|
| 规划 | `core.ts:runFlow` 提供 task、criteria、token、files、context。工程 `inference.ts:inferenceAdapter` 发需求、允许文件、源文件和验收条件，交互模式还发送既有检查并请求示例。goal、token、files 等由适配器补回。通过结构检查不能证明模型自行记住这些字段 |
| 编程 | 核心给 `{plan}`。工程提示使用任务、步骤、当前源码和可写范围，交互模式追加批准用例。网页使用任务、步骤、动作及可用源码。快速模式或恢复路径未必有原计划步骤 |
| 测试失败 → 返工 | 核心给 criteria、failures、code、可选 reasons、diagnostics、reviewFeedback。工程完整重写模式主要使用基线源码及失败断言，交互或特定诊断分支补失败候选。紧凑编辑模式使用当前候选。返工入参没有完整 plan，任务依靠适配器闭包取回 |
| 审查 | 核心给 `{plan,snapshot,report}`。工程审查提示含任务、最终源码、计划和检查已通过的说明，交互时追加批准用例，未逐项发送完整 Report。网页审查提示含需求、实际动作及源码，不默认附截图或全部计划 |
| 审查拒绝 → 返工 | 网页启用 `repairAfterReview`，使用审查反馈、动作和源码。核心在事件中最多记录 300 字符的 reason，即时送修可用最多 2000 字符，按历史恢复时可能只剩已截短内容。受控 JS/TS 审查拒绝会阻断交付，不能套用网页策略 |
| 延续任务 | `feedback.ts:continueWork` 保留先前用例、种子和父运行，将反馈追加到任务文字。网页 `webProject` 也会拼接前次任务和新意见。两处均有 4000 字符限制。目标改变、约束冲突和决策依据没有独立版本 |

**最关键的丢失点**是批准版本、测试可信度、变更完整性和未完成事项。仅保存最后一次提示词或增加上下文窗口都无法补出从未采集的证据。

## 5. 状态、持久化与恢复

| 所在路径 | 保存内容 | 重启边界 |
|---|---|---|
| `src/runtime.ts:runtime` | Node SQLite 的 `runs.db` 保存运行 JSON 和模板，运行包含 spec、事件、时间、状态、owner 等 | 启动检查失效 PID，标为 reconcile 或 verification_error。`resume` 仅允许无 project、最后事件为 check、有版本，且状态为 verification_error、cancelled 或 needs_review 的记录，在新目录恢复可信模板。不能任意恢复模型会话 |
| `src/development.ts`、`dsh/worker.mjs` | `report.json`、按版本命名的源码快照、base、inputVersion、parent、批准后的 contractSha256、补丁与校验值。交互任务另有 tasks 下的合同 | `retryImplementation / reviewAgain / fixRegression / continueWork` 各有前置条件。`recoverPatch` 可核对既有候选。缺少贯穿文件、SQLite 和宿主的单一事务 |
| `src/web-project.mjs` | 运行报告、source.json、阶段源码、预览与发布文件。保留父运行与动作 | 可基于符合条件的旧候选继续或从审查意见返工。同一阶段文件名重复使用，不能当作每次尝试的完整档案 |
| DSH 宿主 | `journal` 写原生 command/run、command/done。工程与模型模板可存为 space-*、routes-* JSON。jobs、selections、documents、nativeWriters 等在内存 | `restore` 依赖会话与目录标记、UUID、已结束且 passed/needs_review 的报告，限定 web-app 或 work-*.json，目录匹配后恢复可用绑定。聊天历史可见不代表能继续断点 |
| 通用工程和单文档 | 通用工程的批准消息、运行状态、证据数组、读取游标和锁随进程存在。磁盘上可能已有文件，原生会话可留记录 | 没有与受控 Run 等价的完整恢复记录。重启后不能据此安全判断未知写入能否重发。运行时取消后续流程不保证原生工具已停止 |

## 6. 模型路由、Agent 与能力矩阵

`src/core.ts:resolve` 按 platform 和 binding 唯一匹配目录，展开 provider 与 model。未配置 repair 时核心可沿用 build，显式但失效的目标不会自动降级。DSH 通用工程要求四个槽位均可用，允许选同一模型。自动返工是控制流，选用哪个模型仍来自预设。

| 能力 | 状态 | 证据和范围 |
|---|---|---|
| 手动分阶段、同模型复用、模板和审批 | 已实现 | `Spec.routes`、`resolve`、`dsh/weave.mjs:catalog / inspectRoutes`、`test/dsh-routing.test.mjs` |
| 受控工程候选、复测、补丁及冲突保护 | 已实现 | `project.ts`、`delivery.ts`、`test/project.test.mjs`。限定支持的模块及用例 |
| 原生 DSH 四阶段、网页审查返工 | 已实现 | `runProject`、`webProject`、`test/review-repair.test.mjs`、`lab/sidebar.mjs`。实现路径不同，原生没有独立强制复测 |
| 模型调用及路由证据 | 部分实现 | `generate` 核对 DSH prepareCall 配置，核心允许 `dsh_prepared_call` 且无 observed。原生核对消息来源。两者都不能替代上游账单 |
| 上下文交接与重启恢复 | 部分实现 | 计划、快照、失败用例、审查反馈和父运行已有局部载体。缺统一版本、来源、完整性和冲突协议 |
| 资源限额与实验 | 部分实现 | `maxCalls` 统计有 target 的阶段事件，`outputLimits` 限定部分请求的输出。一次原生回合可有多次请求。两者均不能提供货币预算上限 |
| 跨平台执行 | 部分实现 | `src/acp.ts:exchange` 支持建会话、原始选项、核对当前值、提示、取消及条件关闭，权限请求走拒绝。已有 DSH/OpenCode 实验，尚无统一的异构 Agent 生命周期与交付协议 |
| 自动模型规划、能力与价格目录、预算重规划 | 未实现 | 没有由任务约束推导单模型或多模型分配的生产策略，没有完整价格来源、预留、结算和超预算审批机制 |
| 统一任务上下文、Codex 执行适配、跨 Agent 所有权与结果合并 | 未实现 | 当前核心没有这些契约。未发现可执行的 Codex 适配器，历史计划与开发工具名称不能作为接入证据 |

**供应商接入层次**　`probe.mjs` 只做目录与配置探测。`src/adapter.ts:simulation` 以子进程和本机回环服务模拟 ACP，按会话核对请求。`src/local.ts:localGenerate` 支持本地推理。`src/gateway.ts:projectModels / throughAgent` 视二进制是否存在提供 DSH、OpenCode 等入口，向隔离 ACP 会话发一次性票据，工程提示和推理由本地网关处理。不能据此推断两个 Agent 均在真实工程内自主读写。`docs/compatibility.md` 的真实宿主加模拟供应商属于历史验证。

**研究基线限制**　`experiment.ts` 的 A/B 是不同固定绑定的快速模式，C 为同绑定分阶段，D 沿用样例分工，使用模拟运行。组别与新路线图 A–E 不同，直接比较可能同时改变阶段数量、审查与返工机会。`src/report.ts:exportCsv` 提供导出，`src/usage.mjs:summarizeUsage` 只累加部分 evidence 类型，缺失用量可被零值掩盖。后续须分列阶段数、实际请求数、供应商报告用量、估算费用、可核实实付及缺失率。

## 7. 风险与多 Agent 扩展

| 优先级 | 高风险假设 | 后果与建议 |
|---|---|---|
| P0 | 重启时未见结果就可以再次提交 | 原生工具可能已写入。先持久化请求身份和预期基线，未知结果转核对，禁止自动重发 |
| P0 | 审查通过等于独立测试通过 | 工具差异和报告可能不完整。分开记录模型意见、宿主观察、验证器结果，缺证据显式标记 |
| P0 | 共享目录等于共享一致状态 | 内存锁不能跨进程协调 DSH 和 Codex。先单写者、明确交接时点、基线哈希及冲突拒绝，再考虑并行 |
| P1 | 模型名相同等于路由或能力一致 | 平台绑定不透明，权限、工具、上下文窗口和取消语义可能不同。保留原始绑定、平台实例、能力及证据等级 |
| P1 | 多传历史能解决所有交接问题 | 可能带出无关代码或敏感信息。按授权范围发送必要片段，文件引用需校验版本和接收方访问权限，禁存凭证、原始推理及完整对话 |
| P1 | 现有 Adapter 可直接接任何 Agent | `execute` 一次返回的形态难表达排队、交互审批、持续事件、未知结果与取消确认。核心还识别 DSH 特有回执。应逐步收敛接口 |

**建议的接口边界，均为后续方案**

保留现有 `Adapter` 作过渡。分出 ModelCatalog/ModelProvider 管模型能力、价格来源、请求和计量，ModelPlanner 输出候选分配及理由。AgentAdapter 声明工作区、工具权限、提交、查询、事件、取消、产物能力，每项可为不支持或未知。把宿主差异转换为统一回执，避免业务核心继续增加平台特判。ContextStore 管任务和尝试版本，ArtifactStore 管受限引用、摘要与访问，WorkspaceCoordinator 管写入权和基线，Verifier 保持独立。

Codex 接入前需单独核实本机可用且受支持的接口、鉴权、工作目录、审批、模型绑定可确认性、取消和结果获取方式。不能预设与 DSH 共用 ACP 或会话。先做 DSH 完成有界改动、释放写入权、第二平台在固定快照只读复核的串行演示。无法强制只读时拒绝该分配。两端都应有真实任务回执和同一产物版本，模拟第二端只用于协议测试。

## 8. 本轮验证与复现

| 命令 | 实际结果 | 证据边界 |
|---|---|---|
| `node --test` | Windows 普通用户环境 **138 通过，0 失败，0 跳过**，约 11.1 秒 | 首次受限环境发生 realpath、链接 EPERM 和回环 EACCES。经用户确认后在限制外重跑通过，未修改权限或断言 |
| `node node_modules/typescript/bin/tsc --noEmit` | 退出码 0 | 类型检查不覆盖所有运行时消息形状 |
| `node demo.mjs` | passed，首次暂停计分错误，返工后正确 | 固定样例，仅两条计分规则 |
| `node probe.mjs mock` | 列出两个模拟选项，未提交任务 | 没有验证真实模型推理或实付 |

未重跑 Linux、GitHub Actions、真实 DSH/Edge、真实 OpenCode、本地权重或付费 API，也没有执行 Codex 协作。未测代码覆盖率百分比。默认测试不包含所有 lab 场景。

### 推荐固定基线 B0

在已安装仓库依赖、Node 24.22.3 和 Git 的环境运行以下命令。该用例已包含在本轮全量测试中。

```sh
node --test --test-name-pattern="multi-file planning, failed test, repair, review, portable patch" test/project.test.mjs
```

1. 输入来自 `test/project.test.mjs:setup` 的 `implement multiplication`。只读 rate.js，可写 calculate.js 和 index.js。固定验收为 calculate(4) 返回 12。使用 fixture 生成器，不需要模型密钥。
2. 要求依次调用 planner、developer、fixer、reviewer。开发提示收到计划标记 `share-rate-identifier`。首版失败为 `multiply positive values / mismatch`，返工提示含失败项，复测通过后才审查。不得泄漏测试目录里的私密标记。
3. 要求最终 passed，候选补丁包含新增文件且通过 Git 检查，预览不修改原文件，变更验收条件时阻止写入，正式应用后拒绝重复应用。保留此用例作为未来上下文迁移的行为对照。

**覆盖与缺口**　`engine`、`app` 覆盖状态机、审批、故障和 SQLite，`project`、`feedback`、`edits`、`async-module`、`directory` 覆盖作用域、补丁与文件边界。五个 `dsh-*` 测试文件覆盖适配、面板、模型错误和会话。`browser-app`、`web-retry`、`review-repair`、`workspace-tools`、`replay`、`starter` 分别补充网页、返工、原生交接和回放。尚无统一的跨模型必传字段断言、跨进程崩溃恢复矩阵、预算决策对照、跨 Agent 写锁及 Codex 真实端到端验收。

## 9. Phase 1 提案，待确认

优先用 B0 受控工程建立可验证的上下文，再接入最容易丢失状态的 DSH 通用工程。保持旧任务和手动模型配置可用。本轮没有创建以下接口或更改运行行为。

| 顺序 | 建议交付 | 验收条件 |
|---|---|---|
| 1A 数据契约 | 先写 `docs/task-context-v1.md`，再增加平台无关的 TaskContextV1、ContextDelta、HandoffV1 和运行时校验。区分 taskId、runId、attemptId、schemaVersion、revision | 可序列化往返，拒绝未知版本、缺失目标、非法状态。原需求不可静默改写，批准版本单独保存 |
| 1B 交接与合并 | 纯函数按接收阶段构建包。保留原目标、批准验收、关键约束、决策、完成与待办、相关产物哈希、验证结论、开放审查问题、下一动作。每项记录来源、时间及证据类型 | 两个以上不同绑定、空会话下仍能继续。用 baseRevision 检测冲突，模型建议不能覆盖已确认事实。缺关键产物时在提交前停止 |
| 1C 受控工程试接 | 从 `runFlow` 与 `inferenceAdapter` 的边界开始，以兼容转换生成原请求。对比核心包和最终生成请求，串起 B0 及一次审查拒绝的独立夹具 | 阶段顺序、手动绑定、权限和验收不变。断言接收方实际获得任务、约束、失败证据、待办与版本。缺失率以必传字段为分母逐次记录 |
| 1D 检查点与恢复 | 在现有存储旁增加带版本的检查点，记录提交前意图、请求回执、产物确认、验收与交接结果。只读兼容旧记录，不把推断值标为已确认 | 模拟提交前、提交后未回执、写后未保存、恢复时文件已变。未知写入一律待核对，重复事件幂等，旧记录不自动重放 |
| 1E 通用工程与演示 | 将批准消息、DSH 回合证据和审查意见映射到同一契约。明确无工具差异、无独立测试及取消未确认的状态，输出上下文完整性报告 | 清空会话历史后仍可从授权包恢复目标与下一步。必传项全部保留或明确阻断，未授权字段零外发，未知写入零重复提交。模拟和真实宿主演示分栏 |

建议先确认 **1A–1B 的字段与冲突规则**，再接生产调用。预算、截止时间、质量偏好先作为可选约束保存，不在此阶段实现选模、定价或摘要。Phase 2 再做可解释的预算规划和单 Agent MVP，Phase 3 验证 DSH + Codex 串行交接，之后按新实验分组进行测量。
