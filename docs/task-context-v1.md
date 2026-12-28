# 统一任务上下文与跨模型交接 v1

## Phase 1C.1 一致性约定

本次采用 v1 的可选字段扩展。原有 `createTask / parseTask / applyDelta / buildHandoff / verifyHandoff` 入口保留。新读端兼容符合当前安全规则的旧上下文，旧读端严格拒绝未知字段，跨版本通信需要升级读端。已经生成的旧交接包需要用可信上下文重新生成。

### 权威版本与更新

1. `createTask` 按解析器的固定字段顺序对初始任务计算 SHA-256。每个事件的 eventId 由前一摘要、revision、commandId、source 和 change 计算。当前 headHash 是最后的事件摘要，空历史时等于初始摘要。修改原需求、约束或历史但没有同步更改摘要会被拒绝。
2. `parseTask(value, expectedHead)` 重放校验，可传独立保存的可信摘要来检测回滚。无摘要且全部事件无 commandId 和 eventId 的历史按旧 v1 复制导入，补齐确定性的 legacy 编号与摘要。部分缺失、重复操作编号、非法转换会被拒绝。首次导入需可信来源。摘要没有密钥，无法单独证明发送者身份，也不能阻止攻击者重建整条历史。不要用包自带摘要作为可信锚点。
3. `applyDelta` 是纯计算，允许生成独立候选。受控工程在每次 runFlow 内只创建一个 `createContextHead`，由宿主持有并共享。读者得到副本。提交必须携带 commandId、baseRevision、baseHash，只有匹配当前任务、运行、版本号和内容摘要的更新才能推进。相同命令重复投递须复用同一来源（含时间）、基线与载荷，返回当前快照，不追加事件。重复使用编号提交不同操作会报 command_conflict。
4. 检查与更新在同一个同步调用中完成。相同版本竞争只有一个成功，相同版本号不同内容也会冲突。失败方需要重新读取并处理差异。独立 head、不同进程和实际工程文件不受这项内存约束保护。受控工程的持久化事务、writeIntent 事件与崩溃恢复见 [Phase 1D](phase-1d-persistence.md)。

### 身份与状态

| 标识 | 责任 |
|---|---|
| taskId / runId | 逻辑任务与本次工作流。可由 TaskDefinition.taskId 显式关联，缺省 taskId 为带 task: 前缀的运行编号，不推断历史任务归属 |
| ModelRef | provider、model、binding。原有 target 仍保留 platform 和路由绑定 |
| AgentRef | platformId、agentId、instanceId。来自可信宿主的 agentFor 回调，无实例信息时为 null。不能根据模型名或路由平台假设存在一个 Agent |
| attemptId / executionId | 尝试与实际本地执行编号。每个模型阶段调用生成独立 executionId。关联事件不能跨阶段、替换 Agent 实例或模型。执行编号不代表外部平台已接收请求 |
| commandId / eventId | 操作去重与事件链身份。commandId 是上下文提交编号，不是外部 API 的幂等保证 |

模型返回内容不能指定事件来源。角色由可信编排器在本地注入，commit 仅供可信宿主使用。尚无远程身份认证。运行状态与尝试状态分别记录，progress 完成后禁止追加事件或再次交接，工作项完成后也不能重新开启。新的工作应建立新的运行或工作项。

| 尝试当前状态 | 允许后继 |
|---|---|
| 未开始 | running |
| running | succeeded、failed、cancelled、unknown |
| unknown | reconciling |
| reconciling | succeeded、failed、cancelled、unknown |
| succeeded、failed、cancelled | 无，重试必须使用新编号 |

同一 head 上未结算的尝试会阻止另一次执行。未知结果不能直接重试或标为完成。当前受控流程保守地把未核实的取消和需核对的执行记为 unknown。协议定义了核对转换，不会自动执行恢复。审查模型正常返回修改意见时可记为执行成功，任务仍需返工。

### 审批与证据

审批基线 baseline 通过重放至批准事件的 requiredInputs 构建，保留当时的 id 和摘要。编程必须匹配该版本。后续交付变化须由宿主在运行中的编程或返工尝试记录 parentSha256，连接到直接前版，并在交接前确认对应尝试成功。未知替换、跳过中间版本、使用失败尝试的变化会被拒绝。旧记录没有后继来源证据时不能自动把改动认定为合法。

受控工程通过 `project.ts:contractHash` 对工程目录、读写范围、完整测试定义和任务取摘要，保存到批准或合同的 checksDigest。交接和模型请求之前重新核对。相同名称但期望值已改的用例不能沿用旧合同。重新批准后，早于批准的测试不会继续作为有效证据。

