# Changelog / 更新记录

## v1.5.0 · Unreleased / 未发布

[Shared panels](README.md#shared-panels) · [共享看板](README.zh-CN.md#shared-panels) · [Roadmap](README.md#roadmap) · [后续规划](README.zh-CN.md#后续方向)

- Share one local listener per Codex home and release. Each chat and workspace binding selects its own run. Tickets, watch access, execution and shutdown stay scoped to that run.
- Load completed histories on demand. Keep unchanged polls small. Pause, budget and local Diff checks can run without a model connection.
- Retire settled execution backends after 30 seconds by default, including when a viewer is reading. A follow-up wakes the selected hive and restores context from saved results and mail. Set `--backend-idle-seconds N` on new runs.
- The listener exits when its last panel closes. Existing legacy panels keep their original code and links until they exit.

- 相同 Codex 配置目录和版本的多个看板共用一个服务。聊天和工作区各自绑定运行记录。管理票据、观看权限、执行和关闭操作按运行隔离。
- 按需打开已完成的记录。刷新时只传变化后的内容。暂停、调整预算和核对 Diff 无需连接模型。
- 工作结束后默认空闲 30 秒释放执行后端，正在查看看板也可释放。追问只唤醒选中的蜂群，使用保存的结果和通信恢复上下文。新运行可传 `--backend-idle-seconds N`。
- 最后一个看板关闭后，共享服务退出。升级保留运行中的旧面板，关闭后重新打开即可使用新版。

### Included fixes from the v1.4.1 local build / 包含 v1.4.1 本地版修复

- Reuse the registered panel and preserve it when a probe times out, loses permission or returns invalid data. Check for unregistered legacy services before reopening.
- Keep one owner per run with a lifetime lock. Verify ownership before saving or removing a registration. Start the Codex backend only after the panel can listen.
- Close unattended, settled panels after 60 minutes. Visible viewers, active or queued work, pending messages and reviews keep that panel alive. Set `--idle-seconds 0` on a new run to disable idle exit.

## v1.4.0 · 2026-12-12

[Review workflow / 验收流程](docs/REVIEW.md) · [Eight-worker run / 八蜂实测](docs/REVIEW.md#eight-bees) · [Bilingual replay / 双语回放](https://github.com/chd44/codex-swarm/releases/download/v1.4.0/codex-swarm-review.html) · [Changes since v1.3.5](https://github.com/chd44/codex-swarm/compare/v1.3.5...v1.4.0)

- Independent read-only verifiers can check the actual Git worktree snapshot before a manual apply. Revision checks stop outdated reports from approving a changed patch.
- Collect feedback before returning work to the original builder. The default is two automatic fixes per writer, adjustable with `--max-reworks`. Rechecks share the worker budget.
- Reserve recheck turns per repair, pin each group to one revision and revalidate before downstream tasks start. Failed or incomplete checks cannot approve a patch.
- Require fresh approval for edits after a manual apply, hold downstream work after discard, and offer a revision-checked recovery for interrupted repairs. Show reply shortfalls without spending recheck reservations.
- Build the source tarball and standalone ZIP with identical skill files and ZIP-compatible dates.
- The overview, handoff graph, pixel replay and GIF show code delivery, rejection, repair and approval. Long GIFs prioritize review events.
- Follow a recorded sandbox run with two builders and six reviewers. Both cross-group messages received matching replies. The reviewers caught four boundary failures and passed all 18 tests after one repair per group.

- 只读复核蜂可在合回前直接检查独立快照。代码变动后，旧结论不能批准新改动。
- 合并同一版本的退回意见，交给原实现蜂处理，再由全部复核蜂复验。每只实现蜂默认最多返工两次，可通过 `--max-reworks` 调整。返工和复验均计入工蜂预算。
- 返工时为同组复验预留轮次。同一轮只检查同一版本，下游启动前再核实。检查失败或记录不完整时不能标为通过。
- 合回后的新改动需要重新验收。丢弃工作树后，下游不再采用旧报告。返工中断可保留改动并确认复验。跨组回信缺少轮次时，会单独显示预算差额和复验预留。
- 源码包与独立技能 ZIP 采用兼容 ZIP 的固定日期，技能文件内容保持一致。
- 总览、交接图、像素回放和 GIF 显示快照交付、退回、返工和验收。长回放优先保留验收事件。
- 新增两只实现蜂、六只复核蜂的双语离线实测回放。两封跨组信都收到匹配答复。首验找出 4 处边界错误，两组各返工一次，复验 18 项全部通过。

## v1.3.5 · 2026-12-12

[English guide](README.md) · [中文说明](README.zh-CN.md) · [Run data / 实测数据](docs/HANDOFFS.md) · [Changes since v1.3.1](https://github.com/chd44/codex-swarm/compare/v1.3.1...v1.3.5)

This release includes the work tested locally in v1.3.2–v1.3.4. The previous public release was [v1.3.1](https://github.com/chd44/codex-swarm/releases/tag/v1.3.1).

- **Install a single folder.** The skill now contains its own launcher, version metadata, Node modules and artwork. ZIP extraction and copying the skill no longer require a link to the parent repo. The original checkout command `python3 scripts/swarm.py` still works. A new panel saves its loaded version before exposing the session.
- **Start collaborators together.** The queen can write shared rules once, refer to duties by their original IDs and group independent read-only senders with their recipients. Validated groups can start before the rest of the plan arrives. Writes and dependent tasks wait for full validation.
- **Track each message.** Progress messages are saved locally. Confirmed read-only peers can exchange progress during planning. A matching numbered reply is tracked separately from delivery to a running turn. Missing receipts stay visible.
- **Recover after interruptions.** Unsent messages keep their content and failure reasons. Uncertain deliveries require review. Replanning never silently forwards pending messages to a new roster. Repeated member reports are deduplicated while individual questions and replies are retained.
- **Export replays.** GIF export keeps the last step, applies worker focus before sampling and holds the selected speed throughout export. Tests cover the 100-step boundary and a decoded 200-step example.

本次合并了 v1.3.2 至 v1.3.4 的本地测试成果。上一公开版本为 [v1.3.1](https://github.com/chd44/codex-swarm/releases/tag/v1.3.1)。

- **单目录安装。** 启动器、版本信息、运行脚本和素材随技能一起分发。解压 ZIP 或只复制技能目录都能使用。原来的源码命令 `python3 scripts/swarm.py` 继续可用。面板开放连接前会先写入实际加载的版本号。
- **收发双方一起启动。** 蜂后只写一次共用指令，按原编号引用职责，为互相交接的只读工蜂安排启动顺序。独立只读分组通过校验即可派工。写入和依赖任务等完整计划校验通过。
- **逐封核对。** 进度消息先保存。已确认身份的独立只读工蜂可以在规划期间通信。面板区分送达和编号回执，缺少回执时保留提示。
- **中断后可查。** 未送达消息保留正文和原因。投递结果不明时留给用户核对。重新规划不会把待发消息自动转给新名单。相同成员报告去重，独立问题和答复保留。
- **GIF 回放。** 导出会先按选中工蜂筛选，再抽样、保留最后一步，并锁定开始导出时的速度。新增 100 步附近的边界测试和 200 步输入的实际解码检查。
