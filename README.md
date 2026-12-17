# Codex Swarm

[简体中文](README.zh-CN.md) · [Quick start](#quick-start) · [Strategy guide](#choosing-a-strategy) · [Demos](docs/DEMOS.md) · [Changelog](CHANGELOG.md)

**Plan, test and review work from one Codex chat.** Give Codex a goal and it explains how it will handle the work. When a team starts, click a bee in the local pixel-art hive to see its instructions, changes and review history. You decide which patches to apply to your checkout.

> **Trying 1.9.4?** [Install from main](#quick-start) for automatic team selection and browser checks. The [published ZIP](https://github.com/chd44/codex-swarm/releases/tag/v1.8.0) is still v1.8.0.

## Who works on your request?

| Ask Codex to… | What happens |
| --- | --- |
| Rewrite a login error message | **Direct** · The current chat edits and checks the copy without starting a team. |
| Fix duplicate charges after a reconnect | **One writer, two independent checks** · A fresh session tries to break the fix. Another runs the project's regression tests on the same snapshot. |
| Build two substantial storage adapters against an agreed interface | **Parallel development** · When the work can overlap enough to justify coordination and resources allow, the queen assigns separate Git worktrees. Reviewers can test the changes together. |

Try a read-only run to see how one agent checks another's findings. Live runs use your Codex account quota.

```text
$codex-swarm Find one edge case this project is likely to miss. Have another agent verify it independently. Include file locations and reproduction steps. Keep the project read-only.
```

## When a task stalls

- **Can the browser start?** One worker checks the shared browser setup before others in the group begin.
- **Can the next task proceed?** A worker reporting blocked or partial work holds up dependent tasks. Follow-up messages stay separate from formal review decisions.
- **What will a retry reset?** Open **选择模型并重跑** to preview affected tasks, cleared results and estimated extra turns. Cancel to leave the run unchanged.

## Watch a fix go through review

This recorded v1.4.0 run follows eight agents as they repair and retest shipping and storage fees in a sandbox.

![Eight Codex workers review shipping and storage fees. Six reviewers catch four errors. After the builders exchange totals, all 18 tests pass on recheck.](docs/media/review-en.gif)

**Watch bees 01 and 02.** They fix the shipping and storage rules, then ask each other to check the same order. Both replies carry the right code and total **9 yuan**. Six reviewers check the revised files. The result goes from **14/18 to 18/18**.

[Download the interactive replay](https://github.com/chd44/codex-swarm/releases/download/v1.4.0/codex-swarm-review.html) · [Portrait GIF](https://github.com/chd44/codex-swarm/releases/download/v1.4.0/review-mobile-en.gif) · [Check the run data](docs/REVIEW.md#eight-bees) · [More demos](docs/DEMOS.md)

Open the downloaded HTML in a browser. Select **Replies** or click a bee, change the speed and save a GIF. This bilingual replay works offline without Codex credits. The live management panel is in Chinese.

*Real Codex run on a sandbox project with four seeded boundary errors. Eight workers took part, with up to six active at once. The 30-second GIF condenses 88.01 seconds, including a manual change to the turn limit. The main checkout stayed unchanged.*

## Quick start

You need macOS, Linux or WSL, Node.js 18+, Python 3.10+ and a signed-in Codex CLI on your PATH with `codex app-server` support. Snapshot review needs Git and at least one commit. No npm or pip dependencies are required.

**Choose 1 or 3 for main, or 2 for the published release.** If Codex already lists this skill, [check the existing installation](#ways-to-run) before upgrading.

**Before upgrading**, back up your previous skill outside the discovery directory and keep the project’s `work/codex-swarm/` history. If you still run v1.5.0, let tasks, message delivery and reviews finish, then close completed runs from their old panels. That service needs to exit before the new one can take over.

1. **From Codex** with the skill installer available, send the following message.
   > Use $skill-installer to install https://github.com/chd44/codex-swarm/tree/main/skills/codex-swarm
2. **From the [v1.8.0 standalone ZIP](https://github.com/chd44/codex-swarm/releases/download/v1.8.0/codex-swarm-v1.8.0.zip)**, extract the single `codex-swarm` folder into `~/.agents/skills/`. The file `~/.agents/skills/codex-swarm/SKILL.md` should exist. The runtime and art are included. [SHA-256 checksums](https://github.com/chd44/codex-swarm/releases/download/v1.8.0/SHA256SUMS.txt)
3. **From source**, use the commands below. Keep the checkout in place because the installer links to it.

```sh
git clone --depth 1 --branch main https://github.com/chd44/codex-swarm.git
cd codex-swarm
python3 install.py codex
```

**Verify the installed copy.** Run the command for your installation method. Expect `codex-swarm 1.9.4` from current main or `codex-swarm 1.8.0` from the release ZIP. This starts no workers. This identifies the launcher. A compatible panel may still run an earlier version.

```sh
# Skill installer, using its default destination
python3 "${CODEX_HOME:-$HOME/.codex}/skills/codex-swarm/scripts/swarm.py" --version

# ZIP or the source installer above
python3 ~/.agents/skills/codex-swarm/scripts/swarm.py --version
```

If you installed elsewhere, use that skill’s directory. Open a new chat. If the skill is missing, restart Codex and check for duplicate copies. Run `node --version`, `python3 --version`, `codex login status` and `codex app-server --help` in the same environment. On Windows, run all steps inside WSL.

**Start a team in Codex.** Type `$` in the chat box, select **Codex Swarm** and add your goal. For a read-only first run, try this.

```text
$codex-swarm Find gaps in this project's test coverage. Have a second worker check the findings. Keep the project read-only.
```

Real work uses your Codex account. Open the watch link to follow assignments and replies. You can also use [Antigravity or the CLI](#ways-to-run).

The following terminal examples run from a source checkout. For a standalone installation, use the installed skill’s `scripts/swarm.py` path instead.

**Read-only tour.** Two members inspect the checkout and a third collects their findings.

```sh
python3 scripts/swarm.py --workspace . --goal 'Assign one member to explain the launcher, another to inspect the tests, and a third to summarize both.'
```

**Review a file change.** Run inside this Git checkout with a commit at HEAD. Open the builder’s details, select **查看改动 / Diff**, read the patch, and confirm **合回已审阅的改动** to apply it.

```sh
python3 scripts/swarm.py --workspace . --write --max-reworks 1 --turn-budget 4 --goal 'Have a builder create swarm-example.txt in a Git worktree with one line of greeting. Give a read-only verifier just that dependency. Check the file directly in the snapshot with a read-only command. Leave the patch for manual review.'
```

<details>
<summary>See the v1.3.1 overview and patch review screens</summary>

These screenshots use sample session-refresh data. Inspect the worker’s patch before applying it to your checkout.

![Overview with worker assignments, pending replies and a patch to review](docs/media/panel-overview.png)

![Worktree review showing a sample change to auth/refresh.ts](docs/media/worktree-diff.png)

</details>

The panel is currently in Chinese. **总览** shows progress, **留言板** shows messages, **成员** manages the team, and **蜂巢与回放** opens the replay. Starting a new run or reopening one with the CLI opens the manager in a browser. Sending a follow-up or assigning a goal to an existing hive runs silently by default. In a headless shell, use `--panel` to obtain the local links. Keep the one-time manager URL private.

In Codex, start a team with `$codex-swarm` followed by your goal. In the management panel, open a running member to send a message to its current turn. A worker can send a progress update on its own line as `发送 @worker-id message` and continue its task. Running recipients receive it in their current turn. Queued recipients wait for dispatch. A mention in a final answer goes through the mailbox. If your message fails to send, the member panel keeps the draft so you can edit and retry. The overview shows outstanding messages and worktree changes awaiting review.

When mail is available, **一封一行** shows four letters per page with the most recent activity first. Each member keeps their number across the panel. Select a name or use **全部成员** to see that person's incoming and outgoing mail. Only the actual sender and recipient count. Replies stay with the original letter. Select the other person to follow the conversation or **返回全部** to return to the previous page.

**完整时间线** preserves the original order and numbering of assignments, deliveries, letters and replies. It opens by default when there is no mail. You can also group conversations with **按通信链** or select an arrow in the handoff or mention graph to see its source posts.

## Choosing a strategy

For new skill goals, the current chat judges shared logic, separately deliverable units and review risk without another model call. Routine one-off work stays in chat. Complex coupled edits or a single high-risk change get one writer and two fresh checks. Automatic speedups require at least two independent heavy units. Count only multi-stage subsystem work or long jobs on separate resources whose overlap clearly outweighs setup, handoff and verification. Bounded local algorithms alone normally stay with one author. A short bundle that one author can check cheaply stays together. Pass `--lightweight` for that workload. Review risk still takes priority. Automatic parallel editing requires a clean Git baseline, two available slots and room for planning and review. The panel estimates concurrent writers before dispatch. Isolated changes require manual integration. Parallel edits require coverage of each writer. Read-only verification stays read-only. Explicit choices win, and existing runs keep their original context.

The CLI consumes these facts through `--strategy auto` and does not interpret free text. Use `--shared-core`, `--parallel-units N`, `--heavy-units H` (defaults to zero) and `--needs-review` as appropriate. Missing the speed threshold keeps any required independent checks. New snapshot reviews record nonblocking suggestions and require a concrete contract, expected behavior and observed behavior before automatic defect repair. Add `--explain-route` to preview without creating a run. Forced choices are `--strategy direct`, `--strategy independent` and `--strategy swarm`. Direct returns control to the calling chat. The original `--goal` command without strategy options still launches a hive.

Preview direct work, an edit with a shared core, and a parallel read-only task from a source checkout. These examples only explain the choice. Replace the sample test with a real project command before launching.

```sh
python3 scripts/swarm.py --explain-route --write
python3 scripts/swarm.py --explain-route --write --shared-core --regression 'node tests/pagination.js'
python3 scripts/swarm.py --explain-route --parallel-units 3 --heavy-units 2
```

## One writer and isolated checks

Use this route for coupled Git edits. Replace the example with a committed test that can run in a read-only checkout of the proposed changes.

```sh
python3 scripts/swarm.py --workspace . --write --independent --goal 'Fix pagination edge cases without changing the API' --regression 'node tests/pagination.js' --max-reworks 1 --turn-budget 6
```

One writer starts at Git HEAD. Two fresh sessions check the same snapshot in order, first with adversarial cases and then with the listed regression commands. A repair and both rechecks cost three more turns. Apply manually after both pass. Ordinary teams keep parallel planning with up to two corrective turns. See [review rules](docs/REVIEW.md).

## Pre-merge review

- The queen can assign a read-only verifier to an individual worktree or to several related worktrees. Other cross-worktree dependencies pass reports. Inspect the planning reason in the queen’s details and the commands, revision and outcome in the reviewer’s details.
- Joint checks combine disjoint changes from the same baseline in a private export. A conflict, stale input or missing evidence prevents application. Inspect the affected components, fix the cause, then rerun the relevant check.
- For individual snapshots the builder addresses explicit returns in its original worktree. All assigned verifiers recheck the revised files. Use `--max-reworks N` on a new run or **用量保护** in the panel. The default is two automatic fixes per writer, and zero disables them. Repairs and rechecks share the turn budget.
- Open **代码验收** to see revision IDs, decisions and command counts. After approval, inspect **查看改动 / Diff** and explicitly apply the reviewed revision. Blue folders, red returns and green approvals appear in replay and downloaded GIFs.
- After applying a change, a new edit needs a new review. Discarding a worktree invalidates its report and blocks dependent work. After a failed or interrupted repair, inspect the retained changes, then choose **保留改动并重新验收** to request a fresh review.
- Swarm reserves turns for rechecks. If a separate reply needs more turns, **用量保护** shows the shortfall and suggests a new limit. Increasing it requires confirmation. [Workflow, limits and recovery](docs/REVIEW.md#workflow)

## Follow a handoff

In the [eight-worker replay](https://github.com/chd44/codex-swarm/releases/download/v1.4.0/codex-swarm-review.html), pick **Shipping** (01). Watch 04 send back the failing case for an order of 100, then follow the conversation between 01 and 02. Select 01 again to see the full team. **Save GIF** keeps your selection and speed.

<details>
<summary>Earlier runs and examples with 3 or 15 workers</summary>

- [v1.3.5 dispatch test](docs/HANDOFFS.md) · All 15 workers started by 9.25 seconds. Five reviewers returned 10 matching receipts for 10 messages.
- [v1.3.1 project review](docs/REAL-RUN.md) · 15 workers checked codex-swarm and handled 18 messages. [Replay](https://github.com/chd44/codex-swarm/releases/download/v1.3.1/codex-swarm-real.html) · [Video](https://github.com/chd44/codex-swarm/releases/download/v1.3.1/swarm-live.mp4)
- [Community garden](docs/media/garden.gif) · Three workers checked a schedule, made a card and reviewed the change.
- [How to follow a bee](docs/media/click-to-follow.gif) · An illustrative cart task goes from 03 to 08 to 13.
- [Gallery and measurement notes](docs/DEMOS.md) · [A run with no specified team size](docs/DEMOS.md#measured)

</details>

## Dispatch during planning

- The queen can put additional team-wide rules in `common` once. The local scheduler includes them in each assignment. Workers already receive the full original goal. For an independent read-only duty clearly identified there, `instruction: null` refers to its original ID. The engine checks for a whole ID token and never expands ranges to create workers. Writes, dependencies and IDs absent from the goal require explicit instructions.
- For independent read-only work with progress messages, `handoffs` defines shared sender and receiver instructions. Each entry in `links` connects one or more sender IDs to one receiver. Each complete link is eligible for dispatch after validation. If A and B both send to C, two free slots start A and C first. Under a single-slot limit, A and B can leave their messages before C starts. Scheduling adapts to limits without adding dependency edges.
- Each ID is assigned once across the entire plan. A link helps peers find one another. Only an actual send creates a letter. Work that needs an upstream result belongs in `tasks` with explicit dependencies. Existing batch and individual plans remain supported.
- Validated, explicitly read-only assignments without dependencies can start as the queen streams the final plan. For repeated inputs the queen can choose named IDs that share one instruction. Each ID launches once, subject to pause, budget, rate and concurrency limits.
- The queen can list individual tasks or batches first. Once the shared instructions are complete, each delimited batch ID can start independently.
- To send progress, put `发送 @review Please check` on its own line. Once both independent read-only assignments and the sending turn are confirmed, the engine can deliver to the recipient’s active turn before the queen finishes. If the recipient starts later, the saved message can still reach it after the sender finishes. Matching sends to the same recipient in one turn are deduplicated.
- The panel shows **定稿前送达** only when the service confirms delivery while the queen is still planning (`acceptedDuringPlanning: true`). Check `receipt` separately for an answer. Pausing stops new deliveries. Messages to the queen, ordinary final-answer mentions and any new reply turns wait for full validation. If the plan fails, early deliveries remain in history and cannot be recalled. Pending letters are retained for review and never forwarded to a replacement team.
- Writes and dependent tasks wait for the complete plan. Clients without a streaming final answer fall back to full-plan validation. The panel indicates when the roster is still growing.
- Early reads count toward usage. An interrupted or inconsistent plan stops pending work and keeps earlier deliveries in the timeline. Let active reads finish or stop them before explicitly retrying the queen. Replanning can consume additional turns.

## Message delivery and recovery

Ordinary workers flag incomplete work on the first line with `[环境受阻]`, `[部分完成]`, `[等待协助]` or `[执行失败]`. Resolve the issue before retrying. A pilot checks shared browser prerequisites before matching workers start. Review verdicts remain separate from later replies. Resend rejected coordinator mail after recovery. Check evidence before repeating an unacknowledged request. Live coordinator follow-ups omit unchanged summaries and reload them on session restore.

- **Inline messages.** The service supplies a unique ID with each message added to an active turn. The recipient can reply on a separate final line using `回执 <id> <answer>`, with the supplied ID. A confirmed injection and matching reply produce `handled` and `receipt: true`. The main task report stays separate. A finished turn without a matching reply shows `delivered` (已送达 · 未回执). This state ends the wait without spending another turn. A dedicated reply turn can answer its own letter directly.
- **After a restart.** Check `python3 scripts/swarm.py --status <run-directory>`. Entries in `pendingProgress` await validation. Validated, queued messages follow the usual pause, dependency and budget rules. Messages to unknown recipients and pending sends from an interrupted plan appear in `unsent`. Review or copy the original in 总览. A delivery with an uncertain outcome is flagged for review. The engine never automatically resends it or forwards provisional mail into a new plan.
- **Context.** Downstream and restored tasks keep the questions, participants and distinct replies. Each member’s identical report appears once. Old inline results are identified as whole-turn output and carry no per-letter confirmation. Receipts identify the responding message but cannot establish factual correctness.

## Automatic dispatch and replay

- The queen sizes the team around independent work, up to 20 workers. For a release check, workers can review install instructions, packaging and test coverage in parallel. High-risk conclusions get priority for an independent check using a different method. A single check can use one worker. There are no preset staffing tiers. Additional workers can cost more and take longer. Actual concurrency depends on dependencies, the account and the service.
- Read-only workers and separate Git checkouts can run in parallel. Writers and replies sharing one directory take turns. Outside Git, ordinary worktree requests use the shared directory. A writer with snapshot verification requires a Git commit and stops before falling back to shared writes.
- A worker may end its delivery with a separate line such as `@coordinator 请求增援 核对数据来源`. The queen can approve one extra read-only verifier for each original worker. Its downstream tasks wait for the review. Verifiers added this way cannot request another helper.
- Use **用量保护** in the manager or start a run with `--max-parallel N` or `--turn-budget N`. Blank fields restore automatic dispatch. Every attempt to launch a worker, rerun, helper or independent reply counts as a turn. Initial planning and steering an active turn are excluded. The limit counts turns. Billing depends on your Codex account. Lowering a limit leaves existing work running.
- Rate limits pause new work. Dispatch restarts with one probe and scales up on success. Retry failed work manually. The panel explains waits for dependencies, messages, shared writes, rate limits and budgets.
- The retry dialog lists the selected worker, direct and indirect dependants, and tasks already queued. It counts each affected worker once. The estimate assumes one new turn per worker that needs to restart. Further replies, rework and reviews can add turns. A partial plan or an uncertain state has no exact estimate.
- The preview follows panel updates and keeps your model and effort selection. Cancelling sends no action. Confirmation still uses the existing full retry and its execution checks. You cannot pick a subset of dependants.
- In **蜂巢与回放**, select a bee to follow its tasks and letters. Select it again to restore the full view. **下载 GIF** captures the current view, focus and speed. Playback advances by event. Exports over 100 steps prioritize review milestones and include the first and last steps. Check titles and message excerpts before sharing.

## Continue in the same chat

### Find a hive in chat

Swarm replies end with a local watch link and a reusable command. After a panel expires, use the command in the original workspace while its saved run is still available.

| Send in Codex | Result |
| --- | --- |
| `$codex-swarm 打开` | View this chat’s bound hive in this workspace |
| `$codex-swarm 历史` | List this workspace’s hives and mark the current one |
| `$codex-swarm 打开 20261214-071012-abcdef` | Replace the sample ID to view an exact run without switching |
| `$codex-swarm 接回 20261214-071012-abcdef` | Select the hive for future follow-ups without sending work |

An unrelated topic does not trigger dispatch just because a hive was used earlier. Skills cannot pin a button to the Codex window. Use the explicit commands if a long chat misses a follow-up.

Use `python3 scripts/swarm.py --workspace . --history` to list IDs, then `--open-history <ID>` for a read-only link. Add `--bind-chat` only to switch explicitly. Opening an offline run with pending work stops for inspection before execution can resume.

A follow-up about the same deliverable goes to the existing coordinator or named worker. An independent goal opens a fresh team. The launcher scopes the binding to the chat and workspace. Workers keep their number across views and replay. Queued workers show which task or reply they are waiting for.

```sh
python3 scripts/swarm.py --workspace . --chat-status
python3 scripts/swarm.py --workspace . --resume-chat --continue-file followup.txt --to review
```

## Ways to run

| Surface | Install or launch | Start a team |
| --- | --- | --- |
| Codex skill | `python3 install.py codex` | Enter `$codex-swarm` and a goal. Use the right panel when the host supports it. |
| Google Antigravity skill | `python3 install.py antigravity` | Enter `/codex-swarm` and a goal. The name leaves the native `/swarm` command available. |
| Standalone CLI | `python3 scripts/swarm.py --help` | Use either quick-start command above. |

The source installer preserves existing installations. To upgrade a linked checkout, first check for local edits and verify which checkout the link targets. For a copied skill, move the old folder outside the discovery directories before installing the new one. For project scope, pass `--skills-dir .agents/skills` in the desired workspace and invoke the installer by its path. All three entry points use your local Codex CLI. Host discovery details are in the [Codex skill guide](https://developers.openai.com/codex/skills/) and [Antigravity skill guide](https://antigravity.google/docs/skills/).

## What each feature gives you

| When you need to… | Use… | What happens |
| --- | --- | --- |
| Run locally | Python launcher and Node built-ins | Zero npm or pip runtime dependencies. Model requests use your signed-in Codex account. |
| Split dependent work | A directed acyclic task graph and named `@member` mail | Workers start when dependencies and related conversations are complete. Direct addresses in a final reply queue a real follow-up turn. A downstream member receives handled replies from relevant message chains. |
| Review parallel edits | Separate Git worktrees | Each writer can start at HEAD in its own checkout. Review tracked changes and non-ignored new files, then apply the exact reviewed revision. |
| Explain how a result arrived | Timeline, handoff graph and GIF export | Step through assignments, deliveries and replies, or export an animation for a review. |

### Operating a run

- Add members by short ID or dispatch a batch by goal or count. The planner supports up to 20 workers. The queen chooses the team size for each goal.
- A new hive inherits the invoking Codex chat’s indexed model and reasoning effort when available. The panel shows “使用 Swarm 默认模型” when the chat model is missing or unavailable. If only its effort is missing or unsupported, the queen keeps the model and uses its default effort. The queen assigns a supported model and effort per task. You can override both when editing or retrying a member. For the fallback model, `--default-model ID` overrides `CODEX_SWARM_DEFAULT_MODEL`. An unavailable preference falls back to the reported default, then the first available model. A completed member can switch models for future replies.
- For a verifier to read the writer’s files, use [snapshot review](docs/REVIEW.md). Uncommitted work in the main checkout and ignored files are excluded. Discard a worktree only when you can delete its remaining files.
- `python3 scripts/swarm.py --status RUN_DIRECTORY` reads saved state. `--resume RUN_DIRECTORY` reopens the run. Closing the service retains state and worktrees. A stall warning appears after 180 seconds without activity by default. `--stall-seconds` changes the threshold for a new run.

### Workspace storage (v1.8.0)

Open **数据管理** at the top of the management panel. A watch link cannot list or change other hives. If a compatible v1.7 service is still serving the panel, finish pending work and reviews, close the old panels, then reopen by ID after that service exits.

1. **Inspect.** Compare history, worker Git worktrees and review snapshots. Sort by size or completion time, filter by status, or search titles and IDs. Select **可清理** to see eligible hives for the current cleanup mode. Choose **查看全部** to see hidden entries and why each protected hive is skipped. Sizes estimate allocated file blocks. Actual free space may differ.
2. **Keep.** **永久保留** protects a hive across sessions. Removing this mark only changes the setting. The default is 30 days after completion, adjustable from 1 to 3650 days. The preview shows expired records and those due in the next seven days. Missing completion dates stay unknown. **Expiry, sleep and closing a panel never delete data automatically.**
3. **Preview.** Select one or more hives. **仅清大文件** removes verified worktrees and review copies while preserving tasks, letters, replies, timeline and usage. Future edits require a new worktree. **删除整个蜂巢** also removes history and requires a separate acknowledgement. Each preview expires in two minutes. Cancel to keep the files. Back up important data first. Confirmed removal is irreversible.
4. **Review the result.** The panel skips registered, paused, incomplete, undelivered, unreviewed, unapplied, pinned and uncertain records. A chat binding also prevents deleting the entire hive. Confirmation rechecks each selection, including changes in the delivered files, worker copies and snapshots. Refresh after an interruption to check the result.

Each workspace stores runs in `work/codex-swarm/<run-id>/`. Completion is recorded in `state.json`. Retention and pins live in `work/codex-swarm/.storage-v1.json`. Keep management links private because they can affect other hives in the same workspace. Cleanup leaves project sources, other projects, Codex chat history and shared Git objects alone.

### Run diagnostics and mail timing (v1.7.0)

Use `$codex-swarm 诊断` in the original chat, select **运行诊断** at the top right of the panel, or run `python3 scripts/swarm.py --workspace . --diagnose` with the original chat and workspace binding. Inspection opens no new panel, wakes no backend and spends no worker turns. Other visible tabs can still renew their own panels.

- **Why is it open?** Check the listener version and panel count, execution connection, tasks, pending delivery, reviews and unapplied files in this hive. Two files awaiting application can keep a panel available after the backend sleeps. Other hives contribute only to the count.
- **Is this live?** The command reports its launcher version and the data source. `live` confirms contact with the panel service, even if execution is disconnected. `saved` identifies a disk snapshot. A compatible 1.6 listener can still be serving panels. Finish outstanding work and let the old service close before reopening by ID for the new UI.
- **Where did a letter wait?** Select the duration or status in **一封一行** to see the breakdown, original message and reply. The full timeline and member details also offer **通信耗时**. The clock begins at enqueue. It measures time to recipient readiness, then queueing and delivery confirmation, then time to an acknowledged reply. Ordinary mail waits for the primary task to end. Progress sends may join a running turn. Pauses and concurrency or turn limits can extend the second interval.
- Times are local observations. Delivery alone supplies no reply or round-trip duration. Missing or reversed timestamps stay unknown. Dispatch and retry policies are unchanged.

### Usage tracking (v1.6.0)

Open **用量** for estimated credits and each member’s share. Switch to **Token** to compare token volumes. Expand **积分怎么算？** for an example or open a member row to check rates and subtotals by model. The overview and member detail also refresh as Codex reports usage. Total tokens are input plus output. Cached input and reasoning are already included in input and output respectively. Reruns and replies accumulate by member ID, with a separate line for each model. Removed members stay in the totals.

Estimates use the [OpenAI Standard purchased credit rates](https://developers.openai.com/codex/pricing/) dated 2026-12-13. Unknown models count toward tokens only. The panel flags missing reports. This excludes the outer chat and other tools. It does not measure the included plan allowance or affect dispatch.

Reopen a run or inspect `usage` via `--status <run-directory>`. Managers can expand **同一工作区的其他任务** to compare runs from the same workspace. Watch links show only the current run. Earlier versions did not record these counters, so previous usage cannot be recovered.

<a id="shared-panels"></a>
### Shared panels and backend sleep (v1.5.0)

Each chat and workspace pair points to its current hive. Two chats in the same project can use different hives. Starting an independent hive updates that chat’s binding. Use `--resume RUN_DIRECTORY` to open an older run or when the host provides no chat ID. Each run has its own lock, messages, permissions, budget and links.

Matching panel versions share one listener per `CODEX_HOME` (default `~/.codex`). For example, ten completed histories need one panel service. Start work in two of them and each gets its own Codex execution backend. Closing one panel stops only that run. The listener exits after the last panel closes.

| Activity | Resource use |
| --- | --- |
| Check `--chat-status` or `--status RUN_DIRECTORY` | Reads saved data without starting a service or extending a panel’s lifetime. |
| Open completed work with `--resume-chat --panel` | Reads history on demand and skips unchanged transfers. Replay, budget changes and inspecting a Diff work without connecting to a model. |
| Ask a follow-up or dispatch more work | Wakes that hive alone. The saved goal, assignments, results and relevant mail restore context. Existing permissions, budgets and manual pause still apply. |
| Keep reading after work finishes | The backend is released after **30 seconds** of inactivity by default. Results stay visible. Use `--backend-idle-seconds 60` on a new run for a minute. |
| Leave a settled panel unattended | The panel closes after **60 minutes** by default. Use `--idle-seconds 900` for 15 minutes on a new run. `--idle-seconds 0` disables panel expiry and still allows backend sleep. |

Visible manager and watch pages renew their own panel. Hidden tabs and the open diagnostics dialog suspend renewal for that tab. Running or queued work, pending delivery and outstanding checks prevent idle exit. Changes awaiting manual application keep the panel available while the backend can sleep. Reopening a run with pending work respects pause, dependency and budget settings. Follow-ups consume normal turns. Reading completed history never replays the original goal.

**Upgrading and recovery.** Launchers in the same `CODEX_HOME` reuse a matching version and protocol. Different versions with a common protocol isolate new work under an engine-* registration. View old sessions in history and finish and close them before resuming with another version. When the protocol changes, the new launcher waits for work, mail and reviews to settle. The old listener then closes and the new one starts. Chat bindings, history and worktrees awaiting application stay on disk. Reopen with the same run ID to refresh expired links. Older listeners without automatic handoff must finish and close using their original panel controls. If loopback access fails, retry the same run with the required local permissions.

## Local data and permissions

The launcher keeps its private listener registration under `$CODEX_HOME/codex-swarm/panel-shared/`. Keep those credentials and each run’s `session.json` private. Use a Codex CLI login saved under that home. The shared listener starts with a limited system environment. Project-specific shell variables, including API keys supplied only in the terminal, are not forwarded. Each hive uses its own launch path and chat ID. Select tool versions before starting a hive. The queen, workers and restored conversations use non-login shells so login profiles do not reorder the search path. Hives with write access to the same folder can still edit the same files.

The service binds to `127.0.0.1` on an ephemeral port. It validates the Host header and any supplied Origin. The manager uses a one-time opening ticket. The separate watch link grants read access to the run, including prompts and results. Treat both as private. The agent project sandbox defaults to read-only. `--write` enables project edits. The launcher stores its own run data under `work/codex-swarm/` in the selected workspace in either mode.

The built-in apply action checks a SHA-256 review revision, file conflicts and `git apply --check`. It applies to the working copy and leaves commits and pushes to the user. Review task instructions before authorizing a writable agent that can run shell commands.

## Development

In a Git checkout, run `python3 scripts/package_release.py dist` to build the source tarball and standalone skill ZIP. The build reads tracked paths from the working directory and explicitly includes required release files. Both archives use the same skill bytes and ZIP-compatible dates. Review the checkout before sharing.

```sh
node --test
python3 scripts/swarm.py --help
```

The complete runtime lives in [skills/codex-swarm](skills/codex-swarm). The root `scripts/swarm.py` forwards to the same launcher.

Unit tests use disposable Git repositories and simulated Codex events. The CI matrix runs on macOS and Ubuntu with Node 18 and 22 and Python 3.10. The repository is distributed under the [MIT License](LICENSE). See [asset provenance](docs/ASSETS.md) for the pixel art and recorded media.

## Roadmap

These next steps are proposed in priority order.

| Target | Work | Acceptance criteria |
| --- | --- | --- |
| **Mail and recovery** | Reduce queue time for ordinary messages. Offer opt-in recovery for stalled work. | Compare queue, delivery and reply times using the same 15 roles. Check for duplicate dispatch and verify individual receipts. Show the expected turns before recovery and never automatically resend mail with uncertain delivery. |
| **Later experiments · Collaboration and replay** | Evaluate `thread/fork`, an opt-in board and `@all` within a hive, grouped timelines and screenshots. | Fall back to saved context if branching fails. Preview recipients and budget impact before a broadcast. Support export preview and redaction. |

Issues and pull requests with a concrete use case or a reproducible test are welcome.