开放审查意见与目标版本、授权修订均一致时标为 open。过期意见标为 needs_recheck，保留原引用供复审，不能单独触发返工。只有当前 open 或当前版本的独立测试失败可以构成返工依据。版本一致性仅覆盖声明的授权产物，文件实际访问和来源认证仍由宿主负责。

Phase 1A 和 1B 定义任务事实、变更和交接包。Phase 1C 在受控工程中使用该协议，详见[运行时映射与实测](phase-1c-handoff.md)。宿主控制审批、文件授权与执行，协议本身不调用模型、不读写磁盘、不调度阶段。现有 Run、Spec、DSH 会话及历史报告格式保持原样。

## 设计决定

1. 保留用户原文、原始验收和约束。另存计划与用户批准的版本，不能用改写后的提示词替换原文。批准内容与原需求有语义冲突时由人核对。
2. 每次更新只追加一个有来源的事件。用任务、运行和基准修订号检测错投或过期。调用方单独提供来源，不能从模型 JSON 接受权限声明。
3. 从上下文生成面向下一阶段的独立数据包。显式列出必须交付的产物和已授权可用的版本。只交付引用与摘要，缺失或版本不符时停止。
4. 区分模型建议、用户批准、宿主观察和独立验证。审查意见不能覆盖测试失败。历史留在上下文中，接收方无需共享会话。

## Phase 1A · 数据契约

实现见 [src/task-context.ts](../src/task-context.ts)。TypeScript 类型从运行时解析器推导。对象仅接收声明过的字段，列表和对象在解析时复制。只接受 v1。输入应是普通 JSON，使用非空字符串、非负安全整数和毫秒时间戳，未知可空值显式写为 null。缺失字段、未知字段和非法枚举会被拒绝。

| 类型或字段 | 语义 |
|---|---|
| TaskContextV1 | 单次运行的规范记录。taskId 标识用户任务，runId 标识本次执行，schemaVersion 固定为 1，revision 从 0 开始。一个 taskId 可供后续不同运行关联 |
| originalRequest、acceptance、origin | 用户需求原文、初始验收条件和录入者及时间。尚未明确初始用例时可传空列表。计划和批准均要求非空检查项 |
| constraints | budget 使用 currency 和最小货币单位整数 amountMinor，deadlineMs 为绝对时间，preference 为 quality、balanced、cost、speed 或 null。requirements 保存技术和范围约束。协议只保留这些值 |
| ContextDelta | schemaVersion、taskId、runId、baseRevision 和单一 change。没有任意字段覆盖或删除操作 |
| Provenance | 每条事件的 kind、actorId、atMs、stage、attemptId、target。target 分开表示 platform、provider、model、binding。模型事件必须提供目标，其他来源可为 null。目标描述不证明实际供应商收到了请求 |
| ArtifactRef | 不透明 id 和 64 位小写十六进制 sha256。摘要由宿主记录。实际文件访问见 [Phase 1D.1](phase-1d1-artifacts.md) |

### 更新与权限

`createTask` 创建空历史。`parseTask` 接收已解析的 JSON 值，重放检查每条事件、连续修订号、来源权限和关联关系。`applyDelta(context, delta, producer)` 返回新副本。拒绝错投的 taskId/runId、过期 baseRevision、伪造的来源字段。发生冲突时由调用方重新读取权威版本，核对后再提交，不能盲目改版本重试。

| 变更 | 允许来源 | 投影与冲突处理 |
|---|---|---|
| plan、approval | 规划阶段的模型或用户提案，已有步骤可由宿主导入，仅用户可批准 | 保留 steps 和 checks。批准显式指向最新 planRevision，附 instructions、批准 checks 及 requiredInputs。换计划后需重新批准 |
| contract | 仅可信宿主 | fixed 表示已有固定用例的工程合同，绑定最新计划。review-only 仅用于缺少计划的已验证快照复审，planRevision 为空。两者都不冒充人工批准，不能覆盖已有用户批准 |
| decision、suggestion | 决策由用户或宿主记录，用户和模型可以建议 | 决策附理由，全部保留。建议不自动升级，不进入默认交接包 |
| progress、work | 当前进度由宿主记录，工作项由用户或宿主记录 | 进度取最新事件的状态、说明及来源阶段。工作项按 id 保留最新 pending、active、blocked、completed。禁止替换描述或改写已完成项，新增工作须用新 id |
| artifact | 宿主 | 按 id 记录版本及变更摘要。新版本不删除旧记录 |
| test | check 阶段的独立验证器 | checkId 唯一标识同一验收项，重测以最新记录为准。不同用例或配置用不同 id。command 仅为证据，禁止作为执行指令。error 表示环境问题，不单独触发代码返工 |
| review、resolve | review 阶段的模型或用户审查，用户或宿主显式关闭 | changes_requested 形成开放问题，按 reviewRevision 和理由关闭。accepted 不会清除历史问题或覆盖失败测试。关闭已关闭或不存在的问题会被拒绝 |

