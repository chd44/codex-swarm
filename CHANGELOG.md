# Changelog / 更新记录

## v1.9.4 · 2026-12-17

[Demo / 实跑演示](docs/DEMOS.md#pagination) · [ZIP](https://github.com/chd44/codex-swarm/releases/download/v1.9.4/codex-swarm-v1.9.4.zip)

Includes the changes since v1.8.0 listed below. / 包含下方自 v1.8.0 以来的各项改动。

- 普通工蜂标明受阻后不再放行下游，同组浏览器任务先验证环境。
- 蜂后给失败成员的指令明确退回。补测与原判分列，优先核对同轮最终回执，同会话减少重复摘要。
- Preserve prior review decisions, reject undeliverable coordinator mail and gate shared browser tests on a pilot.

## v1.9.3 · Local preview / 本地预览

- Build 5 requires two heavy units for automatic speedups and grades snapshot findings before repair.
- 第五构建提高自动并行门槛，区分建议、有证据的缺陷和受阻情况。建议保留在验收记录中，固定回归仍须完成。
- Build 3 selects direct work, independent checks or parallel planning from task facts. Preview the choice without dispatch.
- 第四构建按工作量和并发条件选择分工。自动并行开发使用独立工作树，验收失败显示摘要，已纠正的自测脚本可在同版限次复验。
- 第三构建加入三档选择和理由预览。并行写入需要覆盖实际改动，漏验时进入有限纠错。
- Optional single-writer delivery with fresh adversarial and fixed regression checks, mixed code and report dependencies, and bounded plan correction.
- 可选单人开发、独立盲审和固定回归。联合验收区分工作树和只读报告。蜂后在派发前检查依赖，纠错最多两轮。

## v1.9.2 · Local build / 本地构建

- Group routine checks, recheck scoped text corrections, classify unsuccessful reviews and isolate mismatched engines.
- 普通验收合并、只读小修定向复验、复核异常分类，新任务启动前核对引擎版本。

## v1.9.1 · Local build / 本地构建

- Route new skill goals before launch and recommend available models by duty without a separate model call.
- 新任务先判断分工收益，直接处理时说明理由。蜂王按当前目录混合选型，保留用户指定与原有验收条件。

## v1.9.0 · Local build / 本地构建

- The panel distinguishes returned work, blocked reviews and execution errors. Retry previews and execution share the same rules. Independent checks still require evidence for the current revision.
- 看板区分退回修改、复核受阻和执行失败。重跑预览与执行共用判断规则，独立复核仍须核对当前版本的证据。

## v1.8.4 · Local build / 本地构建

- Plan independent evidence according to risk without a reviewer quota. Check compatible worktrees together in a private read-only snapshot. A stale or incomplete joint check cannot authorize applying a patch.
- 蜂后根据风险安排独立复核并说明理由。低风险任务可自测，相关工作树可以联合只读验收。缺少证据、冲突或版本变化时拦住合回，单项复核继续使用原返工流程。

## v1.8.3 · Local build / 本地构建

- Preview affected tasks, cleared results and reviews, message changes and conditional turn estimates in the existing retry dialog. Keep model selection intact during live updates. The execution engine, permissions and retry policy are unchanged.
- 重跑前可查看任务名单、会清空的结果与复核、留言变化和轮次估算。状态变化时刷新预览并保留已选模型。执行引擎、权限和重跑规则保持不变。

## v1.8.2 · Local build / 本地构建

- Split the slowest work by deliverable and file ownership. Start independent implementation and contract-based tests together when the baseline permits. Keep required reviews and avoid routine completion mail.
- 蜂后优先细分最耗时的工作，明确每个文件的负责人。条件允许时按已定接口并行实现和编写测试。保留必要复核，减少普通完工回信。

## v1.8.1 · Unreleased / 未发布

- Forward the full authorized goal and explicit staffing requests. The queen plans independent work in parallel and prioritizes independent checks for high-risk findings. Team size follows the work. Dispatch limits, write protection and reinforcement rules are unchanged.
- 主对话保留完整授权目标与用户指定的分工。蜂后按独立成果和验证方法安排并行工作，优先复核高风险结论。人数由任务决定。并发限制、写入保护与增援规则保持不变。

## v1.8.0 · 2026-12-14

[Release / 正式版](https://github.com/chd44/codex-swarm/releases/tag/v1.8.0) · [Changes since v1.7.0 / 版本对比](https://github.com/chd44/codex-swarm/compare/v1.7.0...v1.8.0)

- Open **数据管理** on the management panel to compare space used by history, Git worktrees and review snapshots. Pin important hives across sessions. Watch links have no storage controls.
- Preview one or more hives before cleanup. The default mode keeps history. Removing a whole hive requires a separate acknowledgement. The panel explains skipped records and checks each selection again before removal.
- The default 30-day retention rule only previews due dates. Automatic removal is off. Old records with unknown completion times keep that status.
- 管理看板新增「数据管理」。可按蜂巢比较历史、工作树和复核快照的占用，给重要蜂巢标记「永久保留」。观看链接没有管理入口。
- 支持预览并手动清理一组或多组蜂巢。默认保留历史，整组删除需另行确认。切换筛选和预览时窗口大小保持稳定。点「查看全部」可核对跳过原因，确认清理时会逐组复查。
- 默认 30 天，可修改。只预览到期情况，不自动删除，不推算老记录的完成时间。

## v1.7.0 · 2026-12-14

[Release / 正式版](https://github.com/chd44/codex-swarm/releases/tag/v1.7.0) · [Changes since v1.6.1 / 版本对比](https://github.com/chd44/codex-swarm/compare/v1.6.1...v1.7.0)

- Inspect one hive with `--diagnose` or the read-only panel dialog. Distinguish an idle backend, waiting work and retained files. Offline results are marked as saved.
- See one row per letter, select a member to browse their incoming and outgoing mail, or switch to the full timeline. Expand a letter to see recipient wait, queue and delivery, reply time and total. Missing milestones stay unknown.
- Dispatch, pause, retry and upgrade rules are unchanged. A compatible v1.6.1 service may still show the old UI until it exits. Finish pending work before reopening the hive by ID with v1.7.0.
- 在原聊天或看板检查后台连接、共享看板数量、任务、通信、复核和待合回改动。查询不唤醒工蜂，也不延长看板保留时间。
- 留言板一封一行，点成员名看个人收发，也可切回完整时间线。点耗时看等收件人、排队与投递、等待有效回执各花多久。缺少时间记录时标为未知。
- 保留原有派工、暂停、重试和升级规则。兼容的 v1.6.1 后台可能仍显示旧界面。处理完待办并让旧后台正常退出后，用原蜂巢编号重开即可。

## v1.6.1 · 2026-12-14

[Release / 正式版](https://github.com/chd44/codex-swarm/releases/tag/v1.6.1) · [Changes since v1.5.0 / 版本对比](https://github.com/chd44/codex-swarm/compare/v1.5.0...v1.6.1)

This release includes the hive history and usage features from the v1.6.0 development build below. When upgrading from v1.5.0, finish pending work and close completed runs from their old panels so the old service can exit.

本次正式版包含下方 v1.6.0 开发版的历史找回与用量统计功能。从 v1.5.0 升级时，请先处理完待办，再从旧看板关闭已完成的运行，让原后台退出。

- Share one panel service across compatible releases. When the panel protocol changes, wait for existing work to finish before replacing the listener.
- A compatible upgrade keeps the viewing link valid. After the service is replaced, reopen the same hive by ID to get a fresh link and see its saved results.
- 接口兼容的版本共用一个看板服务。接口不兼容时，等已有任务处理完毕后再由新版接手。
- 兼容升级时可继续使用原观看链接。更换后台后旧链接失效，用原蜂巢编号重新打开即可查看已保存的结果。

## v1.6.0 · Development build / 开发版 · 2026-12-14

- Reopen a hive by ID or browse the current workspace’s history from chat. View a past run without switching the current team or dispatching new work.
- Show token totals and estimated purchased credits by model and member. Flag missing or unpriced usage.
- Keep a compatible v1.6.0-preview.3 listener serving active sessions during the upgrade. Start v1.6.0 after it exits.

- 在聊天里用编号找回蜂巢，或查看当前项目的历史。查看旧任务不会切换团队或重新派工。
- 按模型和成员展示 token 总量和估算积分，标记缺失数据和未知单价。
- 升级时可复用仍在运行的 v1.6.0-preview.3 兼容服务。原服务退出后，下次启动使用 v1.6.0。

## v1.5.0 · 2026-12-13

[Shared panels](README.md#shared-panels) · [共享看板](README.zh-CN.md#shared-panels) · [Changes since v1.4.0](https://github.com/chd44/codex-swarm/compare/v1.4.0...v1.5.0) · [Roadmap](README.md#roadmap) · [后续规划](README.zh-CN.md#后续方向)

- Share one panel service per Codex home and version. Each chat and workspace keeps its own binding. Tickets, watch links, task state, budgets and shutdown apply only to the selected run.
- Open completed histories on demand. Replays, pause, budget changes and local Diff checks work without a Codex backend. Follow-ups restore the selected hive’s context from saved work and messages.
- Release a settled backend after 30 seconds, even while someone is reading. Close a settled panel after 60 minutes unattended. Configure new runs with `--backend-idle-seconds N` and `--idle-seconds N`. Setting the latter to zero disables panel expiry. Active and queued work, pending mail and checks remain protected.
- Protect each run with a lifetime lock. Preserve registrations on permission errors or timeouts. Detect an unregistered legacy process even through directory aliases such as `/var` and `/private/var` on macOS.
- Use the Codex CLI login saved in the selected home. The shared service limits inherited environment variables so later projects do not receive the first project’s temporary credentials.

- 同一 Codex 配置目录和版本的看板共用一个本机服务。聊天与工作区各自绑定运行记录。管理票据、观看链接、任务状态、预算和关闭操作只作用于选中的运行。
- 按需打开已完成的记录。查看回放、暂停调度、调整预算和核对 Diff 无需启动 Codex 执行后端。追问时从保存的目标、结果和通信恢复对应蜂群的上下文。
- 工作结束后，执行后端默认空闲 30 秒释放，正在看结果也能释放。看板默认无人查看 60 分钟后关闭。新运行可分别传 `--backend-idle-seconds N` 和 `--idle-seconds N`，后者设为 0 可关闭看板超时。运行中或排队的任务、待投递消息及待复验的工作会保留。
- 每次运行各自持有独占锁。权限不足或连接超时时保留原登记。旧服务即使丢失登记，使用 macOS 上的 `/var` 和 `/private/var` 等不同路径指向同一目录，也能识别。
- 使用对应配置目录中保存的 Codex CLI 登录。共享服务限制继承的环境变量，避免把首个项目的临时凭据传给其他项目。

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
