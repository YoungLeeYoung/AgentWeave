# Phase 2A · 模型能力、价格和用量

本页说明目录与用量层。后续可选的自动分配入口见 [Phase 2B](phase-2b-planning.md)。

## 接入边界

[model-catalog.ts](../src/model-catalog.ts) 给现有 Target 增加旁路元数据。四个原始值 platform、provider、model、binding 必须完全匹配，大小写敏感。相同模型名、不同平台或不同供应商各自独立。原始绑定不改写。未提供资料时 profile 为 null。目录不能注册新模型、改变手动分工、切换平台或授予工具权限。

- 本机控制台使用 `node server.ts --catalog my-models.json`。后面可继续传工程配置文件路径。省略参数沿用旧行为。只加载启动时明确提供的本地 JSON，修改后重新启动。
- 宿主可调用 `runtime(root, profiles)`、`app.describeModels(adapter.catalog())`、`app.usage(runId)`。已有 runtime(root) 调用继续有效。直接调用 runFlow 时可传入 Store.catalog。网页工程 webProject 的宿主参数支持 profiles。DSH 桌面端没有自动导入本机控制台的价格。
- [route-evidence.ts](../src/route-evidence.ts) 统一执行与统计的路由回执判定。[model-usage.ts](../src/model-usage.ts) 根据运行事件生成报告，不依赖平台通信协议。现有 src/usage.mjs 保留给离线回放样例，控制台不再手动追加 DSH 次数。
- [例子](../examples/model-catalog.json) 只有虚构数据。请在受信目录中配置，不放入密钥、会话信息、私有提示词或未经授权的内容。目录元数据可在本机控制台看到，价格来源随阶段事件保存。

## 元数据约定

| 字段 | 语义 |
| --- | --- |
| target | 必填，精确的四项标识 |
| source | 必填，kind 和 updatedAtMs。kind 取 manual、provider、measured 或 inferred。测量或推断必须给出 method 与 0 到 1 的 confidence |
| capabilities | 可选，无重复的任务标签。由资料提供者负责其含义，不生成能力分数 |
| contextWindow、maxOutputTokens | 可选，正整数。两者都有时输出上限不得大于窗口 |
| toolCalling、configured、available | 可选布尔值。缺省表示未知，不能推断宿主当前拥有工具或模型可用 |
| price | 可选，独立 source、三位大写币种、inputPerMillion、outputPerMillion、validUntilMs。单价是十进制字符串，最多六位小数 |

时间使用 Unix 毫秒。拒绝重复身份、未知配置字段和格式错误的价格。能力与可用性是带时间的资料，实时路由仍由宿主目录和回执确认。资料来源标签由配置者声明，不提供签名认证。

## 金额与用量

单次估算等于（输入 Token × 每百万输入单价 + 输出 Token × 每百万输出单价）÷ 1000000。使用整数进行运算，最小单位为 10⁻¹² 个货币单位，结果以十进制字符串输出。priceUsage 可对调用方提供的预计或已报告 Token 计算参考金额。报价有效区间为 source.updatedAtMs ≤ 阶段开始时间 < validUntilMs。runFlow 在派发前复制当时的报价，重启读取旧记录时不套用新价格。

每个有目标的模型尝试在运行事件中只统计一次。模型响应和本地 ACP 网关推理需要回执及一致的模型观测。网关内部请求单独统计。DSH 已准备调用须核对供应商和模型选择回执，仅计入 preparedRequests。仅配置确认、路由冲突或模拟估算不能用作实际推理证据。已返回用量但内容格式错误仍计入。已知的输入预算前置阻断不计请求。崩溃前未留下回执时不能还原消耗。

- stages、models、totals 分别表示阶段、完整目标和本次运行。knownInput、knownOutput 是已知部分，全部未知时为 null。missingInput、missingOutput 标记缺失数。旧控制台兼容字段 usage 保留数字，判断完整性应读 usageTotals。
- estimatedByCurrency 仅按币种汇总可估算部分，unpriced 标记缺失数。unknown_price 表示无报价，inactive_price 表示不在报价有效期，incomplete_usage 表示 Token 不全，unverified 表示证据不足。没有自动换汇。
- 阶段 CSV 原列保持原顺序，末尾追加 price_status、estimated_currency、estimated_amount。estimate_virtual 是模拟单位。未接入供应商结算凭据，billed 为 null，actual 保持 unknown。未对缓存、阶梯、税费或订阅折扣单独计价。
- 控制台仅展示运行记录覆盖的推理。原生 DSH 工具回合不自动提供完整用量。此阶段不分配模型、不做预算硬拦截或重规划。

## 验证

```sh
node --test test/model-catalog.test.mjs test/project.test.mjs
node --test
```

覆盖身份隔离、来源和价格校验、过期边界、精确小额费用、币种分组、回执异常、DSH 选择、旧记录、CSV、错误输出和 SQLite 重启后的价格复算。使用本地模拟数据，未核对真实账单。
