# DSH 桌面命令

在含 package.json 的目录运行 `node dsh/setup.mjs install` 后，完全退出并重启 DeepSeek Harness。输入 /weave，确认菜单出现 AgentWeave。安装器沿用旧版插件文件名，支持迁移早期双层目录。用 `node dsh/setup.mjs check` 检查安装，`node dsh/setup.mjs remove` 移除。不要同时编辑 DSH 配置。

## 已有工程

在同一个 DSH 会话逐条输入。把目录换成本机路径，模型编号换成列表中的编号。四个编号依次对应规划、编程、返工、审查，允许重复。也可只给一个编号用于所有阶段。

~~~text
/weave models
/weave use 1 2 3 1
/weave open D:\Github\AgentWeave\examples\invoice
/weave scope 1 +src/tax.js
/weave build 保留 net(lines)，在 tax.js 中导出 tax(cents, percent) 四舍五入计算税额。在 invoice.js 导入它并导出 gross(lines, percent)，合计后只计税一次。
~~~

1. 核对 1 对应 src/invoice.js。普通编号可改，@2 表示只读引用第 2 个文件，+相对路径表示新增。可写最多 8 个，只读最多 16 个。选择 JS/MJS 或纯 TS，暂不支持混用、第三方依赖或执行工程脚本。扫描最多 3000 个条目，按每页 40 个文件列出。支持 price.service.ts 这类名称，跳过声明文件、隐藏文件、链接、依赖和常见产物目录。
2. 核对预览里的目录、文件范围和供应商。5 分钟内复制返回的 `/weave start 确认码` 才会向选定模型发送需求和源码，可能计费。请勿选择含密钥的文件。
3. 用 `/weave status` 核对计划和逐条验收用例。若第 1 条是 tax 的用例，可用 `/weave revise 运行编号前八位 1 [105,10] => 11` 更正参数和预期值。更正不会自动批准。函数名或文件不对时用 `/weave reject 运行编号前八位` 拒绝并重写需求。
4. 15 分钟内用 `/weave approve 运行编号前八位` 批准。系统在隔离目录编程、测试、按需返工一次并审查。用 `/weave status` 查看进度。通过后 `/weave diff 运行编号前八位` 会把补丁内容显示在会话中，较大补丁在网页下载。
5. 例如 `/weave feedback 运行编号前八位 税率为负时按零处理，保留其他行为`。可先重新 use 选择模型。新一轮从上轮已测试的候选继续，保留文件范围和已批准用例，再次预览、启动和批准。无需先应用补丁。原文件另有变化时请重新 open。验收仅覆盖选定模块和用例，合入前请自行核对补丁和工程测试。

## 缩短操作并追溯修改

在 open 后可以直接发 `/weave ask 保留 net，在 src/invoice.js 新增 gross，并新建 src/tax.js 计算税额`。插件优先使用文件路径或文件名。没有指定现有文件时，会在本机解析当前工程清单中最多 200 个模块、共 200 万字符，按导出名查找入口并补全只读引用。不会执行被扫描的脚本。重名或无法定位时请用 `/weave choose 1 +src/tax.js auto` 选择范围，原需求会保留。启动前请核对具体文件，不希望扫描其他模块时用 do。

打开工程后可以只发一次需求。下面这条命令把选择范围和任务预览合在一起，仍会等待你确认模型、文件和验收条件。

~~~text
/weave do src/invoice.js +src/tax.js auto -- 保留 net，在 tax.js 新增 tax 函数并在 invoice.js 中调用它计算含税总价 gross。税额按总金额四舍五入一次。
~~~

- `/weave files invoice` 按路径查找。用 `/weave files #2` 翻页，或用 `/weave files invoice #2` 查看筛选结果的下一页。搜索不改变原始编号。
- 等待批准时，`/weave expect 编号 src/tax.js tax [105,10] => 11` 补一条验收。用 `/weave unexpect 编号` 撤销最后一条手动补充。每轮最多新增 10 项，总计最多 50 项。批准后续改时锁定。
- `/weave history 编号` 回溯本轮及其上游，汇总已知 Token。不含从同一版分叉的其他任务，也不等同账单。
- `/weave delta 编号` 仅展示本轮相对上轮候选的差异，内容会写入会话。确认写入前请用 `/weave diff 编号` 查看相对磁盘基线的交付补丁。

## 复用模型与补全依赖

- 重开 DSH 后用 `/weave recent` 查看最近 100 次运行中至多 10 条仍可核对的工程记录，`/weave reopen 编号` 重新扫描对应目录。不会恢复旧的文件编号、模型、审批或写入。可加载模型模板再接着操作。
- 需要更多文件时，在同一目录用 `/weave extend 编号 +src/fees.js @src/rules.js -- 新增手续费计算，保留原接口`。只填本轮增加的范围。可指定额外可改文件，也可用普通编号将原只读文件改为可写。保留原有用例与候选，重新核对完整范围再启动。该命令不接受 auto。

- `/weave stage 审查 2` 单独更换某一阶段，可选规划、编程、返工、审查。修改只影响下次预览。
- `/weave preset save 日常` 保存四组供应商和模型原名。换会话后用 `/weave preset load 日常` 按最新目录匹配。缺失时清空当前选择，不会改用默认模型。`/weave preset` 列表，`/weave preset remove 日常` 删除。模板位于本机 .agentweave/model-presets，不保存密钥。
- `/weave scope 1 +src/tax.js auto` 在 build 预览时跟随静态 import 和 export 引用，最多补全到 16 个只读模块。仅支持清单中带明确扩展名的相对路径。预览时核对每个文件，不希望自动包含时去掉 auto。不会运行工程脚本。

## 确认写入

