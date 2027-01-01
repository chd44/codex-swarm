# Changelog / 更新记录

## 3.5.9 · 本地候选版

- 分离 Windows 解释器启动消息和脚本标准错误，保留各 64 KiB 的输出限制。
- 隔离进程就绪后开始计算脚本执行时间。工作树合回时精确比较大目录编号。普通账户权限测试改用原生 JSON 回执和 NTFS 目录联接。兼容 3.5.8 历史任务。
- Separate Windows startup diagnostics from script stderr, time scripts from worker readiness, preserve large directory IDs and check permissions without symlink privileges.

## 3.5.8 · 本地候选版

- 修复反例中 itemgetter 选取和排序、只读快照文件逐行迭代、继承类常量的读取与副本隔离。
- 断言失败时保留消息。预检统一拒绝裸 except、星号解包赋值和无参数 raise。兼容 3.5.7 任务。
- Restore itemgetter, line iteration and inherited constants in reviewer cases. Preserve assertion messages and reject unsupported syntax before execution.

## 3.5.7 · 本地候选版

- 修正反例生成器对首个数据源和外部变量的求值时机，保留短路求值与局部循环变量。
- 修正共享容器的增强赋值，补测错误预期无法通过审查。保留 3.5.6 已完成任务的查看和回放。
- Fix generator evaluation order and mutable container updates in reviewer cases. Verify both correct and incorrect expectations.

## 3.5.6 · 本地候选版

- 反例开放标准库值与项目公开接口、常用循环和位置参数展开。过滤注解求值，保留原系统隔离和独立回执。
- 补齐历史版本、登记结构与 Windows 命令移交，修订路径、输出上限与文件占用处理。
- Linux 按需读取标准库与共享库，链接改动在交付阶段明确提示。改进工作树丢弃说明。
- Local candidate for case compatibility, verified launcher handoff, read-only runtime dependencies and platform consistency.

## 3.5.5 · 本地候选版

- 核对历史版本身份，安装登记优先。兼容两份 3.5.3 和本地 3.5.4 的已完成任务、侧栏和离线回放。
- 反例使用受限 Python 语法，独立接收进程汇总项目调用和异常。结算须有完整的正常结束记录和成功退出码。
- 首次拒派后可先预览再凭短时票据确认丢弃副本。损坏的完整日志行、嵌套 Git 仓库和安装配置类型错误会给出具体提示。
- Local candidate covering previous desktop upgrades, restricted case evaluation, review evidence, confirmed discard after a rejected first dispatch, and input validation.

## 3.5.4 · 本地候选版

- 派工未受理可重派。独立写入、返工、联合验收和清理提前检查基线、暂存区及审查结论。
- 固定检查实际失败后可以退回。反例校验统一处理负零，检查诊断完整性，保留构造错误的人工确认。
- 修复侧栏回执、派工连线、估算用量、安装权限及命令参数错误。保留 3.5.3 的侧栏首帧优化、可见绘制确认与 Windows UTF-8 标准输入。
- Local candidate for testing dispatch recovery, worktree integrity, review evidence, usage and sidebar compatibility.

## [v3.5.3](https://github.com/chd44/codex-swarm/releases/tag/v3.5.3) · 2026-12-31

- Start the first sidebar read alongside artwork decoding once the host allows the panel to expand. Refresh stale snapshots on return and acknowledge only a visible, rendered frame.
- Add `--command-stdin` for one UTF-8 JSON operation. Windows workers can register and deliver results without creating or removing temporary command files. Existing command inputs and host approval checks remain available.
- 优化侧栏首帧加载。宿主允许展开后并行读取进度和加载图像，回到前台时重新读取过期快照，只在可见画面完成绘制后确认首帧。
- 新增 `--command-stdin`，Windows 工蜂优先用 UTF-8 管道登记和交付，省去创建及删除临时操作文件的步骤。保留原有参数和宿主审批机制。

## [v3.5.2](https://github.com/chd44/codex-swarm/releases/tag/v3.5.2) · 2026-12-31

- Keep the native board link when a recently expanded sidebar confirms its final frame within 11 seconds of the last state write. Read-only queries and explicit replay exports skip the wait.
- Clarify how to check the first frame when a chat is in the background. Add a regression test for a delayed final acknowledgement.
- 修复内置侧栏仍在同步时过早生成 HTML 回放的问题。任务结束后，近期已展开的看板最多有 11 秒确认最终画面。只读查询和主动导出回放无需等待。
- 补充后台对话的首帧检查说明，新增最终画面延迟确认的回归测试。

