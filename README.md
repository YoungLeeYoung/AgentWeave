# AgentWeave

在 DSH 桌面端给规划、编程、返工和审查分别选择模型。AgentWeave 在独立目录生成代码，用预先定义的测试验收。失败时最多返工一次。测试和模型审查都通过后，交付可核对的 Git 补丁。

**0.9.0** 支持在 DSH 中保存模型分工，选择已有工程，描述跨文件需求，核对验收用例和补丁，按反馈继续修改。当前支持 JS 或 TypeScript 模块中的同步纯函数，输入输出需可用 JSON 表达。默认只交付补丁。已有工程可通过 `/weave apply` 复测后再单独确认写入，不提交或推送。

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
/weave ask 保留 net，在 src/invoice.js 增加 gross(lines, percent)，新建 src/tax.js 导出 tax(cents, percent)。合计后只计税一次，四舍五入到分。
~~~

先核对范围，用预览给出的 start 命令启动。用 `/weave status` 查看计划和用例，批准后自动编程、测试及审查。通过后用 `/weave diff 编号` 查看补丁，用 `/weave feedback 编号 修改意见` 继续修改。[DSH 操作指南](dsh/README.md#已有工程)包含指定文件、扩展范围、重新打开和复测的步骤。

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
