# AgentWeave

**0.12.1** 预览后直接发送 `/aw 开始`，看完计划再发送 `/aw 批准`，同一对话无需复制编号。若新建网页在规划阶段因格式问题被阻止，可用 `/aw 重试 八位运行编号` 重新预览。写回已有工程仍需单独确认。

**0.12.0** 在 DSH 里直接输入 `/aw 用当前模型 新建网页 做一个键盘控制的数字合并小游戏`。预览路由后按提示启动、批准，用 `/aw 试玩` 查看结果。已有工程可输入 `/aw 用当前模型 当前工程 修改 src/cart.ts 的总价计算`。短命令和 `/weave` 共用会话，若短命令已被占用，请用完整命令。详见 [DSH 快速上手](dsh/README.md)。

已有工程支持本地 JS/TS 模块地图、中文关键词候选、异步纯函数和多文件补丁。网页支持只读导入、局部续改、指定文字验收和离线复测。暂不执行任意仓库的构建命令或依赖安装。

**0.11.0** 在 DSH 里直接创建离线网页和小游戏。在新会话中先用 `/weave models` 和 `/weave use 1 2 3 1` 选择模型，再输入 `/weave 做一个支持键盘操作的数字合并小游戏`。按提示确认和批准，通过后用 `/weave 试玩` 查看本地入口。用 `/weave 继续 增加撤销按钮` 生成后续版本。也可以直接打开 [星核合流](examples/fusion/index.html) 试玩，点击棋盘后用方向键移动。详见 [DSH 使用说明](dsh/README.md)。

在 DSH 桌面端给规划、编程、返工和审查分别选择模型。AgentWeave 在独立目录生成代码，用预先定义的测试验收。失败时最多返工一次。测试和模型审查都通过后，交付可核对的 Git 补丁。

**0.10.0** 支持在 DSH 中保存工程目录和模型分工，用中文描述跨文件需求，核对验收用例和补丁，按反馈继续修改。该版本支持 JS 或 TypeScript 模块中的同步纯函数，输入输出需可用 JSON 表达。默认只交付补丁。已有工程可通过 `/weave 写入预览` 复测后再单独确认写入，不提交或推送。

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
