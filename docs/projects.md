# 0.2.0 工程开发与多模型协作

## 在这台机器上运行

从含 server.ts 的目录启动。已有服务时直接打开 [工程开发](http://127.0.0.1:4173)。选 checkout.json 改已有文件，inventory.json 新建库存模块，cross-platform.json 切换两个真实 CLI，budget.json 开发 TypeScript 模块。选择每一阶段的平台和模型，可勾选「编程前确认计划」。协作模板按工程文件名保存在 SQLite，同名更新。时间线可查看计划、验收失败项、每版源码和差异，审查通过后可下载补丁。结果对比可按工程筛选最近 50 条记录。

~~~powershell
node server.ts
~~~

命令行无需网页服务。每条 develop 命令启动一次独立开发。不要把同一需求同时提交给网页和终端。

~~~powershell
node develop.ts examples/checkout.json
node develop.ts examples/inventory.json
node develop.ts examples/cross-platform.json
node develop.ts examples/budget.json
node develop.ts examples/invoice.json
~~~

在首次运行前可用 node doctor.ts examples/cross-platform.json 检查指定文件、Git、验证器、阶段绑定和权重摘要。这个预检不启动推理，也不验证远端可用性。自动化调用可用 node develop.ts examples/checkout.json --json，成功时输出运行 ID、阶段状态、用量、补丁位置和摘要。失败退出码非零。要求手工确认的任务不能以 JSON 模式启动。

## 从源码包安装

实测 Windows x64、Node 24.22.3、Git、PowerShell 7。解压后进入含 package.json 的目录。完整安装包括开发依赖，TypeScript 工程验证会使用锁定版编译器。离线回放使用随包的源码和补丁，无需下载模型。

~~~powershell
npm ci --ignore-scripts --no-audit --no-fund
npm run typecheck
node --test
node --test test/replay.test.mjs
~~~

运行真实推理需要 llama.cpp b13718 Windows CPU 版和三份 Qwen2.5-Coder-Instruct Q4_K_M 权重。脚本从 GitHub 和 ModelScope 下载，在项目 .agentweave 下校验 SHA-256。权重合计约 3.71 GB，下载时还需要临时分片空间。已校验文件可以复用。脚本不会替换已有的 llama 目录，升级需自行确认版本。请先查阅模型各自的许可，尤其是 3B 版本。源码包不含权重或推理程序。

~~~powershell
pwsh -NoProfile -File scripts/install-local.ps1
~~~

跨平台模式再安装两个 CLI。仅本机直连模式可以跳过此步。

~~~powershell
npm install --prefix .agentweave/tools/dsh --ignore-scripts --no-audit --no-fund @deepseek-ai/dsh@0.3.0-rc.4
npm install --prefix .agentweave/tools/opencode --ignore-scripts --no-audit --no-fund opencode-windows-x64@1.19.6
node --test lab/projects.mjs
node --test lab/browser.mjs
~~~

最后一条命令使用本机 Edge 的独立无头实例。lab/acceptance.mjs 仍是 CLI 加模拟供应商测试。模型实验受 CPU、版本、生成结果影响，不能保证每次通过。

## 接入自己的模块

复制 [库存任务](../examples/inventory.json) 或 [类型化任务](../examples/budget.json)，将 root 改为相对配置文件所在目录的工程路径。可放在仓库外。只登记可以交给本地模型的源文件。检查 read、write、spec.task、checks 和 spec.routes 后，从 AgentWeave 目录执行以下命令之一。

~~~powershell
node server.ts D:/work/tasks/stock.json D:/work/tasks/pricing.json
node develop.ts D:/work/tasks/stock.json
~~~

- server 只加载启动参数登记的工程，文件名须唯一。重启服务后加载配置文件的修改。网页无法更改源目录、需求和验收断言。每次启动任务时重新读取源文件。
- read 最多 16 项，write 允许 1 到 8 项，两者不得重叠。允许新增 write 文件。路径为正斜线相对路径，组件仅含英文字母、数字、下划线、短横线。只读普通 UTF-8 文件，每个已有文件最多 48000 字节，拒绝链接和设备名。仅支持 JS/MJS 或纯 TS，不能混用，模块引用写完整相对路径和扩展名。
- checks 为 1 到 50 个独立断言。每项指定唯一 name、模块 file、具名导出 fn、参数数组 args、JSON 结果 expected。用例不提供进程、文件系统、网络、计时器或第三方包。限同步纯函数，比较返回值和调用后的参数。TypeScript 按严格模式、ES2022、内存模块和编译器自带标准库检查，无项目 tsconfig。
- spec.routes 分别选择 plan、build、repair、review。platform 可选 llama.cpp、dsh、opencode，binding 用字符串 0.5、1.5、3。工程强制计划和审查。maxRepairs 取 0 或 1，maxCalls 限制模型阶段数，requireApproval 可要求人工批准。默认 8192 上下文，单次最多输出 1536 Token，建议拆成小任务。
- 规划模型给出步骤。编程模型读取步骤和原文件，写出完整模块。失败时返工模型获得需求、原文件及失败的断言，类型错误时还附上诊断编号和候选源码。复测成功后审查模型读取计划及最终模块。失败超过上限或审查否决进入 needs_review。无法判断写入结果时进入 reconcile，需检查运行目录，不会自动重发。

## 核对和应用

每次运行产生 .agentweave/运行编号 下的 base、revision-N、版本快照和 report.json。补丁先在副本应用并逐文件校验。成功后写 changes.patch 和摘要。下载时复核摘要。使用同一个工作目录、配置文件和运行编号执行交付检查。

~~~powershell
node deliver.ts examples/checkout.json <运行编号>
~~~

将占位符换成实际编号。默认复核当前源文件、最终快照、测试、模型审查状态和重新生成的补丁，不改工程。**检查补丁内容后，如需实际修改源目录，在命令末尾显式追加 --apply**。应用不会提交或推送。该命令适用于当前受信任用户独占的工作目录。不要同时运行其他写入程序。源文件变化、验收不通过或补丁不一致会阻止交付。应用中途系统中断时须自行核查工作区。

独立下载的补丁在目标工程根目录以 git -c core.autocrlf=false apply --check -p2 文件路径 预检。Windows 默认 autocrlf 可能改变新增文件字节。手动 git apply 不会重新执行验收，优先使用 deliver.ts。

## 验收数据和边界

以下为本机各选取的一次通过记录，包含失败后修复的阶段。点击任务查看脱敏记录，同目录有可回放的补丁。耗时不含安装。各行独立，不能据此估计普遍成功率。

| 任务 | 首轮通过 | 最终通过 | 推理 / 网关请求 | 输入 / 输出 Token | 秒 |
| --- | --- | --- | --- | --- | --- |
| [结算](evidence/checkout.json) | 8/8 | 8/8 | 3 / 0 | 968 / 316 | 14.0 |
| [库存](evidence/inventory.json) | 1/5 | 5/5 | 4 / 0 | 1187 / 375 | 33.9 |
| [跨平台库存](evidence/cross-platform.json) | 1/5 | 5/5 | 4 / 6 | 1187 / 375 | 45.8 |
| [TypeScript 调用额度](evidence/budget.json) | 6/6 | 6/6 | 3 / 0 | 766 / 221 | 18.6 |
| [AgentWeave 用量统计](evidence/self.json) | 2/7 | 7/7 | 4 / 0 | 1346 / 465 | 39.3 |
| [多文件发票](evidence/invoice.json) | 3/8 | 8/8 | 4 / 0 | 1288 / 472 | 40.8 |

invoice.json 同时修改 invoice.js 和新增 tax.js。首轮遗漏原有 net 导出，独立测试发现错误，返工后恢复。原函数的行为和接口保留，但模型在 return 行末增加了分号，说明模型审查和行为测试不保证逐字符保留原文。

新增多文件样例前，四个默认工程再跑一次的总测试时间约 164 秒。跨平台库存复测编号 9e8af75b-e7c6-4283-aec6-5f8b137888c7，耗时约 97 秒，同样在返工后通过。OpenCode 审查耗时波动明显。上述数据包含启动子进程和读取模型的时间。

用量统计从空文件起步，经人工复核后已接入 src/usage.mjs。self.json 指向本项目，当前文件已存在，重跑时基线不同。离线回放在临时目录还原当时的空基线并核对集成文件。结算任务早期版本曾漏掉 5 分扣减 90% 的舍入边界。加入测试后多次返工仍未过，最终明确了先乘后除的整数公式。库存任务补测了无关 SKU 的负数退货。统计模块补测了缺失请求数。验收仍受用例覆盖程度限制。

直连模式按阶段启动本机 llama-server，权重通过摘要校验才加载。跨平台库存由 DSH 规划和返工，OpenCode 编程和审查。CLI 在临时空目录中经 ACP 切换模型，再用阶段票据调用本机网关。网关持有真正的工程提示并直接调用本地模型，CLI 收到回执，不直接读取工程或写文件。重复请求复用同一推理结果。三个模型均属于 Qwen 系列。未验证多家云供应商、远程计费、任意 shell 工程、完整操作系统隔离、Linux 实机或 .NET SDK。

本机 HTTP 服务绑定 127.0.0.1，供单用户使用。回环地址和来源检查无法隔离同机其他进程。运行数据库、源码快照、模型的规划和评语可能含项目内容。不要公开 .agentweave，不要对外转发端口。QuickJS WASM、节点进程权限和超时用于收窄执行范围，仍须审查生成的代码。
