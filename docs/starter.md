# AgentWeave 历史示例

0.3.0 支持在 DSH 新会话用 /weave models 选择已配置的供应商和模型，用 /weave run checkout 1 预览任务，在原会话审批和查询进度。详见[插件说明和安装命令](../dsh/README.md)。

0.2.0 支持在真实 JavaScript 或 TypeScript 模块上执行本地多模型开发。规划、编程、返工和审查可分别绑定模型。独立验证器执行受控测试，通过后生成可复核的 Git 补丁。Node 24.22.3 直接运行 TypeScript，React 和 SQLite 提供本机界面及历史记录。

新环境先执行 npm ci --ignore-scripts --no-audit --no-fund。按[工程接入与实测记录](projects.md)安装本地模型。也可以直接用 node --test test/replay.test.mjs 离线回放六组模型输出。

~~~powershell
node develop.ts examples/budget.json
~~~

## 本地网页与模拟模式

~~~powershell
node server.ts
~~~

打开 [本地应用](http://127.0.0.1:4173)。默认进入「工程开发」。切换到「模拟配置」可试用网页计分题，勾选「使用项目内真实 CLI 和本地模拟供应商」可测试已安装的 DSH 与 OpenCode。时间线可以查看修复前后的代码。模拟模式下，当最后阶段为检查且运行失败或取消时，可核对版本并在新目录重新验收。

~~~sh
node cli.ts examples/game.json
node --test
node experiment.ts
~~~

安装项目内 CLI 后还可执行以下命令。

~~~sh
node cli.ts examples/mixed.json
node --test lab/acceptance.mjs
~~~

详见 [兼容性和安装步骤](compatibility.md)、[实验数据](experiments.md)。项目依赖使用 npm ci --ignore-scripts 安装，再执行 npm run typecheck。运行目录 .agentweave 包含本地记录和测试产物，不应提交。普通模拟允许改任务描述，输出和测试固定。模拟配置中的真实 CLI 模式只允许内置样例，不消耗云模型额度。当前实现用于验证路由和验收流程。

## 在浏览器中验收模拟模式

1. 在「模拟配置」选完整开发，勾选真实 CLI 模式。应用会用两个临时会话读取 DSH 和 OpenCode 目录，逐项确认测试模型。等待回执期间启动按钮禁用。若只做纯模拟，无需安装 CLI，可以从六种计分规则中选择。
2. 将审查平台改成 OpenCode，保留 DSH 规划和编程。planner 和 reviewer 都映射到 alpha-fixture，coder 映射到 beta-fixture。调整返工阶段可单独更换其模型。配置中的 maxCalls 是模型阶段上限，一个阶段内可能有多次请求。
3. 可选「编程前确认计划」。本地应用在通过计划校验后暂停，等待最多 15 分钟。批准才会开始写入，拒绝和超时会停止。此开关仅用于网页，命令行拒绝需要交互审批的模板。默认关闭时一次提交即可执行。
4. 点击启动。第一次暂停检查失败后会尝试修复一次。取消勾选「允许一次返工」可以验证转人工路径。时间线可展开本机供应商接收记录，显示请求与模型，不展示消息正文。
5. 选择「修改 score.mjs」，点击「查看 Git 差异」。需要 PATH 中的 Git，实测 2.56.0.windows.4。使用 git diff --no-index 比较两份经过哈希核对的临时快照，不修改仓库索引。没有 Git 时仍可查看原始快照。
6. 切换至「结果对比」，查看最近 50 次运行或导出阶段 CSV。导出包含运行编号、模型、测试结果和版本标识，不包含任务原文和源码。早期缺少逐请求明细的历史运行不会计入已记录请求。实付未知，模拟单位不能用于结算。

完整的验证覆盖与缺失项见 [验收记录](status.md)，解压复现与自动回归见 [版本说明](release.md)。

## 原始起步包使用说明

把用户的一项开发任务拆成可验收的阶段。例如用户只提一次“做一个网页接星星游戏”，软件按已保存的映射安排规划、编程、检查与审查。本包是开工材料和两个独立实验。演示使用固定数据，协议探针只检查模型配置。工程开发和真实模型执行另见上方的新版说明。

## 先看一次返工

在解压后的本目录打开 PowerShell 或终端。推荐 Node.js 24，无需 npm install。

```powershell
node demo.mjs
node --test
```

演示中的第一版计分规则漏掉了暂停判断。本地检查器按给定规则算出暂停时仍会加 10 分，程序把失败结果交给模拟的编程模型，修复后复测。这里既没有生成游戏，也没有调用远端 API。更改示例配置时，下面两次实验建议分别运行，第二次前先恢复第一次的改动。

| 改动 | 要观察的结果 |
| --- | --- |
| 将 examples/game.json 的 maxRepairs 改为 0 | 首次验证失败后返回 needs_review，演示进程返回非零状态 |
| 将 routes.review.platform 改为 opencode | 仅审查阶段变为模拟的 OpenCode，工作流代码不变 |

本示例只接受 demo.mjs 中预先绑定的模拟名称。配置里的 planner、coder、reviewer 都是本地别名。更改任务文字不会改变模型输出或测试内容。

## 再检查本机能否选择两个模型

先用内置的模拟 ACP 服务练习。短码只适用于这个模拟目录。

```powershell
node probe.mjs mock
node probe.mjs mock 77c4e276e122 3c9e9544c76c
```

如果本机装有 DSH 且 dsh 已加入 PATH，在可信、无敏感文件的目录中进行下一步。程序会用启动它的当前工作目录新建一个真实会话。若需换目录，可从空目录使用脚本绝对路径启动。运行下列命令会启动本机 Agent，它有自己的配置、插件、凭证与网络行为，可能刷新远端模型目录并持久化会话记录。探针不会发送 session/prompt，不自动同意工具授权，也不修改全局默认模型。

```powershell
dsh --profile acp --help
node probe.mjs dsh
```

从结果中选择两个不同供应商的短码，替换下面的 A短码 和 B短码。短码仅用于终端输入，发送的是 Agent 返回的完整原始值。第二次启动会创建新会话，若目录变化会拒绝切换。

```powershell
node probe.mjs dsh A短码 B短码
```

若安装了 OpenCode，可用 node probe.mjs opencode 单独列出它的目录，再用它自己的两个短码复测。程序使用 ACP v1，支持分组目录和普通目录。当前诊断会在新会话建立后等待两秒收集异步更新，耗时更久的模型发现可能需要重新运行。错误仅显示必要信息。远端认证失败、CLI 版本差异和环境中的插件故障仍应在对应工具侧排查。

### 如何判定成功

1. 能列出两个厂商的模型，证明当前工作目录和当前 profile 能看到它们。DSH 的 web 与 acp 配置分开，请以 acp 实际返回为准。
2. 能先后确认两个短码，证明 Agent 接受了两个设置请求。第一次可能等于默认选项。
3. 要证明两次真实推理按指定路线发出，还需要下一阶段的集成测试。模型回答“我是谁”和配置回执都不足以独立证明这一点。可先用两个本地模拟供应商验证 DSH 实际发往哪一端，再由用户选择是否进行付费验证。

## 把项目交给 Codex

在 Codex 中打开整个目录。先看 AGENTS.md 和 PLANS.md，复制 PLANS.md 的第一条任务。建议逐项验收。保留 demo.mjs 作为可重复的参考行为，正式编排核心可以按职业方向用 .NET 实现，或者用 TypeScript 复用 ACP 生态。不要同时开发两份正式核心。

| 文件 | 作用 |
| --- | --- |
| workflow.mjs、demo.mjs | 验证状态转移、绑定、返工次数 |
| examples/game.json | 用户可修改的阶段映射 |
| probe.mjs、probe/ | 本机 ACP 选择诊断与模拟 Agent |
| test/starter.test.mjs | 离线回归测试 |
| DESIGN.md | 接入决策、交接、权限、数据和实验 |
| PLANS.md | 给 Codex 的逐步任务与验收标准 |
| AGENTS.md | 用于后续开发的项目约定 |