## [v3.5.1](https://github.com/chd44/codex-swarm/releases/tag/v3.5.1) · 2026-12-31

- On Windows, recognize extended drive paths saved by the Codex CLI when the local marketplace matches the installed directory. Unrelated registrations are still rejected.
- Print Windows package paths in UTF-8 so the archive check can read paths containing Chinese characters.
- Publish offline HTML replays on Windows with a same-directory rename. The export no longer requires hard links and never overwrites an existing replay.
- 修复 Windows 侧栏安装时误判本地插件市场路径的问题。安装器会核对目录是否相同，仍会拒绝其他目录。
- 打包脚本在 Windows 上用 UTF-8 输出路径，修复中文路径导致的打包自测失败。
- Windows 导出离线 HTML 回放时改用同目录重命名，在禁止创建硬链接的环境中也能保存，已有文件不会被覆盖。

## [v3.5.0](https://github.com/chd44/codex-swarm/releases/tag/v3.5.0) · 2026-12-30

- Native Windows, Linux and macOS now share one [full ZIP](https://github.com/chd44/codex-swarm/releases/download/v3.5.0/codex-swarm-v3.5.0-desktop.zip). Git worktrees, isolated Python checks, independent review and confirmed application are available on supported hosts. If the isolation probe fails, write plans stay disabled.
- Verified Windows 10 Enterprise 22H2 x64, Windows 11 Enterprise 26H2 x64, Windows 11 Enterprise ARM64, Windows Server 2025 x64, Ubuntu 24.04 x86-64 and ARM64, and macOS on Apple silicon. Windows 11 on Arm can use a matching native ARM64 interpreter for restricted checks initiated from x64 Python.
- Since 3.1.3, compatible sidebar upgrades preserve running tasks. Finished boards can reopen in their original chat or use a private offline replay when a final view is missing.
- Windows 原生、Linux 和 macOS 共用一个完整包。Windows 无需 WSL。通过系统自检后，可在独立工作树中写入代码，执行隔离检查、反例和独立复核，确认版本后再合回。隔离不可用时保留只读协作。
- 新增对 Windows 普通账户和 ARM64 兼容模式的处理。Windows 与 Linux 已通过离线验收，真实 Codex 桌面侧栏和会话仍待验证。升级侧栏时保留旧任务，支持在原聊天重开看板和离线回放。

## [v3.1.3](https://github.com/chd44/codex-swarm/releases/tag/v3.1.3) · 2026-12-29

- Native Codex workers and independent review with a read-only desktop sidebar. Close the tab without expanding a second board in the chat. Reopen the same run from a message link.
- Includes a standalone macOS sidebar installer, separate render receipts for automatic and linked views, and a corrected status for accepted read-only work.
- 新任务默认在右侧展开像素蜂巢，关闭后只留链接。原聊天可重开同一次任务并回放。已验收的只读任务不再显示待合回。
- macOS 安装器支持首次安装，无需预装候选版。纯技能 ZIP 保留独立分发。

## [v3.0.0-rc.3](https://github.com/chd44/codex-swarm/releases/tag/v3.0.0-rc.3) · 2026-12-28 · Prerelease / 候选版

- Open the read-only pixel dashboard in the Codex desktop browser pane when an authorized plan starts. Reuse the run’s viewer and acknowledge the rendered state.
- Stay in chat if the pane is unavailable. Use `--no-panel` to opt out. No external browser launches.
- 启动已授权的蜂巢计划时，在 Codex 右侧自动展示工蜂活动和回放。同一任务复用看板，页面渲染后回报进度。
- 查询状态和历史不弹窗。可以禁用看板。无法展示时继续在聊天处理，绝不改开外部浏览器。

## [v3.0.0-rc.2](https://github.com/chd44/codex-swarm/releases/tag/v3.0.0-rc.2) · 2026-12-28 · Prerelease / 候选版

- Delegate from the lead Codex chat. Track native workers and replay handoffs on a read-only pixel board.
- Keep a frozen Git snapshot and pinned checks. Ask a fresh reviewer for counterexamples and inspect gaps before approval.
- Keep original and corrected test evidence. Block review if macOS restrictions are unavailable.
- 聊天直接派工。像素看板保留实时观察和回放，控制移到聊天。
- 盲审工蜂设计反例，蜂后在冻结副本上受限执行，核对证据缺口后再验收。
- 保留测试原件和修正版。仅适用于支持受限检查的 macOS 环境。2.3.3 继续作为稳定版。

## [v2.3.3 · build132](https://github.com/chd44/codex-swarm/releases/tag/v2.3.3) · 2026-12-26

- Verify physical line numbers and question labels across multiple answers from the same worker. Reject misplaced or ambiguous evidence and allow adjacent separators on complete fields.
- Schedule grouped read-only rosters, pass reports to downstream roles, and keep worker sessions temporary. Preserve local receipts when a run is interrupted and hold unresolved requests.
- Reduce duplicated worker instructions and scope startup catalogs to the role and workspace.
- 核验同岗多题的行号和标签，拦截错位、歧义和截断的引用，允许完整字段带上相邻分隔符。
- 支持只读分组与跨组交接，使用临时会话和本机回执。中断后无法确认的请求保留待核对。
- 减少重复任务说明，按岗位与工作区精简启动内容。

## v2.3.2 · build131 · 引文边界与启动上下文候选 / Unreleased

- Accept adjacent delimiters on complete, disjoint field citations. Keep repeated read-only batch tables stable and retain each worker’s original instruction.
- 按原文位置核对带分隔符的完整字段，仍拒绝截断、错位和重叠。只读批次共用一致的题面排列，各岗保留本人原文和职责。

## v2.3.2 · build130 · 复核与公共前缀候选 / Unreleased

- Bind split citations to whole values and ordered fields. Check the original passages independently of claim count. Put shared batch instructions before per-role details.
- 复核检查完整引文和紧凑记录的字段位置，登记按原要求核对。相同批次优先排列公共内容。保持独立读题与会话隔离。

## v2.3.2 · build129 · 岗位启动精简 / Unreleased

- Scope connector, search and automatic skill instructions to the member session. Keep planning, local tools, handoffs and independent review intact.
- 限定工作区的成员按会话关闭应用连接与网页搜索，可能存在项目技能时保留自动技能目录。独立项目审查沿用无工具要求。全局配置不变。

## v2.3.2 · build128 · 输入精简候选 / Unreleased

- Share repeated wording across explicitly assigned read-only rows while retaining every value and the worker's verbatim line. Deduplicate handoff addresses and review configuration keys.
- 固定分组的同类题面共用句式，逐行保留全部数值，本岗保留原文。精简无主动发信权限岗位的交接名单和复核配置表。验收依据、通信权限和调度保持原样。

## v2.3.2 · build127 · 本地协作候选 / Unreleased

- Use local receipts for recovery, limit grouped roster context to collaborators, identify direct reports by role ID, and verify repeated text against an explicit answer line.
- 本地重开不再查询账户和远端历史。按直接协作关系展示分组岗位，交接按编号定位。主答重复短语可指定原答行，仍须通过原文、唯一性和重叠检查。

## v2.3.2 · build126 · 未通过首测 / Unreleased

- Check original turn status and thread-scoped usage independently on restart. Preserve ephemeral sessions, flag response conflicts and refuse automatic retries for unresolved submissions.
- 中断后按原会话核对轮次和用量，只接回证据完整的只读工作结果。用量估算与结算分开，未知请求不自动重发。

## v2.3.2 · build125 · 离线候选 / Unreleased

- Enforce ephemeral Codex threads at the transport boundary. Recover completed text-only deliveries from local journal receipts without creating sidebar chats.
- 强制临时会话，在运行目录保存原轮次的结束凭据。中途无结束凭据的请求不自动重发。

## v2.3.2 · build124 · 真实首测受阻，已停用候选 / Unreleased

- Persist primary request identity before transport, read verified historical answers on restart and flag unresolved usage without replaying unknown work.
- 重开时核对原只读会话，明确展示未决请求和中途用量。未知请求不自动重发。

## v2.3.1 · build123 · 离线修复 / Unreleased

- Return a reserved isolated reviewer to the queue when the listener disappears before turn submission. Rebuild evidence on resume and preserve unused thread IDs.
- 独立只读复核已经分配名额但尚未发送执行请求时，面板中断可归还名额并重新排队。保留空会话标识，恢复后按原始上游重新准备复核证据。build122 首测仍为受阻，未重新派工。

## v2.3.1 · build122 · 本机候选 / Unreleased

- Preserve the original isolated read-only execution during listener loss. Drain submitted turns under the same lock, then resume downstream work. Persist cumulative usage cursors with the run ledger.
- 限定工作区的只读面板异常退出后，在途结果由原进程独立收取。重开按原预算接续，未确认结果不自动重发。累计用量按会话去重，缺失回执仍显示未知。

## v2.3.0 · build121 · 离线开发 / Unreleased

- Merge build120 with the fixed read-only grouped scheduler. Reject invalid routes and account for accepted main-turn messages in retry previews and execution.
- 固定只读名单按组轮转。重跑同步处理已接收工作留言的下游岗位，保留无关组的结果。真实分档压力测试尚未执行。

## v2.2.2 · build120 · 本机候选 / Unreleased

- Record the planner's selection, defaults and origin before starting its thread. Bind the disclosure and review to that launch.
- 复核员独立登记后可区分默认、聊天继承和手动同值。离线重启实验验证新进程加载的状态，历史任务不补写证据。

## v2.2.2 · build119 · 离线候选 / Unreleased

- Free multi-worker reviews register independent passages before binding the verified task owners. Preserve planner settings separately from worker evidence.
- 自由分工的多岗复核先登记原文摘录，再核实责任归属。规划岗配置单列。保留 build118 首次失败，尚无本版真实盲测成绩。

## v2.2.2 · build118 · 本机候选 / Unreleased

- Join the v2.2.1 assignment and reviewer fixes with local private-scratch, scheduling, delivery and diagnostic fixes.
- Verify distinct scratch receipts at dispatch and handoff. Expose the evidence level without granting command access.
- 整合问题归属、局部纠错和复核异常处理，以及只读实验、引擎职责、通信边界和项目阻断诊断。临时目录逐岗核实，允许临时写入不会自动授权共享命令和输出。

## v2.2.1 · build113 · 本地候选 / Unreleased

- Primary questions belong to covered workers. An eligible planner can correct only rejected owner IDs before dispatch, within the current budget.
- Distinguish prescribed checks, supplemental verifier failures and incomplete receipts. A failed first-pass probe remains blocked.
- 主问题仅允许受独立复核的执行岗负责。普通模式在派工前可按预算局部修正错误归属，保留首次记录。
- 区分指定检查、复核员补充检查和证据不全。严格首测失败保留原判，不自动归责作者。

## [v2.2.0 · build112](https://github.com/chd44/codex-swarm/releases/tag/v2.2.0) · 2026-12-23

- Eligible read-only work can resume after an interrupted start. A request with uncertain delivery stays on hold.
- With project controls enabled, a failed check can return to the original writer for a bounded repair. Unaffected work stays in place. Strict single-pass review disables repairs.
- Reviewers can check exact text, command outcomes and numeric values against the original files. New runs can use `--workspace-only` to restrict file access.

- 确认未发出的只读任务可在预算内恢复，送达状态不明时停止自动重发。
- 启用相应项目控制后，可以把失败的检查退回原作者，只重新验证受影响的交付。严格首测不允许返工。
- 支持逐字核对、命令结果回查和表格数字索引。新任务可用 `--workspace-only` 限定工具的文件访问范围。

[Upgrade guide](https://github.com/chd44/codex-swarm/blob/1d4e015b6e3d7ca555e610a9a7fb4c1f6eac834a/README.md#quick-start) · [升级说明](https://github.com/chd44/codex-swarm/blob/1d4e015b6e3d7ca555e610a9a7fb4c1f6eac834a/README.zh-CN.md#快速安装) · [项目审查](https://github.com/chd44/codex-swarm/blob/1d4e015b6e3d7ca555e610a9a7fb4c1f6eac834a/docs/PROJECT-REVIEW.md)

### build112

为终审附加由冻结表格生成的可回查数值索引。按十进制精确排序、合计并注明文件与实际行号。仅提供完整且可复算的索引，未增加额外投票、执行权限或重试轮次。

### build111

为原样复制增加可选的冻结来源与目标行约束，交接和终审从原件重新计算，拒绝遗漏标点、来源冲突、错行和越权。新增文件返工由旧轮次与实际工作树共同核实。

### build110

在受控开发岗提供逐字核对完整行的只读工具，绑定本人交付、原件、实际位置和版本。无需正则或临时脚本。保留原始计算、真实执行结果、独立复核与严格首测要求。

### build109

允许直接负责且已有完整读取权限的独立复验岗核对原作者返工前的交付、执行回执与命令输出。受限交接校验缺失、替换和重复。普通成员不获得额外权限。

### build108

返工前单独绑定原件、命令、编辑顺序、报告和代码版本。独立终审能查原失败及新交付，首次命令输出和完整旧差异只保存在当前进程。缺失原始记录时停止，不能凭摘要补签。

### build107

常规开发岗按结构化答复区分已完成、原岗可返工和需要协助。仅当同轮真实失败、权限和预算均核实才交回原工作树。缺少回执、未授权或状态不明时停止。严格模式不启用。

### build106

限定未提交的会话恢复。常规项目支持按真实失败回执退给原工作树，保留无关提交和复核，争议由独立新会话核验。首次和纠错后完成分开记录，严格模式不增加返工。

## v2.1.0 · build105 · 未发布 / Unreleased

固定只读计划可显式逐岗授权文字原件，启动、验收和恢复时核对原件、目录和回执。执行岗拿到自己的原文，复核岗独立登记后才收到核验材料。未经批准的读取或命令仍按旧规则拒绝。

## v2.1.0 · build104 · 未发布 / Unreleased

项目首轮逐项核对原生编辑的开始、完成状态、工作区和已授权输出。拒绝无回执、重复编号或先失败后成功的编辑。多行写入优先使用结构化补丁，测试和交付差异独立核查。

## v2.1.0 · build103 · 未发布 / Unreleased

新任务可用 `--workspace-only` 约束普通岗位及会话恢复时的工具目录，确认权限后才发出任务，记录回执。区分规划实现建议与用户原文，受控快照退回缺陷必须绑定用户段号或其他可核实的依据。

## v2.1.0 · build102 · 未发布 / Unreleased

终审对照程序实测的文件长度、读取回执及字节差异。并行开发岗从用户已共享的原文获取相关接口条款，核实组合边界，不传递对方的工作内容。

## v2.1.0 · build101 · 未发布 / Unreleased

区分输入前提、交付要求和需用户回答的决定。项目终审按完整证据选取片段，程序复核原始选择。普通任务和回信在连接后再次核对限额与暂停，旧连接不能代替新请求。

## v2.1.0 · build100 · 未发布 / Unreleased

让受控岗位和解释器预检复用同一份最小系统权限。只识别经核对的系统 Python 运行文件，保留隔离路径。诊断优先报告实际导致退出的错误。

## v2.1.0 · build99 · 未发布 / Unreleased

模型执行和消息投递前必须保存调度记录。记录保存失败即暂停，恢复不能把实际已发送的任务当成未投递。只读资料副本按历史记录保留，完整清理前重新核对目录和原件。

## v2.1.0 · build98 · 未发布 / Unreleased

受控岗位仅可访问最小系统运行环境和本岗目录。按授权清单为资料岗建立独立只读副本，验收时逐字节复核。临时会话关闭账户记忆的自动使用与生成。

## v2.1.0 · build97 · 未发布 / Unreleased

严格快照退回要求说明反例来源与适用范围。统计量自检从原件独立核算，增加脱敏异常分类。兼容检查逐个记录入口、实际通信方向、转交依据和失败。

## v2.1.0 · build96 · 未发布 / Unreleased

锁定工作流按原文实测字节数与物理行数，交付核验时复算。保留完整原件优先，避免将目测的数据规模当成自测标准。

## v2.1.0 · build95 · 未发布 / Unreleased

新逐项复核须说明有无影响答案的缺失前提，未核对或前提未定时停止放行。原始意见与引文证据分别保留，历史结论沿用原版本查看。

## v2.1.0 · build94 · 未发布 / Unreleased

严格首测在执行岗交付时核验本轮操作、原件与改动，失败不会显示完成或触发转交。等待澄清也会停止已失败的首测。开发岗从原要求推导自测预期。

## v2.1.0 · build93 · 未发布 / Unreleased

普通与锁定并行分工使用同一套接口约束说明。按明示属性核验内容，仅在现有约定直接以值为条件时沿用原有条件语义。

## v2.1.0 · build92 · 未发布 / Unreleased

核验并区分工作区、私有登记和原仓库的物理目录。按授权交付路径列出初始文件状态。命令回执不完整且执行失败时优先指出失败项。

## v2.1.0 · build91 · 未发布 / Unreleased

记录启动和独立登记后的实际交接内容摘要。锁定项目的开发岗各自登记 Git 工作树，原仓库仅提供基线。新增岗位只读核对改动入口。

## v2.1.0 · build90 · 未发布 / Unreleased

用户原文与登记人的解释分开传递。限制文件访问时，另行检查岗位交接是否也被明确禁止。阻断报告指出首个失败操作的顺序和脱敏类别。

## v2.1.0 · build89 · 未发布 / Unreleased

区分用户追问与历史交付。按岗位和原问题核对面板确认回执，首轮复核不再提示重跑。锁定流程内的开发岗和复核岗使用一致的 Node 路径解析方式，不开放上层工作目录。

## v2.1.0 · build88 · 未发布 / Unreleased

锁定流程在临时 Git 索引和临时对象库构造审查快照。交付前从来源重建核对。审查员分别获取服务展示文本、运行目录核对和命令终态。自动对照原件和快照字节，交付时复核审查与工作岗位的身份隔离。

## v2.1.0 · build87 · 未发布 / Unreleased

分配原文时不再重复推测运行权限。原件与上游交付分别列明，复核仍受实际依赖和隔离限制。

## v2.1.0 · build86 · 未发布 / Unreleased

已锁定的写入项目直接分配用户原文，不能由规划岗改写业务定义。程序提供原件片段索引与联合快照构建依据。

## v2.1.0 · build85 · 未发布 / Unreleased

分开验证原文补充段号和文件行号。保留成功静默检查的状态回执，区分内容证据、无输出和缺失。新增脱敏故障诊断。

## v2.1.0 · build84 · 未发布 / Unreleased

审查等待按有效回答活动计时，保留总上限。原文主段与补充材料分别定位。

## v2.1.0 · build83 · 未发布 / Unreleased

分开程序约束和岗位职责，按实际授权交接证据。修复六场资格汇总的去重变量冲突。

## v2.1.0 · build82 · 未发布 / Unreleased

项目工作流绑定责任、流程及证据。新增受控操作复核与裁决复查。见 docs/PROJECT-REVIEW.md。

## v2.1.0 · build81 · 未发布 / Unreleased

按运行环境和代码快照隔离服务，空面板首次派工与休眠唤醒均先核对身份和动态工具能力。旧记录无匹配依据时仅可查看。见 docs/RUNTIME.md。

## v2.1.0 · build80 · 未发布 / Unreleased

只读依赖清单、能力复核、具名目录权限及操作摘要。

## v2.1.0 · build79 · 未发布 / Unreleased

- [项目审查](https://github.com/chd44/codex-swarm/blob/1d4e015b6e3d7ca555e610a9a7fb4c1f6eac834a/docs/PROJECT-REVIEW.md)增加按岗位核对的原件、服务隔离权限和实际命令记录。
- 在已有预算内允许修正未执行岗位的职责说明，另开独立会话复核。出现业务疑问时先保留答复入口，继续不受影响的工作。
- 旧版运行须使用对应版本。本地开发候选，未安装或发布。

## v2.1.0 · build78 · 未发布 / Unreleased

- 项目审查从原件行号提取依据，为分工核对提供实际调度和快照安排，整体复核增加按轮次核对的执行记录。
- 分工缺口直接阻断，禁止要求用户代替规划岗修复。当同一轮读取通知矛盾时，禁止沿用该轮证据。
- build77 的混合项目首测未过。此修订需要重新进行独立盲测，不能沿用之前的合格场次。

## v2.1.0 · build77 · 未发布 / Unreleased

- [项目审查](https://github.com/chd44/codex-swarm/blob/1d4e015b6e3d7ca555e610a9a7fb4c1f6eac834a/docs/PROJECT-REVIEW.md)支持独立拆题、核对分工和全局验收。仅对指定项目材料启用。
- [中断恢复](https://github.com/chd44/codex-swarm/blob/1d4e015b6e3d7ca555e610a9a7fb4c1f6eac834a/docs/D10-RECOVERY.md)增加重跑预览与保留独立工作树续做，拒绝过期确认。
- 旧运行需在对应版本查看和继续。本候选未安装或发布。

## v2.0.0 · build76 · 未发布 / Unreleased

Read-only teams now register requirements before reviewing evidence. Reviewers submit one structured result. Joint code reviews include the Git diff from the shared baseline. Resume an existing run with its original engine, including the original package version.

- 只读独立复核需要在派工前提供 `--task-contract`。复核岗先按原文独立登记，再查看交付与证据，最后提交一份完整结论。
- 经 `--operation-grants` 明确授权的只读命令由执行器计时。同一操作的重复请求共用记录，结果未知时禁止自动重放。
- 多工作树联合复核提供共同基线到联合快照的差异，限定在授权范围内。
- 版本号参与引擎身份校验。旧任务请用创建时的原版本继续，包括 v1.11.0 的 build76。详见[核心说明](https://github.com/chd44/codex-swarm/blob/1d4e015b6e3d7ca555e610a9a7fb4c1f6eac834a/docs/CORE-V2.md)。

### 复核与通信 / Review and messaging

- 逐项复核把本人观察和回执绑定到已声明的原件。每条独立裁定，文字依据按行号从对应原件提取，缺项或版本变化不能通过。
- 已声明的看图和发信顺序、材料编号由系统核验。独立复核的内容退回须引用对应成员的原文。
- 指定转交绑定原信和独立回信轮次。复核按成员归集正文与已确认回执，后续回信单列。
- 新蜂巢的复核结论、依据和正文分开提交。系统保留原判，独立核对命令、快照、投递与文字约定，旧任务仍按原协议读取。
- 新任务通过 `swarm_send` 和 `swarm_reply` 通信，引用原文不触发投递。历史任务保留原协议。
- 只读成员的回信资格与交付验收分开。复核按消息编号关联原文和回执。详见[复核说明](https://github.com/chd44/codex-swarm/blob/1d4e015b6e3d7ca555e610a9a7fb4c1f6eac834a/docs/REVIEW.md)。

## v1.9.4 · 2026-12-17

[Demo / 实跑演示](https://github.com/chd44/codex-swarm/blob/1d4e015b6e3d7ca555e610a9a7fb4c1f6eac834a/docs/DEMOS.md#pagination) · [ZIP](https://github.com/chd44/codex-swarm/releases/download/v1.9.4/codex-swarm-v1.9.4.zip)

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

[Shared panels](https://github.com/chd44/codex-swarm/blob/1d4e015b6e3d7ca555e610a9a7fb4c1f6eac834a/README.md#shared-panels) · [共享看板](https://github.com/chd44/codex-swarm/blob/1d4e015b6e3d7ca555e610a9a7fb4c1f6eac834a/README.zh-CN.md#shared-panels) · [Changes since v1.4.0](https://github.com/chd44/codex-swarm/compare/v1.4.0...v1.5.0) · [Roadmap](https://github.com/chd44/codex-swarm/blob/1d4e015b6e3d7ca555e610a9a7fb4c1f6eac834a/README.md#roadmap) · [后续规划](https://github.com/chd44/codex-swarm/blob/1d4e015b6e3d7ca555e610a9a7fb4c1f6eac834a/README.zh-CN.md#后续方向)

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

[Review workflow / 验收流程](https://github.com/chd44/codex-swarm/blob/1d4e015b6e3d7ca555e610a9a7fb4c1f6eac834a/docs/REVIEW.md) · [Eight-worker run / 八蜂实测](https://github.com/chd44/codex-swarm/blob/1d4e015b6e3d7ca555e610a9a7fb4c1f6eac834a/docs/REVIEW.md#eight-bees) · [Bilingual replay / 双语回放](https://github.com/chd44/codex-swarm/releases/download/v1.4.0/codex-swarm-review.html) · [Changes since v1.3.5](https://github.com/chd44/codex-swarm/compare/v1.3.5...v1.4.0)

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

[English guide](https://github.com/chd44/codex-swarm/blob/1d4e015b6e3d7ca555e610a9a7fb4c1f6eac834a/README.md) · [中文说明](https://github.com/chd44/codex-swarm/blob/1d4e015b6e3d7ca555e610a9a7fb4c1f6eac834a/README.zh-CN.md) · [Run data / 实测数据](https://github.com/chd44/codex-swarm/blob/1d4e015b6e3d7ca555e610a9a7fb4c1f6eac834a/docs/HANDOFFS.md) · [Changes since v1.3.1](https://github.com/chd44/codex-swarm/compare/v1.3.1...v1.3.5)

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