测试和审查引用的每个产物都必须匹配记录时的最新版本。未发现产物一致性证据时，调用方不得伪造验证结果。事件顺序以 revision 为准，不依赖不同机器时钟。

## Phase 1B · 交接边界

`buildHandoff(context, request, available)` 接收可信的目标要求和接收方获准使用的产物清单。request 指定 stage、attemptId、target、nextAction 和 required。清单、请求、上下文三者的 id 与摘要必须一致，重复 id、缺失或版本错误立即阻断。清单里多余的产物不会进入包。

每个 HandoffV1 都保留身份、版本、原需求、验收、约束、来源、目标、计划与批准记录、决策、进度、工作项以及选定产物。没有进度或批准时相应字段为 null。未附历史事件全集、私有推理或完整对话。交付物正文仍需通过已授权的独立通道取得。

| 接收阶段 | 条件和用途 |
|---|---|
| plan | 可从零修订开始。重新规划可读取既有计划和批准记录，需比较版本。此包不带审查问题，不能替代返工包 |
| build | 要求最新计划有用户批准或固定工程合同，包含指定的全部输入 id。新建项目可无既有文件 |
| review | 也允许 review-only 合同，至少有一个产物。由调用方指定完整候选范围。仅附所有引用均匹配选定版本的最新测试。空测试列表表示无可传递的验证证据 |
| repair | 同审查条件，另需存在开放审查问题或当前有效的失败断言。旧版本的开放问题保留原引用供复核，不会自动认定已修复 |

所有非规划包必须覆盖开放问题涉及的产物 id。批准输入指定逻辑 id，具体交付版本由本次请求与可用清单共同核对。没有部署自动推断相关文件的策略。宿主仍需判断范围、验证真实文件、审核摘要中的敏感内容，并对缺少关键输入的情况拒绝交付。

`verifyHandoff(value, context, request, available)` 用可信快照和独立的目标要求重新生成预期包，逐字段比较 JSON 往返后的对象。原需求缺失、额外字段、错误绑定、旧修订或产物变更都会失败。校验在可信编排侧完成，接收模型只需读取交接包。不能用待验包自身反推权威请求。这里不提供签名、来源认证或防篡改存储。

### 最小调用示例

```ts
import { createTask, buildHandoff, verifyHandoff } from '../src/task-context.ts'

const context = createTask({
  schemaVersion: 1, taskId: 't1', runId: 'r1',
  origin: { userId: 'u1', atMs: 1000 },
  originalRequest: '实现乘法并保留已有导出',
  acceptance: ['calculate(4) 等于 12'],
  constraints: { budget: null, deadlineMs: null, preference: null, requirements: ['只改指定模块'] }
})
const request = {
  stage: 'plan' as const, attemptId: 'p1', nextAction: '给出步骤与验收项', required: [],
  target: { platform: 'fixture', provider: 'a', model: 'planner', binding: 'slot-1' }
}
const wire = JSON.stringify(buildHandoff(context, request, []))
const checked = verifyHandoff(JSON.parse(wire), context, request, [])
```

### 验证与限制

运行 `node --test test/task-context.test.mjs`。完整例子见 [协议测试](../test/task-context.test.mjs)。它只使用内存数据和不同的模拟绑定，经过 JSON 序列化传递给规划、编程、审查、返工和复审。覆盖字段保留、版本冲突、越权、非授权产物过滤、旧验证失效、重复验证和交接内容篡改。没有发起真实推理。

解析器校验结构和关联，不能判断自然语言的语义冲突或验证操作者身份。历史按事件重验，适用于短任务。未实现大规模日志索引、内容摘要或 token 预算。多个写者应通过同一个受信任的 head 提交，跨进程仍需要未来持久层实施条件写入。

受控工程的兼容映射由 `src/flow-context.ts` 实现。既有快速模式和 DSH 原生通用工程没有启用这个映射。尚未实现上下文持久化或崩溃恢复。

