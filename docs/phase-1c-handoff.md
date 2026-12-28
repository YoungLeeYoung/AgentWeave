# Phase 1C · 受控工程的跨模型交接

模型实际收到的上下文筛选、证据摘要和可选输入上限见 [Phase 1E](phase-1e-context-window.md)。

后续更新见 [Phase 1D](phase-1d-persistence.md)。下文的内存模式仍用于未注入存储的调用方，受控工程运行时已接入 SQLite。

## Phase 1C.1 增量验证

在 Windows、Node.js 24.22.3 上执行 `node --test`，156 项通过，0 失败，0 跳过。协议专项 15 项通过。以下五项回归在加固前均可复现，修复后通过。

| 原始问题 | 回归断言 |
|---|---|
| 相同版本产生两个后继 | 同一 head 的两个提交只有一次成功，另一个报版本冲突。同编号重投不重复追加，同版本号的其他分支被拒绝 |
| 原始需求可被改写 | 篡改目标、约束、历史内容或来源后解析失败，可信摘要可检测回滚 |
| 已完成状态被重新激活 | 新尝试也不能重开已完成的进度，未知尝试必须先进入核对 |
| 审批后外部替换基线 | 同 ID 不同内容且无合法后继证据时拒绝交接。受控六次 HTTP 调用覆盖合法的编程与返工后继 |
| 过期意见可单独触发返工 | 原版本问题在新版本标记 needs_recheck，不能单独授权返工 |

另覆盖旧 v1 复制导入、执行者与模型独立绑定、相同用例名但期望值改变、重新批准后测试失效。HTTP 夹具验证六个执行编号互不相同，且超过 2000 字符的反馈完整到达返工与复审请求。测试使用模拟供应商与模拟实例标识，不证明已实现跨平台协作。协议和边界详见[一致性约定](task-context-v1.md)。

[协议定义](task-context-v1.md) · [审计基线 B0](current-state-audit.md)

## 范围

受控 JS/TS 工程通过 `develop → runFlow → inferenceAdapter → Generate` 传递 v1 上下文。DSH worker 使用该适配器的工程任务也走这条路径。独立网页适配器、模拟计分流程、单文档入口和 DSH 原生通用工程保持原流程。没有新增模型调用、审批步骤、存储格式或断点恢复逻辑。

```mermaid
sequenceDiagram
  participant F as runFlow
  participant C as createFlowContext
  participant A as inferenceAdapter
  participant M as Generate / 模型端点
  F->>C: 任务、验收、工作区版本
  loop 每个已选模型阶段
    F->>C: 接收阶段、目标、当前版本
    C-->>F: HandoffV1 和本地校验函数
    F->>A: 复制后的输入及交接包
    A->>C: 用独立的目标要求核对交接包
    A->>A: 校验路由、任务、验收、文件范围及源码摘要
    A->>M: 阶段指令、授权源码、交接数据
    M-->>F: 经适配器解析的响应和回执
    F->>C: 根据执行结果记录计划、批准、变更、测试或审查
  end
```

## 调用约定

- [core.ts](../src/core.ts) 的 `Adapter.handoffVersion` 是可选能力。只有显式声明版本 1 才创建上下文。传统适配器仍收到原输入。阶段路由、调用次数上限、审批判断、验收顺序、审查重试策略和文件写入仍由既有流程决定。
- [flow-context.ts](../src/flow-context.ts) 为一次运行创建一个内存上下文。Phase 1C.1 起使用共享内存提交入口，taskId 优先取 TaskDefinition.taskId，否则使用 task: 加运行编号，用户身份未知记为 unspecified。每次调用用阶段和事件序号区分尝试。既有 Run 的 parent 不等于可恢复的跨运行上下文。
- `TaskDefinition.constraints` 可由可信调用方传入。空缺时金额、截止时间、偏好均为 null，技术约束列表为空。实际读写范围始终从受控 Project 提取。这里不新增预算控制或用户配置入口。
- `prepare` 使用已记录的工作区版本和重新取得的快照版本建立交接。输入包可序列化，校验函数仅在当前进程内传递。适配器包装器应透传第六个实参 verify。不能只转发前五项。直接绕过 runFlow 调用该适配器且缺少校验函数会被拒绝。
- [inference.ts](../src/inference.ts) 以 `verifyHandoff` 返回的权威副本生成数据。对照本次目标、原始需求、有效验收名称和 `hashFiles(sources)`，拒绝范围外文件与缺少的只读输入。摘要覆盖整个授权文件映射，非整个仓库。摘要不能替代落盘冲突检查。
- 验证失败时不调用 Generate。核心可在阶段事件中记录 handoff_mismatch 或 artifact_conflict。沿用原有写阶段的保守结果分类，因此出现 reconcile 本身不能证明已执行写入，应结合回执和实际文件核对。

## 模型可见内容

