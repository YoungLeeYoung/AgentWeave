# AgentWeave 兼容性记录

2026-12-26，Windows x64，Node 24.22.3，.NET Runtime 10.0.12，无 SDK。工作目录为解压包中包含 AGENTS.md 的目录。使用 Node 原生 TypeScript、SQLite 和 React 18.3.1。React 生产包与 MIT 许可来自 npm 的 react 和 react-dom，静态资源随项目提供。

| 验证级别 | 结果 | 范围 |
| --- | --- | --- |
| 原有模拟探针 | 通过 | 同一会话两条设置回执，未发提示 |
| 新模拟执行器 | 通过 | 两个回环 HTTP 服务，独立 ACP 子进程，按会话核对模型和供应商 |
| 模拟 OpenCode 审查 | 通过 | 平铺目录和 engine 配置 ID，与分组目录互换。界面实测通过 |
| 真实 DSH 加模拟供应商 | 通过 | @deepseek-ai/dsh 0.3.0-rc.4，独立 acp profile，双回执和四阶段 HTTP 记录 |
| 真实 OpenCode 加模拟供应商 | 通过 | opencode-windows-x64 1.19.6，双回执、单独审查、编程和返工 |
| 真实付费推理 | 未执行 | 无授权绑定和预算，无账单 |
| Linux | 未执行 | 使用相同 Node 命令，需验证权限参数与文件路径 |

## 复现

PATH 最初没有 dsh 和 opencode。以下两个 CLI 安装在项目 .agentweave/tools 里，未全局注册。Node 24.22.3 与 npm 11.6.2 实测。新环境可以从项目目录运行以下命令，Windows x64 以外需要调整 OpenCode 包名和 lab/service.mjs 的路径。

~~~powershell
npm install --prefix .agentweave/tools/dsh --ignore-scripts --no-audit --no-fund @deepseek-ai/dsh@0.3.0-rc.4
npm install --prefix .agentweave/tools/opencode --ignore-scripts --no-audit --no-fund opencode-windows-x64@1.19.6
node lab/dsh.mjs help
node lab/dsh.mjs catalog
node lab/dsh.mjs catalog 9e1c4a5e8692 e35080956c8d
node lab/dsh.mjs opencode-help
node lab/dsh.mjs opencode
node lab/dsh.mjs opencode 823502704edd 81c8fbb02c7e
node --test lab/acceptance.mjs
~~~

短码是对此版本测试目录不透明值的摘要。目录变化时重新检查绑定，不能回退默认模型。DSH 的 --profile acp --help 输出只列出 -h 和 --help。OpenCode 的 acp --help 列出 --pure、--port、--hostname 和日志选项。执行时传入 --pure。两者使用各自 session/new 的真实选项，session/set_config_option 回执必须匹配。探针和执行器分离。

每次创建 .agentweave/dsh-lab-*，重定向 HOME、USERPROFILE、DSH_HOME 和 XDG 路径。DSH 使用 profiles/acp/cordis.patch.yml，OpenCode 使用 OPENCODE_CONFIG。两个 OpenAI 兼容端点使用随机回环端口和虚拟密钥。Agent 仅收到计分样例，宿主核对交接标识并写受控模块。平台自身可能在临时目录持久化聊天数据。独立配置无法保证操作系统级网络隔离，不允许传入私人仓库与任意需求。

浏览器实测 744c64a1 的 DSH 规划、编程、返工各收到一次请求，OpenCode 审查收到两次。49636557 的 OpenCode 编程与返工各收到两次。所有请求均匹配目标。不能据此判断额外请求的用途或计费，实际 Token 与金额未知。maxCalls 只限制模型阶段数。

参考 [DSH ACP](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/acp/acp/README.md)、[DSH 供应商配置](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/providers.md) 与 [OpenCode ACP](https://opencode.ai/docs/cli/acp/)。以实际安装版本为准。

## 纯模拟与基础回归

网页目录检测可用 `node lab/discovery.mjs` 单独复现。DSH 0.3.0-rc.4 的两条测试绑定均只返回 model。OpenCode 1.19.6 返回 model 与 mode。两组测试模型均未公开推理强度，mode 不能作为推理强度使用。应用只展示经实际目录和回执确认的实验模型，正式执行仍在每个新会话重新检查原始值。执行期间不会采用内置 DeepSeek 默认选项。

在当前机器中，安装文件保留在项目内的 .agentweave/tools 下。源码包排除了整个 .agentweave 和 node_modules。换机器后如需真实 CLI，须先在解压目录运行上面的安装命令。源码包内已有 React 运行资源，纯模拟无需下载依赖。

在允许本机回环连接的终端执行以下命令。原探针保持仅配置权限。

~~~sh
node demo.mjs
node probe.mjs mock
node probe.mjs mock 77c4e276e122 3c9e9544c76c
node --test
node cli.ts examples/game.json
node server.ts
~~~

模拟模型来自 src/adapter.ts，映射来自 examples/game.json 或已保存模板。目录刷新、回执错误、取消、写入断连、异常终止和验证环境故障均有离线用例。模拟 Agent 禁用文件写入，所有工具授权都拒绝。宿主仅按限定字段生成 score.mjs。Node 权限用于约束受控样例，不能用来运行不受信任的工程。没有接管真实聊天、修改全局配置或读取密钥。

真实探针应在可信空目录使用脚本绝对路径，先用 dsh --profile acp --help 确认实际 CLI 参数。运行 node /path/to/probe.mjs dsh 或 node /path/to/probe.mjs opencode 获取当次目录。仅在选定两个不同供应商的短码后追加两个短码重跑。真实执行前仍需验证进程隔离、工具策略、供应商网络范围、取消和计量。
