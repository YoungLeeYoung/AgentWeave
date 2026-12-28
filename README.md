# AgentWeave

AgentWeave 让你为规划、编程、审查和返工分别选择执行平台、供应商和模型。默认手动分工。受控 JS/TS 工程也可以按预算生成单模型或多模型方案，经批准后执行。工程流程支持独立验收、跨模型上下文交接、SQLite 检查点和补丁交付。DSH 通用工程沿用原生工具与审批。

## 当前进度

| 能力 | 使用说明 |
| --- | --- |
| Phase 1 · 跨模型交接 | [完整性验收报告](docs/phase-1-integrity.md) · [阶段输入预算](docs/phase-1e-context-window.md) |
| 检查点与安全恢复 | [中断后查看状态和复验](docs/phase-1d-persistence.md) · [产物读取边界](docs/phase-1d1-artifacts.md) |
| Phase 2A · 模型与费用 | [目录字段、价格有效期、用量与估算](docs/phase-2a-models.md) |
| Phase 2B · 预算内分配 | [规划规则、审批、执行保护与测试](docs/phase-2b-planning.md) |

**首次使用**可直接跳到[快速开始](#快速开始)。只想离线验证可运行 `node --test test/model-catalog.test.mjs test/task-context.test.mjs`，不需要 API 密钥。

### 查看模型能力和费用

1. 默认运行 `node server.ts`，打开 [本机控制台](http://127.0.0.1:4173/)。未配置价格仍可使用已有模型，费用显示未知。
2. 可选配置见 [目录样例](examples/model-catalog.json)。样例使用虚构模型和已过期价格。复制到本地后，按实际绑定、能力来源、价格和有效期填写，不要放入密钥。用 `node server.ts --catalog my-models.json` 载入。该参数只作用于这次控制台进程，不会修改 DSH 配置。
3. 在工程模型选择表查看能力和参考单价。运行后在统计页查看输入和输出 Token、按币种汇总的估算及缺失标记，或导出阶段 CSV。实付需要供应商账单。DSH 路由、模型响应和网关请求分别统计。

### 按预算生成模型方案

先在仓库根目录运行 `node scripts/plan-demo.ts`。演示使用 invoice 工程和虚构价格，不调用模型。对比同一预算下不同方案的阶段分配、预计 Token 和费用。

在本机控制台使用自动分配时，请按以下步骤操作。

1. 为已安装的工程模型填写有效目录。目标的 platform、provider、model、binding 必须与本机目录一致。运行 `node --input-type=module -e "import {projectModels} from './src/gateway.ts'; console.table(projectModels())"` 查看绑定。
2. 按实际资料填写 configured、available、contextWindow、maxOutputTokens、能力和有效价格。阶段标签依次为 `plan`、`code`、`repair`、`review`。只有确实具备的能力才应标注。未知价格不会当作免费。
3. 启动 `node server.ts --catalog my-models.json`，在「工程开发 → 模型协作」选择「按预算生成方案」。输入币种、预算，选择单模型或自动多模型，再点击「预览分配」。
4. 核对绑定、单价、预计用量及返工预留。点击「批准分配并开始规划」才会调用规划模型。开发计划仍要单独批准。统计页和运行时间线可查看用量折算。

预算按目录单价和预计 Token 计算，无法保证供应商最终账单。资料不足、报价失效或剩余预算不足时停止。不会自动换模型或改用手动路线。当前自动入口仅覆盖本机控制台已登记的受控工程，DSH 原生通用工程继续使用手动配置。

<details>
<summary>历史版本与 DSH 功能变更</summary>

**0.20.0** DSH 通用工程支持四个独立模型。批准后自动编程、只读审查，按需返工并复审，最多两轮返工。请在运行期间保持 DSH 打开。

**0.19.1** 「通用工程」独立选择规划和编程模型。批准后核对 DSH 当前会话的编程模型绑定，失败时停止提交。

**0.19.0** 「通用工程」由规划模型整理需求，审批后通过宿主原生工具开发。新文档支持按主题命名、重名建议和确认前改名。

**0.18.0** DSH 支持原生会话记录、回车提交和重启后续改。当前工程可以从空目录创建 TXT 或 Markdown 文档，其他任务可明确交给 DSH 原生工具。[操作说明](dsh/README.md)

**0.17.0** DSH 对话输入框上方可直接审批、查看进度和结果、继续开发。JS/TS 工程支持查看差异、复测和确认写入。网页可直接下载。

**0.16.0** 在 DSH 本机项目的对话框写需求，点击「工作区内修改」旁的 AgentWeave，选择阶段模型，预览并审批。普通发送键保持原行为。详见 [使用指南](dsh/README.md)。

**0.15.1** DSH 面板默认跟随 DSH 的输出设置，留空时插件不指定 Token 数量。审查返工因输出截断而中止时，可从历史恢复原候选和审查意见。

**0.15.0** DSH 网页任务一次批准后自动返工、复验和复审。默认最多返工两轮，计费上限在预览中以模型调用次数说明。通过后可在面板直接试玩并下载 HTML。旧版已验收但审查未通过的作品可从审查意见继续返工。[使用说明](dsh/README.md)

**0.14.0** 在 DSH 输入 `/aw 面板` 打开本机工作台。按阶段下拉选模型、填写需求、预览并点击开始，核对计划后批准或拒绝。进度自动刷新。[面板使用与验收](dsh/README.md)

**0.13.0** 在 DSH 输入 `/aw 模型`，按当前目录编号分配四个阶段，例如 `/aw 分工 规划=1 编程=2 返工=2 审查=3`。用 `/aw 路由` 检查供应商、模型和输出上限，用 `/aw 保存模板 日常` 保存分工。运行结束后可以用 `/aw 对比 旧编号 新编号` 比较两份记录。[查看 DSH 验收步骤](dsh/README.md)

**0.12.1** 预览后直接发送 `/aw 开始`，看完计划再发送 `/aw 批准`，同一对话无需复制编号。若新建网页在规划阶段因格式问题被阻止，可用 `/aw 重试 八位运行编号` 重新预览。写回已有工程仍需单独确认。

**0.12.0** 在 DSH 里直接输入 `/aw 用当前模型 新建网页 做一个键盘控制的数字合并小游戏`。预览路由后按提示启动、批准，用 `/aw 试玩` 查看结果。已有工程可输入 `/aw 用当前模型 当前工程 修改 src/cart.ts 的总价计算`。短命令和 `/weave` 共用会话，若短命令已被占用，请用完整命令。详见 [DSH 快速上手](dsh/README.md)。

已有工程支持本地 JS/TS 模块地图、中文关键词候选、异步纯函数和多文件补丁。网页支持只读导入、局部续改、指定文字验收和离线复测。暂不执行任意仓库的构建命令或依赖安装。

**0.11.0** 在 DSH 里直接创建离线网页和小游戏。在新会话中先用 `/weave models` 和 `/weave use 1 2 3 1` 选择模型，再输入 `/weave 做一个支持键盘操作的数字合并小游戏`。按提示确认和批准，通过后用 `/weave 试玩` 查看本地入口。用 `/weave 继续 增加撤销按钮` 生成后续版本。也可以直接打开 [星核合流](examples/fusion/index.html) 试玩，点击棋盘后用方向键移动。详见 [DSH 使用说明](dsh/README.md)。

在 DSH 桌面端给规划、编程、返工和审查分别选择模型。AgentWeave 在独立目录生成代码，用预先定义的测试验收。失败时最多返工一次。测试和模型审查都通过后，交付可核对的 Git 补丁。

**0.10.0** 支持在 DSH 中保存工程目录和模型分工，用中文描述跨文件需求，核对验收用例和补丁，按反馈继续修改。该版本支持 JS 或 TypeScript 模块中的同步纯函数，输入输出需可用 JSON 表达。默认只交付补丁。已有工程可通过 `/weave 写入预览` 复测后再单独确认写入，不提交或推送。

</details>

## 快速开始

Windows x64 已验证。准备 Node.js 24.22.3、npm 和 Git。桌面命令需要已初始化的 DeepSeek Harness desktop 配置。DSH 模式使用它已有的供应商，无需另装本地权重。

~~~powershell
npm ci --ignore-scripts --no-audit --no-fund
npm run typecheck
node --test
node dsh/setup.mjs install
~~~

完全退出并重启 DSH。在同一会话逐条发送以下命令，把编号换成 DSH 列出的规划、编程、返工、审查模型，把路径换成你的示例工程目录。

~~~text
/weave models
/weave use 1 2 3 1
/weave open D:\Github\AgentWeave\examples\invoice
/weave save 发票
/weave 保留 net，在 src/invoice.js 增加 gross(lines, percent)，新建 src/tax.js 导出 tax(cents, percent)。合计后只计税一次，四舍五入到分。
~~~

核对范围后复制预览给出的 start 命令。审核计划和用例并批准后，系统自动编程、测试和审查。用 `/weave 进度` 查询，用 `/weave 差异` 查看补丁，用 `/weave 继续 负税率按零处理` 继续修改。下次用 `/weave load 发票` 恢复工程与模型。[DSH 操作指南](dsh/README.md#已有工程)包含指定文件、扩展范围、重新打开和复测的步骤。

如需先试一个独立函数，在同一会话中逐条发送以下命令。先查看模型目录，把示例中的 1 换成要使用的编号。

~~~text
/weave models
/weave use 1
/weave task add 返回两个整数之和
/weave case [2,3] => 5
/weave case [-6,2] => -4
/weave preview
~~~

预览后核对模型、验收条件和发送范围。输入返回的启动命令才会提交规划请求，可能发生费用。用 `/weave status` 查看计划，批准后才会编程。通过后可用 `/weave code 运行编号前八位` 在 DSH 查看生成的独立函数。

- [DSH 命令、分阶段选模型和接入已有工程](dsh/README.md)
- [本地推理、工程配置和补丁交付](docs/projects.md)
- [验收记录](docs/status.md) · [设计](DESIGN.md) · [开发计划](PLANS.md) · [历史示例](docs/starter.md)

## 不调用付费模型的体验方式

运行 `node --test test/replay.test.mjs` 可离线回放六组内置样例结果。运行 `node server.ts` 后打开[本机控制台](http://127.0.0.1:4173/)，切换至「模拟配置」可体验工作流。「工程开发」页面需要本地模型。DSH API 任务从 DSH 发起和审批，网页提供运行时间线、差异和补丁下载。

## 数据范围

DSH 通过自身服务访问模型。所选供应商会收到当前阶段所需的需求、源码、验收信息或候选代码。确认前检查文件范围。插件不会复制供应商密钥。运行记录、工程副本和补丁保存在本机 .agentweave 下。只在可信的工作区使用，避免把控制台转发到公网。

[贡献与发布检查](CONTRIBUTING.md)
