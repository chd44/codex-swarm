# Dashboard and command reference

[Back to the English guide](../README.md) · [简体中文](../README.zh-CN.md)

The v2.3.3 dashboard uses Chinese labels. Match the English descriptions in the guide to the controls below.

| English guide | Dashboard |
| --- | --- |
| Choose model and retry | 选择模型并重跑 |
| Diff | 查看改动 / Diff |
| Apply reviewed changes | 合回已审阅的改动 |
| Overview | 总览 |
| Message board | 留言板 |
| Members | 成员 |
| Hive and replay | 蜂巢与回放 |
| Mailbox | 一封一行 |
| All members | 全部成员 |
| Back to all | 返回全部 |
| Full timeline | 完整时间线 |
| Group by conversation | 按通信链 |
| Usage limits | 用量保护 |
| Code review | 代码验收 |
| Keep changes and request another review | 保留改动并重新验收 |
| Delivered during planning | 定稿前送达 |
| Download GIF | 下载 GIF |
| Use the default Swarm model | 使用 Swarm 默认模型 |
| Storage | 数据管理 |
| Eligible for cleanup | 可清理 |
| Show all | 查看全部 |
| Keep indefinitely | 永久保留 |
| Remove large files only | 仅清大文件 |
| Delete entire hive | 删除整个蜂巢 |
| Diagnostics | 运行诊断 |
| Message timing | 通信耗时 |
| Usage | 用量 |
| How credits are calculated | 积分怎么算？ |
| Other runs in this workspace | 同一工作区的其他任务 |

The mailbox shows four messages per page, most recent activity first. A member’s filter includes messages they sent or received. Mentions alone do not count. Select the other participant to follow the conversation, or **Back to all** to return to your previous page. When the mailbox is empty, the full timeline opens by default.

## Chat shortcuts

| Send in Codex | Result |
| --- | --- |
| `$codex-swarm 打开` | View this chat’s bound hive in this workspace |
| `$codex-swarm 历史` | List this workspace’s hives and mark the current one |
| `$codex-swarm 打开 20261214-071012-abcdef` | Replace the sample ID to view an exact run without switching |
| `$codex-swarm 接回 20261214-071012-abcdef` | Select the hive for future follow-ups without sending work |
| `$codex-swarm 诊断` | Inspect the current run without starting work |

## Worker messages

Keep the Chinese keywords exactly as shown. Replace the example recipient, message or ID as needed. Each example goes on its own line.

| Purpose | Example |
| --- | --- |
| Send progress during a turn | `发送 @review Please check the boundary case.` |
| Reply using the supplied message ID | `回执 <id> All eight tests passed.` |
| Request a read-only helper at the end of a final answer | `@coordinator 请求增援 Verify the data source.` |

Start a new line with `@review Please check` in a final answer, or `发送 @review Please check` for a progress update. Put all recipients first. Both `@one @two Check @three’s report` and `发送 @one @two Check @three’s report` reach only `one` and `two`. The message keeps the original wording. A name in prose never adds a recipient. Wrap quoted addresses in paired quotation marks, Markdown blockquotes or code.

If the opening list includes your own handle, the panel treats that line as a copy of a message addressed to you. It stays in your report without forwarding to anyone. To forward it deliberately, use `发送 @one @two Check the result`. Only the other members receive it.

A numbered receipt applies only to a message injected into the current turn. For a standalone reply turn, answer directly. The engine associates the answer with the letter.

Workers can start a report with `[环境受阻]` (blocked by the environment), `[部分完成]` (partially complete), `[等待协助]` (waiting for help) or `[执行失败]` (execution failed). A message marked **已送达 · 未回执** was delivered without a confirmed reply.

The live graph spaces arrivals at the same recipient without delaying message delivery. Dense historical paths fade until hovered or focused. Dark green nodes show who is working and the badge names the activity.

## Screenshots

### v2.3.3 · Two warehouses / 两仓盘点

These are screenshots of the v2.3.3 dashboard with an offline [sample plan](demos/warehouse.mjs). The connection indicator and replies come from the fixture. The fixed planner appears alongside five assigned roles. Only two roles can run at once.

截图来自 v2.3.3 看板。连接状态和回复由[本地模拟](demos/warehouse.mjs)提供。看板成员包括固定分工的蜂后和 5 个岗位，同时最多执行 2 个岗位。

**Overview / 总览** · The hive shows who received work. The list shows which checks passed. / 蜂巢显示派工，右侧成员列表显示复核结果。

![v2.3.3 overview with two groups and a two-slot limit](media/v233-overview.png)

**Review details / 复核详情** · Select the East reviewer. The two entries link stock and capacity to separate answers from the same worker. / 选择东仓复核员，查看同一工蜂的现货和库容分别对应哪条证据。

![v2.3.3 reviewer matches stock=59 and cap=84 to separate questions](media/v233-review.png)

[Try the interactive example / 打开交互示例](DEMOS.md#offline)

### v1.9.4 · Historical pagination review / 历史分页验收

![Review overview](media/v194-overview.png)
![Retry impact](media/v194-retry.png)
![Pagination patch](media/v194-diff.png)
