# AgentWeave 0.4.0

使用[根目录快速开始](../README.md)和[桌面命令说明](../dsh/README.md)。本地打包可用 PowerShell 7 执行 `pwsh -File scripts/package.ps1 -Destination ../AgentWeave-0.4.0.zip`。只接受不存在的目标文件。发布前检查 Git 暂存内容和包内清单。

## 0.2.0

新版本需安装锁文件依赖，详见[工程模式安装、交付和测试说明](projects.md)。源码包含六次本地模型输出的回放数据，不含模型、下载缓存、真实 CLI、运行数据库和个人配置。

## 0.1.0 本地预览历史说明

## 复现已验证版本

在解压后含 package.json 的目录中运行。基础运行需要 Node 24.22.3、回环网络和创建子进程的权限。查看差异需要 Git。Node 本身可以启动应用，无需安装 npm 包。

~~~sh
node --test
node cli.ts examples/game.json
node server.ts
~~~

用浏览器访问 http://127.0.0.1:4173，按 Ctrl+C 停止服务。默认监听 IPv4 本机地址。请不要把本地应用暴露到公网。若返回端口占用错误，先确认是否已有应用实例。

## 验证范围

| 入口 | 本轮实际结果 |
| --- | --- |
| node --test | Windows 上通过 50 项，包含原始 11 项 |
| node --test lab/acceptance.mjs | 通过 4 项，需先安装两个独立测试 CLI |
| node lab/discovery.mjs | 两个平台的两个本机模型都返回完整选择回执 |
| node experiment.ts | 已执行 24 次，模拟明细在 docs/trials.csv |
| node node_modules/typescript/bin/tsc --noEmit | TypeScript 5.9.3 通过 |
| Web 手工检查 | 两种模板、确认计划、跨平台执行、请求明细、快照、Git 差异、结果比较和 CSV 接口 |
| GitHub Actions | 已提供工作流，未推送或远程运行 |
| Linux | 未在当前 Windows 环境实际运行 |

## 自动回归

将源码包内容作为仓库根目录时，.github/workflows/checks.yml 会在推送、合并请求或手动触发时运行 Windows 和 Ubuntu 矩阵。它只安装锁文件中的开发依赖，不配置真实 Agent、不上传运行数据，也不要求模型密钥。当前工作区保留了起步包解压后的两层目录，没有初始化、提交或推送仓库。

## 真实 CLI 测试边界

参见 [安装和兼容性](compatibility.md)。网页与 CLI 中的 lab 模式使用测试配置。对真实收费模型、任意工程文件编辑、Git 工作树合并、真实账单和 DSH 聊天框插件没有做出可用性承诺。本地实验产生的数据会保留，源码包不附带临时 HOME、个人配置、运行数据库或下载的 CLI。
