# 开发与发布检查

在仓库根目录运行以下命令。

~~~sh
npm ci --ignore-scripts --no-audit --no-fund
npm run typecheck
node --test
git diff --cached --check
git status --short
~~~

提交工作流改动时同时检查 DSH 命令、审批、取消、桌面报告和已有任务兼容性。桌面集成测试为 `node lab/dsh-weave.mjs`，需要另装项目内 DSH CLI。Windows 与 Ubuntu 自动回归配置位于 .github/workflows/checks.yml。

不要提交 .agentweave、.local-archive、个人配置、模型权重、真实项目报告或凭据。docs/evidence 只放经核对的公开样例。请在发布前检查暂存清单、第三方许可与项目授权方式。仓库暂未指定开源许可证。
