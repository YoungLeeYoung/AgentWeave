# Phase 1 交接完整性复核

依据开发路线图的六类必需机制，验收范围为支持 V1 的受控工程。Windows、Node 24.22.3，离线基线 171/171，补充原生回合测试后 172/172。未连接真实供应商、DSH 桌面或 Codex。

| 要求 | 实现及复现 |
| --- | --- |
| 统一上下文、版本、事件来源与冲突 | [协议](task-context-v1.md)，test/task-context.test.mjs 验证序列化、父哈希、重复命令、过期版本和非法转换 |
| 按接收方交接 | [适配边界](phase-1c-handoff.md)，test/project.test.mjs 的 HTTP recipients 用例 |
| 持久化与恢复 | [SQLite 检查点](phase-1d-persistence.md)，test/context-store.test.mjs 两个连接竞争及写入前、写入后、验收中崩溃 |
| 产物真实性与授权 | [文件解析](phase-1d1-artifacts.md)，test/artifacts.test.mjs 及工程中途篡改测试 |
| 输入筛选、摘要与预算 | [阶段视图](phase-1e-context-window.md)，test/task-context.test.mjs 检查多字节长诊断压缩、精确边界和必传项 |

## 跨模型演示

运行 `node --test --test-name-pattern="HTTP recipients" test/project.test.mjs`。本机模拟服务捕获规划、编程、返工、审查、返工、复审的六份 HTTP 请求，使用四个模型配置。每次逐项比较原始目标、约束、决策及理由、验收要求、文件范围、实际源码和版本、下一步，六次均匹配。批准后五次保留计划。第一次返工带失败证据，第二次带被拒绝版本的意见。测试不依赖共享会话。结果证明请求体交接完整，不证明模型理解或真实 API 计费。

## 原生工程边界

test/workspace-tools.test.mjs 单独模拟原生模型回合。src/agent-handoff.mjs 把原需求、计划、批准文本、验收目标和历次意见映射到审查输入，分别标明工具变更与独立验收的可见性。缺少报告或写入中断时停止，不自动重发。真实宿主仍须核验会话、回合来源及工具权限。原生回合使用内存中的证据视图，没有独立文件快照、V1 持久化或跨平台接管保证。本文未把这些能力计入受控工程以外的验收。