仅限带验收摘要的已有工程任务。以下各步均不请求模型。用本轮运行编号前八位替换编号。

1. `/weave diff 编号` 核对代码。`/weave verify 编号` 只读比较磁盘、原版与验收版，显示每个文件的状态。
2. `/weave apply 编号` 复测并预检补丁，核对返回的目录、文件和摘要。只需补丁时停在这一步或取消。
3. 确实要写回原工程时，在同一会话中于 5 分钟内复制返回的 `/weave confirm 确认码`。再次复测、检查源文件并写入，完成后核对文件摘要。不提交 Git。请提前保存编辑器中未落盘的修改。
4. 如果断线或写入结果未知，先检查进程和工作区，用 verify 核对，勿直接重试。异常退出可能留下 .agentweave/delivery.lock 目录。仅在确认没有写入进程且检查完文件后才可移除空锁目录。核对结果以磁盘内容为准。

## 减少重复请求

**复查手动修改**　用 `/weave test 编号` 在隔离执行器内对当前磁盘文件重跑已通过任务的用例。结果不替换历史验收，也不请求模型。若用例失败，先保存所有编辑，确认选中了同一工程，再用 `/weave fix 编号`。它以磁盘现状为基准，先列出失败项，start 后再次批准才调用编程模型。若已全部通过、缺失目标文件或仍是原始版本，会停止。请核对补丁是否保留了后续修改，未被用例覆盖的行为仍需人工检查。

- 默认使用完整文件。已有工程局部修改可选 `/weave mode edits`，只要求编程和返工模型返回精确替换片段。找不到、重复匹配、重叠或超出可写范围时停止。该模式仍会发送相关源文件。小模型建议保持 `/weave mode full`。
- `/weave limits 1024 4096 0 1024` 依次设置规划、编程、返工、审查向 DSH 请求的输出 Token 上限。允许 256 到 16384，返工单独允许 0，表示禁用自动返工。用 `/weave limits reset` 恢复默认各阶段 4096。设置在本会话下次预览生效，不保存到模型模板。不限制输入、不保证供应商计费。
- 编程或返工收到格式错误的完整响应时，可按提示切换模型或改用 full，输入 `/weave redo 编号`。它从原任务开始前的快照重做，复用原计划和锁定的用例，仍需 start 和 approve，不重新请求规划。超时、断连或目录变化时不会自动重试。
- 已通过测试但审查未给出有效结论，可核对旧请求状态后用 `/weave review 编号`，复测通过才发送一次审查请求。明确拒绝时改用 feedback。若审查已通过但补丁缺失，用 `/weave recover 编号`。以上命令不会自行应用补丁。

## 自定义任务

每行是一条独立命令。在同一个会话中操作。

~~~text
/weave models
/weave use 1 2 3 1
/weave task clamp 把整数限制在 0 到 100 之间
/weave case [-7] => 0
/weave case [52] => 52
/weave case [101] => 100
/weave preview
~~~

模型编号来自本会话最近一次模型列表，按规划、编程、返工、审查排列。用 `/weave use 1` 可让一个模型负责全部阶段。单独输入 `/weave use` 可核对选项。选定的供应商与模型标识会保留到本会话结束或重新选择，缺失时停止执行。

函数名须为 JavaScript 标识符，需求可以用中文。每项 case 左侧为参数组成的 JSON 数组，右侧为期望 JSON 结果。一个数组参数需要双层方括号。最多 50 项。重复 task 会重置当前草稿。预览锁定当前需求，若想改动请先取消。

| 操作 | 命令 |
| --- | --- |
| 五分钟内开始规划，可能计费 | `/weave start 确认码` |
| 查看进度、模型、用量和计划 | `/weave status` |
| 计划生成后十五分钟内批准或拒绝 | `/weave approve 编号` 或 `/weave reject 编号` |
| 取消 | `/weave cancel 确认码或运行编号` |
| 在聊天框查看通过验收的独立函数，内容可能留存 | `/weave code 编号` |
| 历史查询 | `/weave list`、`/weave latest`、`/weave failed`、`/weave 编号` |
| 复测并恢复已审查通过但未交付的补丁 | `/weave recover 编号` |

运行编号取前八位，启动确认码与它不同。使用命令返回的实际值。审批和取消必须在原会话操作。模型任务上限为四阶段，各阶段请求最多 4096 输出 Token，供应商可能另有计量规则。路由回执无法证明上游实际运行的后端模型。终止已发送的请求仍可能计费。

## 已有工程

`/weave projects` 列出工程。先用内置样例 `/weave run invoice` 预览多文件发票任务，或 `/weave run checkout 1` 临时指定全阶段模型。DSH 模式中的 cross-platform 使用库存测试，所有阶段均由 DSH 调用。

登记自己的模块时，参考 [inventory.json](../examples/inventory.json) 与[配置规则](../docs/projects.md)。在工作区外准备配置文件，root 相对于该配置文件。登记命令会复制任务和验收契约，记录工程绝对路径，不会覆盖同名登记。模型选择来自 DSH，会忽略文件中的模型路由。

~~~powershell
node register.ts local-stock D:/work/tasks/stock.json
~~~

在 DSH 使用 `/weave run local-stock`。登记文件在 .agentweave/projects/ 下，独立自定义任务在 .agentweave/tasks/ 下。运行数据保存在 .agentweave/完整运行编号/。改动源码后历史补丁恢复会被拒绝。恢复不调用模型，也不应用补丁。下载需要启动 `node server.ts`。

## 测试

`node --test` 不需要个人 API。按[兼容性说明](../docs/compatibility.md)安装项目内 DSH CLI 后，`node lab/dsh-weave.mjs` 使用独立配置、真实 DSH Web 命令注册表和回环模拟供应商测试工作流。