提示由输出格式指令、阶段专项信息、一次授权源码 JSON 和一条交接 JSON 组成。模型无需共享上个阶段的会话。交接 JSON 是 HandoffV1 的投影，不把内部目标绑定、操作者身份、运行编号或完整事件历史直接发给模型。模型路由由请求参数选择。源码及审查文字属于数据，不能用作宿主命令。

| 阶段 | 传递的事实与证据 |
|---|---|
| plan | 原需求、初始验收名称、约束、范围、当前源码和下一动作。交互工程提供已有用例，允许提出新用例 |
| build | 已验证步骤、有效验收、审批来源、初始源码与版本。交互工程同步用户修改后的用例。原始 acceptance 和当前 checks 分开 |
| repair | 当前失败候选、计划、失败项、原因和可用诊断，或未解决的审查意见和其原版本引用。完整重写与局部编辑均基于本次候选，不依赖前一模型的内存 |
| review | 当前候选、通过的验证结果、原需求、有效验收及仍需核对的问题。新版本的测试不继承旧版本结论。带原引用的开放问题用于复核 |
| 仅复审 | 既有 reviewAgain 路径复测通过后只请求一次审查。未传入原计划时 plan 为 null，授权标记为 review-only，不能据此启动编程或返工 |

**授权区分**　用户审批通过后才生成 user 记录。既有无需人工审批的固定工程使用 fixed，来自宿主合同。规划中的授权为空。恢复的已知步骤由宿主记录。固定工程保留验收名称和失败时的必要断言，未将全部隐藏测试输入作为通用上下文外发。现有交互工程仍会发送批准的完整用例。

**信息边界**　Phase 1C.1 起受控工程的 v1 交接包保留完整的非空审查意见。运行事件的简短理由和其他工作流仍沿用原长度限制。测试按本轮验收整体记录，缺少独立命令时不构造命令。模型投影支持 decisions 和 work，但旧工程没有结构化决策与工作项来源，默认空数组。不能凭空还原旧会话。受控 JS/TS 默认仍将审查拒绝转人工，自动审查返工只在启用相应策略的测试夹具中验证。

## 可复现验证

在仓库根目录、Node.js 24.22.3 和已有依赖下运行。HTTP 用例使用本机随机端口与模拟响应，无需真实密钥。

```sh
node --test test/task-context.test.mjs test/project.test.mjs test/feedback.test.mjs
node --test
node node_modules/typescript/bin/tsc --noEmit
node demo.mjs
node probe.mjs mock
```

### 接收侧完整性

[test/project.test.mjs](../test/project.test.mjs) 的 `HTTP recipients get scoped goal, approved checks, current evidence and review feedback` 使用 B0 的真实临时工程、受控验证器、四个模型绑定和 `src/local.ts:chat`。服务端记录收到的请求体。每次只有 system 和 user 两条消息。使用动态生成的计划标记与审查意见，防止固定提示词碰巧满足断言。

| 请求 | 目的模型 | 观察到的版本和证据 | 整包核对 |
|---|---|---|---|
| 1 规划 | planner | 初始源码，未批准，无计划 | 通过 |
| 2 编程 | developer | 初始源码，动态计划和用户批准 | 通过 |
| 3 返工 | fixer | 首版，multiply positive values 失败，原因 mismatch | 通过 |
| 4 审查 | reviewer | 修复版，验收通过 | 通过 |
| 5 返工 | fixer | 同一修复版，审查拒绝意见和版本引用 | 通过 |
| 6 复审 | reviewer | 新版，重新验收通过，保留待核对的旧意见及原引用 | 通过 |

以每次请求的目标模型、阶段、原需求、约束、初始验收、有效验收、授权类型、计划、下一动作、范围、源码映射、产物摘要、测试结果和审查意见为 14 组必检项。空值按该阶段预期判断。六次请求共 84 组，缺失或不符 0 组。另核对版本号、进度、决策与工作项投影。该比例仅反映此确定性夹具的字段传递，不能外推为模型理解率或真实任务成功率。

### 其他回归与限制

- 原 B0 测试继续检查固定合同、补丁、冲突拒绝与写入结果。独立负例替换包内验收或篡改编程源码，断言只有规划请求到达生成器，没有生成候选。
- [test/feedback.test.mjs](../test/feedback.test.mjs) 验证审批时改名后的用例在编程、返工、审查提示中保持一致，TypeScript 诊断可到达返工模型。仅复审恢复不重新规划。
- [test/task-context.test.mjs](../test/task-context.test.mjs) 验证模型不能签发宿主合同，review-only 不能批准写阶段。
- Windows Phase 1C 初始全量测试 147 通过，0 失败、0 跳过。软件只验证至本地 HTTP 模拟端点。未验证 Linux、付费供应商上下文裁剪、模型的语义遵循或真实 DSH 桌面会话。没有写入任何专用上下文检查点。
