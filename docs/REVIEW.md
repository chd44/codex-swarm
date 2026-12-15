# Review code before applying it · 合回前验收

**[v1.4.0](https://github.com/chd44/codex-swarm/releases/tag/v1.4.0)**　[English](#workflow) · [中文](#使用方法) · [Eight-worker run / 八蜂实测](#eight-bees)

## 1.9.3 本地预览 · 怎样验收

**强耦合任务**可以用 `--write --independent` 加一个或多个 `--regression`。每项传一条已经授权、能从快照根目录直接执行的单行命令。固定分工跳过蜂后模型。开发岗沿用启动时选定的蜂后配置。两次检查优先使用可用的 gpt-6.2-sol，缺少时沿用开发模型，也可指定 `--review-model`。看板用量说明按阶段列出估算，实际成本取决于模型和返工次数。

1. 开发岗在 Git HEAD 的独立工作树交付。未提交的本机改动和忽略文件不会随基线带入。
2. 盲审在新只读会话里拿到原目标、文件清单和代码快照。系统不附上作者报告、消息历史或固定回归清单。请把固定检查单独传参，目标里已经写明的内容仍会可见。通过和退回都要报告对应的实际反例命令。会话隔离不等于操作系统级文件保密。
3. 固定回归再开新会话，逐条核实指定命令、目录和退出状态。两次检查必须针对同一版。缺依赖、命令被替换、证据缺失或受阻都会拦住合回。这里核实命令执行记录，断言质量仍需检查人员判断。
4. 正式退回交给原开发岗，在原工作树用新会话修正。两项检查都要复跑，盲审还要重跑历史反例。每轮三次调用，`--max-reworks` 限制返工，`--turn-budget` 限制总轮数。合回保留人工确认。

**新任务的快照分级**　明确要求均已通过时使用“通过”，如有非阻断偏好则用“通过 [建议] 证据及建议”。建议在看板和验收记录保留，不产生返工。只有能复现的明确违反要求才用“退回 [缺陷] 依据：具体约定｜预期：应有行为｜实际：复现结果”。格式不全、标签与结论冲突或无法判断重要风险时受阻，不能靠建议放行失败检查。分级分别记为 clean、advisory、defect、blocked。引擎核对证据、分级和格式，验收员判断语义。联合验收仍需人工处理修正，独立模式仍须固定回归和版本一致，历史任务沿用原协议。

**验收员的自测错误**　仅在固定快照中，验收员明确说明自己写错脚本，唯一失败为可识别的内联语法或断言错误，且随后运行了修正命令并成功时，才可额外开一次全新只读复验。验收员先单列“复验命令 实际修正命令”，再以“受阻 [脚本] 具体依据”结束。系统保留旧记录，核对版本，复验还要重跑修正命令。每岗每版最多一次，消耗一轮预算，不挤占排队检查。固定回归、历史反例、未知失败、缺权限和版本变化均不能这样跳过。模型对错误归因仍有可能出错。

检查失败显示工具、指纹、退出码和原因类别。`--status` 中 `reviewAttempts` 保存额外复验前的记录。摘要不复制参数和输出，原有本地验收命令及答复仍可能含敏感信息。

**普通并行任务**的联合验收保留全部等待关系，只把工作树装进快照。只读报告按来源、轮次和内容核对，上游验收也要有效。共享写入仍须分开检查。新任务默认 `--plan-repairs 2`，可改为 0 或 1。依赖缺失、重复、成环或缺必需复核岗时，一次反馈全部问题。只允许修正相关依赖或补一名缺少的只读复核员。提前完成的只读岗保留原结果。重复错误、越权修改、暂停或预算不足时不继续自动调用。规划纠错消耗派工轮数，与代码返工分开计数。

## 1.9 开发中 · 怎样读复核结果

复核蜂查出缺陷并正式退回时，成员卡显示“退回修改”。即使作者后来回信“已经修好”，依赖这次复核的任务仍要等正式复验。再次检查同一任务并通过后，卡片显示“复验通过”，回放仍能看到原退回。单个工作树和联合快照还要核对文件版本，合回仍需手动确认。共享目录的结论只对应当轮检查。

使用 `--status` 时，在 `reviews[成员编号]` 查看以下字段。

- `execution` 记录执行结果。旧记录无法区分检查受阻与执行异常时显示 `unknown`。快照准备受阻时显示 `notStarted`。
- `stage` 区分检查中、退回、受阻、执行失败、停止和通过，依次为 `checking`、`returned`、`blocked`、`failed`、`stopped`、`passed`。
- `recheck` 为真表示这次检查之前有正式退回。复验是否通过仍看 `stage`。

原始任务的 `status` 保留旧引擎的阻断语义，退回时可能仍为 `failed`。调度、诊断和看板共用 `review-state.js`。离线启动器不依赖运行中的服务，可用 `node --test tests/review-contract.test.mjs tests/launcher.test.mjs` 检查两端行为。

## 1.8.4 · 联合复核

同一个功能分给多人时，先看风险落在哪里。例如预约接口扣减了库存，页面却把失败显示为成功。让复核蜂在同一个副本里运行从提交到显示的完整路径，比重复每个人的单元测试更容易发现这个问题。

蜂后在一次分工里说明判断。复核数量由实际风险和证据决定。能从原始材料核对的工作可以提前开始。需要真实文件时，复核蜂等相关作者交付，再读取只读快照。自测、独立复核和外部统一验收分开记录。

- 选择同一提交上、各自有改动且互不冲突的独立工作树。系统在临时 Git 索引合成副本，不修改原目录、用户暂存区或任何作者的文件。共享目录的验收单列。核对主工作区有无未提交的必要输入。
- 副本根目录里的空 `.git` 用来隔离上层仓库，不属于交付。副本没有 Git HEAD 或提交历史。只读检查应避免创建临时文件，部分 shell 会为多行脚本创建临时文件，可使用解释器的内联参数。系统根据基线列出改动路径，超过 100 项时在提示中标明截断。先对照清单和实际文件检查范围。若必须查看旧内容而依据不足，报告受阻。任一检查命令失败，本轮不能放行。
- 快照通过需要实际执行检查、成功的命令记录以及匹配本版的结论。结论属于被检查的交付组合。合回仍须手动确认，先检查全部证据。若复核发现问题，按证据修正对应文件，再重跑相关复核。系统不会猜测应由哪个作者返工。
- 已经合回部分文件后，任何改动都会使原来的证据需要重新确认。保留已交付文件和旧记录，必要时以最新共同基线安排后续检查。不要把旧服务当作新版的复核入口。
- 在 `--status` 查看 `planner.review`、`reviews`、`pendingReviews` 和复核蜂的 `verdict`。共享目录和独立推理没有工作树版本保证，阅读其证据及局限。单工作树的原有流程见下文。

### Joint review in 1.8.4

The queen describes the risk and decides whether a separate reviewer is needed. A reviewer can test compatible worktrees together in a read-only export. The decision records the component revisions. Check the evidence before applying each change manually. Resolve conflicts or returned joint checks explicitly and review the corrected files again. Automatic rework applies to individual worktree reviews.

The empty `.git` directory isolates the export from its parent and is outside the delivery. The isolated export has no Git HEAD or commit history. Prefer in-memory checks because shell here-documents can need temporary files in a read-only environment. Use the change list and the actual files to check scope. The prompt flags truncation after 100 paths. Report a blocker if a baseline comparison is essential and the original content is missing. A failed command blocks approval for that attempt.

## Workflow

Start in a Git project with a commit at HEAD. Authorize isolated writes for a specific goal. The default mode stays read-only.

```text
$codex-swarm Give the shipping change to one isolated Git writer. Assign independent read-only test and code review workers. Each should depend only on the writer. Recheck after at most one fix. Leave the patch for me to review.
```

For this example set `--write --max-reworks 1 --turn-budget 6` on the new run. That funds one writer and two reviewers twice. The queen's initial planning is separate. Replies and extra tasks also use the worker budget. The default maximum is two fixes per writer. Use `--max-reworks 0` to stop on a return. You can adjust these limits in **用量保护**.

| Step | What happens |
| --- | --- |
| Build | A writer with `workspace=worktree` starts at the repository's committed HEAD. Uncommitted edits in your main checkout stay separate. |
| Hand off | Give each `assignment=verifier`, `workspace=read-only` task just the writer's ID in `dependencies`. Each gets its own export of the project files from the same Git tree used for the Diff. Ordinary dependencies pass text. |
| Check | Open **代码验收** to see the revision, each reviewer and command exit codes. Review the reported evidence. A completed command alone cannot establish correctness. |
| Fix | When all checks finish, explicit returns for the same revision go together to a new turn of the same builder in the existing worktree. All reviewers then check fresh snapshots. A blocked or interrupted check pauses this path. |
| Decide | After all reviewers pass the same patch, inspect **查看改动 / Diff** and explicitly select **合回已审阅的改动**. Applying a patch changes local files but does not commit or push them. |

Checks show up as a blue folder, a red return, an amber hold or a green approval in **蜂巢与回放**. Track either endpoint and use **下载 GIF** to export the selected view and speed. Large exports sample the timeline and prioritize review milestones. Local run files and GIFs may contain project data.

### Limits and recovery

- Two writers with three checks each need 16 worker turns for one build, one repair and two rounds of checks. Two independent letters between writers raise the total to 18. If answers are waiting for budget, **用量保护** shows the shortfall. Select the suggested total and confirm to raise it. `mailBudget` in both status views lists pending replies, reserved checks, recipients, the shortfall and the minimum total at that point. It clears when the budget no longer blocks replies. A later letter can require another turn.
- The first manual apply only covers that revision. Any subsequent change needs another review. If the old group has already left, add a read-only verifier whose only dependency is this writer. Discarding the worktree invalidates the delivery. Its dependents stay on hold until you rerun the writer or change their dependencies. Pending messages tied to the discarded worktree keep their original text and a failure reason.
- If a repair fails or stops, inspect the preserved changes. On the writer, choose **保留改动并重新验收** and check the Diff before confirming. This resubmits the current files for a fresh group check and keeps the repair count. A new edit after the dialog opens invalidates that confirmation. Restoring a session alone cannot restart the failed write.

- When the scheduler starts an automatic repair, it sets aside one turn per reviewer. Check `reservedRechecks` for those members. Only dispatched attempts appear in `turnsUsed`. Other groups and independent replies share the remaining budget. Lowering the total can pause a reserved check. An unchanged, interrupted or failed repair releases its unused reservations.
- All reviewers in one round must receive the same revision. A changed tree or missing snapshot can also invalidate a pass while a downstream task is waiting. A main-checkout conflict leaves the reviewed patch separate for manual resolution.
- To pass, a reviewer must complete at least one observed check. Every reported command must succeed. A failed command still supports a return. Missing completion, inconsistent records or a reported directory outside the snapshot block approval. Keep checks focused. An exploratory command with a nonzero exit can require a fresh check.

- Exports contain tracked files and non-ignored additions from the writer, including binary files and deletions. They exclude repository history, untracked ignored files and files outside the selected project subdirectory. Budget disk space for a separate checkout per check and round. Dependencies such as ignored `node_modules` are not copied. Use a read-only check or report a blocker.
- Changes outside the project, unsafe links, submodules, missing Git history, a missing snapshot or a changed revision stop review. An unchanged repair also stops. Inspect the worktree and use **重新验收当前版本** for a fresh review before downstream consumers start. This costs turns and preserves the number of fixes already used.
- A reviewer finishes with a single plain line matching the prompt's 12-character revision and a concrete reason. The scheduler checks the primary turn, snapshot and command records. Read the evidence yourself before applying. Missing or conflicting decisions require attention. A later mail reply cannot replace a verdict.
- Run `python3 scripts/swarm.py --status RUN_DIRECTORY` in the checkout. Check `tasks[].acceptance.stage`, `snapshot.revision`, `verdict.kind`, `reworkCount` and the budget. A task status of `done` alone describes the model turn. Check `pendingReviews` for a review or repair still being processed, even between turns. A stage of `passed` still requires your decision. Discarding a worktree deletes all its unapplied files.

## 使用方法

在有 Git 提交的项目中，明确允许实现蜂在独立工作树改代码。默认模式仍然只读。

```text
$codex-swarm 允许一只实现蜂在独立工作树修改运费逻辑。另派测试蜂和代码复核蜂，均只读且只依赖实现蜂。最多自动返工一次，总共最多 6 轮，等我手动合回。
```

对应的新运行参数为 `--write --max-reworks 1 --turn-budget 6`。第一轮实现和两项检查共用 3 轮，一次修复和两项复验再用 3 轮。蜂后初次规划另算，独立回信和增援也会占用预算。每只实现蜂默认最多返工 2 次，设为 0 时收到退回意见后等待人工处理。可在「用量保护」调整。

1. **实现**　工作区选「独立 Git 工作树」。从当前 Git 提交开始，主目录尚未提交的改动不会进入副本。
2. **交接**　每只复核蜂选「只读分析」和「独立验证其他成员成果」，依赖只勾选这一只实现蜂。它们各自得到独立快照，内容与改动对比采用同一份 Git 文件树。普通依赖继续传递文字报告。
3. **验收**　「代码验收」显示版本、成员和命令退出码。复核蜂按提示在最终答复最后写一行，带 12 位版本号和实际证据。例如 `验收 a1b2c3d4e5f6 退回 满 100 应免运费，实际仍收费`。系统核对发言轮次、版本与命令记录。命令运行成功也需要结合检查内容判断。
4. **返工**　同一版的意见收齐后一起交给原实现蜂。它在原工作树中开启新一轮，修改后所有复核蜂重新检查。另一封信不能代替验收结论。缺少有效结论、检查中断或修改后内容没变时，暂停并提示人工处理。
5. **手动合回**　全部通过后，在「查看改动 / Diff」核对文件，确认「合回已审阅的改动」才会修改主目录。不会自动提交或推送。主目录同名文件冲突时会停止。

打开「蜂巢与回放」可以追踪任意一端。蓝色文件夹表示快照，红叉表示退回，黄色感叹号表示受阻，绿勾表示通过。可按当前视图和倍速下载 GIF。长记录会抽样，优先保留验收节点。分享前请检查内容。

### 限制与恢复

- 两只实现蜂各带三只复核蜂，首验、一次返工和复验共需 16 轮。如果实现蜂各发一封需要独立回信的留言，总计需要 18 轮。回信预算不足时，打开「用量保护」，可填入建议总数，点击确认才会生效。`--status` 和 `--chat-status` 都会给出 `mailBudget`，其中 `pending` 表示待回信数，`reserved` 表示复验预留，`recipients` 列出收件人，`needed` 是缺少的轮数，`minimum` 是此刻处理这些回信并保留复验所需的总上限。解除阻塞后该字段为空，后续新信另计。
- 合回只对当时验收的那一版有效。追问后有新改动就要复验。如果原验收成员已经移除，请新增只依赖此实现蜂的只读复核蜂。丢弃工作树会使原交付作废，即使移除复核蜂，下游仍需等实现蜂重跑或由你调整依赖。涉及该工作树的待投递留言保留原文和失败原因。
- 返工中断或失败时可先检查、补全工作树，再在实现蜂详情选择「保留改动并重新验收」。核对 Diff 并确认后，全组会对当前版本重新检查，返工次数保留。若确认前文件又有变化，请重新打开 Diff。重开面板不会自动重跑失败的写入。

- 自动返工启动时，为本组每只复核蜂各预留一轮。可在面板或状态中的 `reservedRechecks` 查看，只有已派出的轮次才计入 `turnsUsed`。其他组和独立回信共用剩余额度。手动降低总预算可以暂停复验。若返工失败、中断或代码未变化，未使用的预留会释放。
- 每组同一轮必须检查同一个版本。下游等待时如果代码被改动或快照丢失，启动前会撤销旧结论。合回时若主目录同名文件有冲突，保留已验收的工作树，等待人工处理。
- 判定通过至少要有一条完成的检查记录，且本轮记录的命令都要成功。命令失败仍可附证据退回。命令未结束、记录冲突或报告的工作目录超出快照时，验收会受阻。建议只执行必要的检查，探索性命令返回非零也可能需要重新验收。

- 快照包括已跟踪文件和未被忽略的新文件，保留删除、二进制内容和可执行位。每人每轮各有一份，需留出磁盘空间。没有原仓库提交历史和被忽略的依赖目录。检查需要写缓存、安装依赖或使用项目范围外文件时，应报告受阻。
- 越界改动、不安全的链接、子模块、快照丢失或版本变化会阻止验收或合回。在下游尚未使用旧结果时，可在实现蜂的详情里「重新验收当前版本」。复验消耗工蜂轮次，已用返工次数保留。
- 使用 `python3 scripts/swarm.py --status 运行目录` 检查实现蜂的 `acceptance.stage`、复核蜂的 `snapshot.revision` 和 `verdict.kind`，以及 `reworkCount` 和剩余预算。任务状态 `done` 表示这一轮已结束。两轮之间仍要检查 `pendingReviews` 是否为空。验收状态 `passed` 表示等待手动合回。丢弃工作树会删除尚未合回的文件。

<a id="eight-bees"></a>

## Two builds, two replies, one review cycle · 八蜂跨组实测

[Offline player / 双语离线回放](https://github.com/chd44/codex-swarm/releases/download/v1.4.0/codex-swarm-review.html) · [English GIF](media/review-en.gif) · [中文 GIF](media/review-zh.gif)

**What the recording shows.** We gave a real Codex team a disposable Git project with four known boundary errors. The exercise specified two builders, three read-only reviewers per builder, one repair per group and a message in each direction. Builders copied the two flawed candidates for the first round. The six reviewers ran separate tests on isolated snapshots, and their results determined the returns. Each original builder addressed both returns in one repair. All six reviewers tested the new revisions.

**实测设置。** 隔离项目的运费和仓储费各有两个预置错误。指定两只实现蜂各带三只只读复核蜂，每组最多返工一次，返工后双向发信。首版按要求直接交付候选文件。六只复核蜂实际运行测试，根据结果决定是否退回。原实现蜂收齐意见后各修改一次，再由原来的六只复核蜂复验。

| Group / 组别 | First snapshot / 首版 | Revised snapshot / 修正版 | Corrections / 实测值 → 正确值 |
| --- | --- | --- | --- |
| Shipping / 运费 | `5a83d5ed3dc0` · 7/9 | `6646957cd9ad` · 9/9 | Order 50 / 满 50 　8 → 4 · Order 100 / 满 100 　4 → 0 |
| Storage / 仓储 | `d6fd5313b75c` · 7/9 | `8abdac7805e8` · 9/9 | Day 7 / 第 7 天 　5 → 0 · Day 30 / 第 30 天 　10 → 5 |

**Why the team paused.** Of the initial 16 worker turns, 10 had been used and six were reserved for rechecks. The two messages needed independent replies. Swarm showed a shortfall of two, and the operator raised the limit to 18. Both replies completed before the six rechecks started. The queen’s initial planning turn was counted separately.

**为什么会暂停。** 初始预算 16 轮中已用 10 轮，剩余 6 轮均已留给复验。两封信都需要单独回信，系统提示还差 2 轮。人工将上限调整至 18 后，两只实现蜂先答复对方，再启动六只复核蜂。蜂后初次规划另计 1 轮。

| Direction / 发信方向 | Code / 核对码 | Sent / 发信 | Read / 收信 | Replied / 回信 | Read to reply / 回信用时 |
| --- | --- | ---: | ---: | ---: | ---: |
| Storage → shipping / 仓储 → 运费 | `W-f0ff882e` | 55.153 s | 74.152 s | 76.972 s | 2.820 s |
| Shipping → storage / 运费 → 仓储 | `S-d227706e` | 55.916 s | 74.152 s | 76.742 s | 2.590 s |

Each sender included the first eight hex characters of its revised file’s SHA-256. We matched each reply to its recipient, message ID, recorded final answer and code. Both builders confirmed **4 + 5 = 9 yuan**. These two replies are separate from the 12 verdicts. Repeating all 12 snapshot tests reproduced the decisions. A separate temporary copy with both fixes passed 18 tests and 2,002 integer comparisons. Neither patch was applied to the main checkout.

两封信都带有发送方修正文件 SHA-256 的前 8 位。逐封核对了收件人、消息编号、最终答复和核对码，两边都算出**运费 4 元 + 仓储 5 元 = 9 元**。这两条独立回信与 12 份验收结论分开计数。逐份重跑 12 次快照测试与记录一致。两份修正代码在另一个临时目录里通过 18 项测试和 2,002 次整数输入比对。示例主目录未合回任何改动。

Elapsed time from the queen’s first turn to the last approval was **88.01 s**, including **22.38 s** for planning and **18.17 s** from both messages being queued to the budget change request. Eight workers participated. All six reviewers’ turns overlapped for 7.36 s initially and 5.92 s on recheck. These times describe locally observed turns in one exercise. They cannot establish simultaneous token generation on the server.

从蜂后开始到两组验收通过共 **88.01 秒**，含规划 **22.38 秒**，以及两封信到齐后到请求增加轮次的 **18.17 秒**。共 8 只工蜂参与，峰值 6 只。首验和复验时六只复核蜂的运行区间分别重叠 7.36 秒和 5.92 秒。以上来自单次实跑的本机轮次记录，无法据此判断服务端是否同时输出内容。

## Earlier two-worker check · 早期双蜂验收记录

A local v1.4.0 run used a deliberately flawed shipping candidate, a single isolated builder and one read-only verifier. The verifier ran `node --test shipping.test.mjs` in each snapshot. Tests and decisions were real. The example was set up to exercise a known boundary case.

本次隔离练习预置了一个边界问题。首轮照原样交付候选文件，复核蜂在每份快照里实际执行一次测试。只允许一次返工，没有让模型预先指定结论。

| Snapshot / 快照 | Fee at 99 / 100 / 101 · 三档运费 | Passed / 通过 | Exit / 退出码 | Decision / 结论 |
| --- | --- | --- | --- | --- |
| `ba55e35f3562` | 8 / 8 / 0 | 2 of 3 | 1 | Returned / 退回 |
| `80a3d3cabcc3` | 8 / 0 / 0 | 3 of 3 | 0 | Passed / 待手动合回 |

The change was `subtotal > 100` to `subtotal >= 100`. The run took 87.89 seconds from the queen's start to the manual decision point, including one plan and four worker turns. The main checkout stayed clean. These timings are from one small exercise.

从蜂后启动到等待手动合回共 87.89 秒，含一次规划、两次实现和两次验收。两份快照的独立离线复跑结果一致，主目录没有改动。耗时仅代表本次小规模练习。

The second snapshot's start, revision and command directory were recorded, but its separate transfer event was missing. The replay uses the original start timestamp and labels that recovery. The event-order fix was verified offline with both notification orders.

第二次交接漏记了单独的飞行动作。回放依据复验启动记录中的版本号和原始时间呈现这次交接，检查命令的工作目录也与第二份快照一致。启动顺序的修复经过两种时序的离线测试，未追加模型轮次。

## Earlier eight-worker run without mail · 此前未发信的八蜂验收

Two isolated builders each had three read-only reviewers. Both groups returned two failing boundary cases together and ran all three checks again. Every check ran in a separate snapshot. One planning turn and exactly 16 worker turns produced 12 handoffs, 12 completed test commands and 12 matching decisions. The reviewers used the snapshot workflow without separate mail. The demo checkout stayed unchanged.

两组分别实现运费和仓储费。首版按练习要求原样复制预置候选文件，结论取自当轮实际测试。每组收齐三份结论后，将两条退回意见一次性交还原实现蜂。最初通过的常规测试同样参与复验。

| Group / 分组 | First review / 首验 | After one fix / 一次返工后 | Boundaries / 边界 |
| --- | --- | --- | --- |
| Shipping / 运费 | `3dd257e7e5fd` · 7/9 | `6faab125e0ef` · 9/9 | 50, 100 |
| Storage / 仓储费 | `2e8abfa2f3eb` · 7/9 | `f395d0e4a2ca` · 9/9 | 7, 30 |

The recorded run took 70.30 seconds from the queen's start through the second approval, including 23.07 seconds of planning. All six reviewer turns overlapped for 6.67 seconds on the first pass and 5.94 seconds on the second. These intervals use local start and finish notifications. They do not measure token generation. The replay counter and the status before the first check were corrected after this run and verified offline.

本轮蜂后规划 23.07 秒，总计 70.30 秒。按本机收到的轮次起止通知，六只复核蜂在首验和复验中分别同时运行了 6.67 秒和 5.94 秒。独立重跑 12 份快照的结果一致。另把两份修正版复制到临时目录，18 项测试和 0 至 1000 的 2,002 次整数比对全部通过。未合回主目录。实跑后修正了回放等待人数和首次验收前的状态提示，使用离线测试和原始记录复核。
