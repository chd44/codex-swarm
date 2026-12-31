# Codex Swarm

[简体中文](README.zh-CN.md) · [3.5.3 setup](https://github.com/chd44/codex-swarm/blob/v3.5.3/README.md#get-started) · [2.3.3 demos](docs/DEMOS.md)

## [3.5.3 · Faster sidebar startup and UTF-8 worker commands](https://github.com/chd44/codex-swarm/releases/tag/v3.5.3)

[**Download the full ZIP**](https://github.com/chd44/codex-swarm/releases/download/v3.5.3/codex-swarm-v3.5.3-desktop.zip) · [Setup and upgrades](https://github.com/chd44/codex-swarm/blob/v3.5.3/README.md#get-started) · [SHA-256](https://github.com/chd44/codex-swarm/releases/download/v3.5.3/SHA256SUMS.txt) · [Release notes](https://github.com/chd44/codex-swarm/releases/tag/v3.5.3) · [Source](https://github.com/chd44/codex-swarm/tree/v3.5.3)

Coordinate native Codex agents in chat. One agent edits a separate Git worktree. A fresh reviewer checks a frozen copy of the changes. Swarm runs pinned Python checks and counterexamples under OS restrictions. You choose whether to apply the reviewed revision. **Windows runs natively in PowerShell or CMD without WSL.**

**New in 3.5.3**　The built-in sidebar loads the first snapshot and artwork in parallel and acknowledges the first visible frame immediately after it renders. Windows workers now prefer UTF-8 pipes for registration and delivery, avoiding temporary command files. Codex approval rules still apply.

| Platform | Tested with isolated writes and review |
| --- | --- |
| Windows 10 | [Enterprise 22H2 x64](https://github.com/chd44/codex-swarm/actions/runs/52539023451/job/162551678719) in a Microsoft evaluation VM |
| Windows 11 | [Enterprise 26H2 native x64](https://github.com/chd44/codex-swarm/actions/runs/52642060057/job/162906042967) in a Microsoft evaluation VM, [native ARM64](https://github.com/chd44/codex-swarm/actions/runs/52647875812) and [x64 Python on ARM64](https://github.com/chd44/codex-swarm/actions/runs/52647875812/job/162925593295) |
| Windows Server | [2025 x64](https://github.com/chd44/codex-swarm/actions/runs/52647875812) |
| Linux | Ubuntu 24.04 [x86-64](https://github.com/chd44/codex-swarm/actions/runs/52647875812) and ARM64 |
| macOS | Apple silicon with the macOS sandbox |

Use Python 3.11+, Node.js 22, Git and a Codex host with native subagents. On Windows, use an ordinary account, standard CPython and local NTFS. Linux needs Landlock ABI 3+, `libseccomp.so.2` and `/proc`. See the [platform checks](https://github.com/chd44/codex-swarm/blob/v3.5.3/README.md#platform-support) before enabling writes. When isolation is unavailable, you can still coordinate read-only tasks and replay finished work.

The read-only pixel dashboard shows assignments, messages, handoffs and usage in compatible hosts. The table summarizes 3.5.0 coverage. In one foreground test of these changes on Windows 11 x64, the first frame was acknowledged in 823 ms and both workers delivered Chinese text. A background chat may have to be brought into view before the board appears.

> Use `$codex-swarm` to assign one read-only worker to count the level-two headings in README.md. Verify the result without editing the project.

**Choosing a version.** Download the full ZIP above or check out `v3.5.3`. The source on `main` and the [legacy CLI guide](#using-233) below remain on [2.3.3](https://github.com/chd44/codex-swarm/releases/tag/v2.3.3).

## Paired benchmark

**In this three-task run, total task time fell 28.9% and estimated worker credits fell 9.4% with 3.3.0. Workers used 42.3% more tokens.** Review finished sooner on all three tasks. The cross-file reference task used 8.8% more worker credits.

This run compared the 2.3.3 release with a local build of 3.3.0. The benchmark predates 3.5.3.

| Task | 2.3.3 time | 3.3.0 time | 2.3.3 credits | 3.3.0 credits |
| --- | ---: | ---: | ---: | ---: |
| Restore study history and compute activity dates | 11m 41s | 6m 55s | 19.03 | 17.40 |
| Deduplicate logs and apply model-specific prices | 8m 52s | 6m 40s | 14.05 | 9.72 |
| Validate cross-file references | 8m 44s | 7m 15s | 15.70 | 17.09 |
| **Total** | **29m 18s** | **20m 51s** | **48.79** | **44.21** |

**Both versions returned all three patches for changes.** All six patches passed the public regression checks and 10 hidden test groups per task. Additional checks still exposed defects. For example, when two records for the same request were 0.8 microseconds apart, both implementations charged the earlier model’s rate.

<details>
<summary>Why did the timing gap shrink to 4.5% at first rejection?</summary>

In 2.3.3, a developer, a blind reviewer and a regression worker ran in sequence. The regression worker still checked a patch after the blind reviewer rejected it. In 3.3.0, each task used a developer and a blind reviewer. The lead chat ran the fixed regression checks before blind review, then ran the reviewer’s counterexamples.

- **Timing.** From launch to first rejection, the three durations summed to 21m 50s on 2.3.3 and 20m 51s on 3.3.0. The remaining regression work on 2.3.3 took another 7m 28s in total. The tasks ran in parallel, so elapsed time from first launch to last verdict was 11m 41s and 7m 53s respectively.
- **Usage.** Counting only developers and blind reviewers, estimated worker credits rose from 34.07 to 44.21. Regression workers used another 14.72 credits on 2.3.3. Worker tokens rose from 3,682,834 to 5,240,322. The cached share of input rose from 88.5% to 92.3%. Estimates exclude the lead chat and subsequent scoring. Actual charges may differ. Totals use unrounded measurements.
- **Method and limits.** On 29 December 2026, both versions ran one development and review round per task on identical copies of real modules, with the same prompts, synthetic inputs and no automatic rework. All workers used GPT-6.2 Sol with high reasoning effort. Workers started with fresh contexts. The lead knew previous failure modes. We ran each task once. All six patches had defects, so we could not measure how often reviewers reject a correct patch.

</details>

<details>
<summary>Historical comparison · 3.0 RC3 and 2.3.3</summary>

## What changes in 3.0

| Workflow | Stable 2.3.3 | 3.0 RC3 |
| --- | --- | --- |
| Assign work | Swarm launches worker sessions through the Codex CLI. | The lead chat delegates to native Codex subagents and can ask the same reviewer for another check. |
| Check a patch | A blind reviewer looks for defects. A second worker runs regression checks. | A fresh reviewer designs counterexamples. The lead runs pinned Python checks and approved probes on the frozen patch in a restricted process. |
| Decide whether to merge | Inspect the workers’ verdicts and evidence. | The lead checks each requirement against the evidence, including what went untested, before accepting a verdict. Applying the reviewed revision still needs authorization. |
| Follow progress | Use dashboard controls or chat. | Watch live progress and replay handoffs on the read-only pixel dashboard. Send instructions in chat. |

**The skill ZIP is 41.7% smaller.** It drops from 73 files in 2.3.3 to 35 in RC3. Counting Python, JavaScript, HTML and CSS under `scripts/`, the two ZIPs contain 17,697 and 6,345 lines respectively, a 64.1% reduction. Native delegation and the smaller dashboard feature set both contribute.

**A pass that changed after one question.** A patch gave the right answers for 80,000 events. The reviewer recommended approval. The lead asked what happened if just one field grew. With the count fixed at 16 events, increasing an identifier from 64 to 65,536 digits raised peak extra allocation from 1,774 to 66,153 bytes. The reviewer returned the patch in the same round.

This was one of three previously studied tasks on isolated copies of real modules with synthetic inputs. All three patches had defects. Final decisions matched independent checks, including one that needed a fresh review of the unchanged patch. The lead knew the earlier failure modes. These runs cannot establish a general error rate or how often correct patches would be rejected.

<details>
<summary>Earlier timing and cost comparison · three tasks</summary>

Both runs used the same model and reasoning effort, with one development and review round per task. The comparison used local 2.4 build139 and an earlier 3.0 prototype (cases.1). It does not measure the two public downloads head to head.

| Across three tasks | Local 2.4 | Earlier 3.0 |
| --- | ---: | ---: |
| Worker sessions | 9 | 6 |
| Sum of task durations | 32m 21s | 16m 02s |
| Estimated worker credits | 51.28 | 35.83 |
| Total worker tokens | 3,408,065 | 3,909,017 |

Summed time fell 50.5% and estimated worker credits fell 30.1%. Total tokens rose 14.7% as more input was cached. Estimates exclude the shared lead chat and follow-up scoring. Both runs returned two patches and blocked one. Staffing and execution permissions differed, so results may vary.

</details>

</details>

## Using 2.3.3

**Codex Swarm is a local skill that coordinates agents in one Codex chat.** Follow the bees on a pixel-art dashboard to see who owns each task, what they handed over and how it was checked. Small requests stay in your chat. For larger jobs, agents can work in parallel or independently test a single patch. You decide which changes reach your working copy.

## How many units can ship?

East has **59** units on hand and room for 84. West has **38**. With five roles sharing two slots, both warehouses report first. A third worker receives both reports and adds **59 + 38 = 97**. Two reviewers check the source fields and the total.

![Illustrated v2.3.3 handoff. East and West send their stock counts to a worker, then both groups finish independent checks.](docs/media/v233-handoff-en.gif)

[Check a quote (GIF)](docs/media/v233-evidence-en.gif) · [Restart scenarios (GIF)](docs/media/v233-recovery-en.gif) · [Inspect the dashboard](docs/PANEL.md#screenshots) · [Run the example with Node](docs/DEMOS.md#reproduce-v233)

The animation illustrates a local simulation. The [example](docs/demos/warehouse.mjs) runs the v2.3.3 scheduler and review checks with fixed replies. Unzip the demo and open the HTML in a browser to try different answers without signing in or spending model credits.

## What's new in v2.3.3

| Question | How to check it |
| --- | --- |
| [When does the next group start?](docs/DEMOS.md#handoff) | Each worker declares the reports it needs. Unrelated groups can use free slots while a dependency is pending. A fixed, read-only grouped plan can have up to 50 roles. Concurrency is set separately. |
| [Can a real quote support the wrong answer?](docs/DEMOS.md#evidence) | Yes. The reviewer registers the questions before seeing the report. Swarm checks the label, quoted value and, when supplied, the physical line. Swarm rejects a truncated value even on the correct line. |
| [What happens after a restart?](docs/DEMOS.md#restart) | Eligible read-only work can resume from a complete local receipt. An uncertain submission stays on hold. A missing usage report cannot establish whether the provider charged you. |

Each worker gets its own instructions. Swarm condenses repeated text when it can preserve the original requirements. Cache reuse varies. See [group scheduling and recovery](docs/GROUPS.md) and [independent review](docs/REVIEW.md).

## Quick start

These commands install the legacy 2.3.3 CLI. For [3.5.3 setup](https://github.com/chd44/codex-swarm/blob/v3.5.3/README.md#get-started), use the full ZIP above.

You need macOS, Linux or WSL, Node.js 18+, Python 3.10+ and a signed-in Codex CLI on your PATH with `codex app-server` support. Snapshot review needs Git and at least one commit. No npm or pip dependencies are required.

**Use the release ZIP for everyday work.** Before upgrading, [check the current installation](#ways-to-run), back up the previous skill outside the discovery directory and keep the project’s `work/codex-swarm/` history. Finish active runs with their original version. Choose one installation method to avoid duplicate entries.

1. Download the [v2.3.3 skill ZIP](https://github.com/chd44/codex-swarm/releases/download/v2.3.3/codex-swarm-v2.3.3.zip) and [SHA256SUMS.txt](https://github.com/chd44/codex-swarm/releases/download/v2.3.3/SHA256SUMS.txt). In the download directory, compare the output of the command below with the ZIP entry in the checksum file.
2. Extract the single `codex-swarm` folder into `~/.agents/skills/`. Check that `~/.agents/skills/codex-swarm/SKILL.md` exists.
3. Check the version below, then open a new Codex chat and type `$codex-swarm`.

```sh
shasum -a 256 codex-swarm-v2.3.3.zip
```

The [full distribution](https://github.com/chd44/codex-swarm/releases/download/v2.3.3/codex-swarm-v2.3.3.tar.gz) also uses the release channel. For the full source and tests, extract it, enter `codex-swarm-v2.3.3`, run `python3 install.py codex` and keep that directory in place.

<details>
<summary>Install v2.3.3 from the Git tag (development channel)</summary>

The skill installer and a Git clone both use the repository source. The development and release channels keep separate histories and chat bindings. See [runtime isolation](docs/RUNTIME.md).

> Use $skill-installer to install https://github.com/chd44/codex-swarm/tree/v2.3.3/skills/codex-swarm

Alternatively, run the commands below. Keep the checkout in place because the installer links to it.

```sh
git clone --depth 1 --branch v2.3.3 https://github.com/chd44/codex-swarm.git
cd codex-swarm
python3 install.py codex
```

</details>

**Check your installation.** Run the command that matches your install method. It should print `codex-swarm 2.3.3` without starting any workers. This checks the launcher version. An open panel may still be running an older compatible version.

```sh
# Skill installer, using its default destination
python3 "${CODEX_HOME:-$HOME/.codex}/skills/codex-swarm/scripts/swarm.py" --version

# ZIP or the source installer above
python3 ~/.agents/skills/codex-swarm/scripts/swarm.py --version
```

If you installed elsewhere, use that skill’s directory. Open a new chat. If the skill is missing, restart Codex and check for duplicate copies. Run `node --version`, `python3 --version`, `codex login status` and `codex app-server --help` in the same environment. The 2.3.3 CLI uses WSL on Windows. For native Windows, follow the [3.5.3 guide](https://github.com/chd44/codex-swarm/blob/v3.5.3/README.md#get-started).

**Preview a plan without spending quota.** After installing the ZIP, run this from the project directory. Two independent, substantial tasks should select `swarm`. This command starts no workers.

```sh
python3 ~/.agents/skills/codex-swarm/scripts/swarm.py --explain-route --parallel-units 2 --heavy-units 2 --needs-review
```

**Try it in Codex.** Type `$`, select **Codex Swarm** and describe your goal. For a first run, try the [read-only example](#who-works-on-your-request). Open the watch link to follow assignments and replies.

You can also use [Antigravity or the CLI](#ways-to-run).

## Who works on your request?

| Ask Codex to… | What happens |
| --- | --- |
| Rewrite a login error message | **Direct** · The current chat edits and checks the copy without starting a team. |
| Fix duplicate charges after a reconnect | **One writer, two independent checks** · A fresh session tries to break the fix. Another runs the project's regression tests on the same snapshot. |
| Build two storage adapters for the same API | **Parallel development** · If both adapters can be built independently and enough slots are available, the coordinator (the queen) gives each writer a separate Git worktree. Reviewers can test both changes together. |

Try a read-only run to see how one agent checks another's findings. Live runs use your Codex account quota.

```text
$codex-swarm Find one edge case this project is likely to miss. Have another agent verify it independently. Include file locations and reproduction steps. Keep the project read-only.
```

### From the terminal

These commands use model quota and run from a source checkout. For a standalone installation, use the installed skill’s `scripts/swarm.py` path instead.

**Read-only tour.** Two members inspect the checkout and a third collects their findings.

```sh
python3 scripts/swarm.py --workspace . --goal 'Assign one member to explain the launcher, another to inspect the tests, and a third to summarize both.'
```

**Review a file change.** Run inside this Git checkout with a commit at HEAD. Open the builder’s details, select **Diff**, read the patch, and confirm **Apply reviewed changes** to apply it.

```sh
python3 scripts/swarm.py --workspace . --write --max-reworks 1 --turn-budget 4 --goal 'Have a builder create swarm-example.txt in a Git worktree with one line of greeting. Give a read-only verifier just that dependency. Check the file directly in the snapshot with a read-only command. Leave the patch for manual review.'
```

### Follow a run

Starting or reopening a run from the CLI opens the manager in your browser. Use `--panel` in a headless shell to print the links. Keep the one-time manager URL private. Follow-ups and new assignments to an existing hive run silently by default.

Select a worker to send a message. Active workers can receive updates while they work. Queued workers receive them when they start. If delivery fails, the panel keeps your draft.

The mailbox groups replies with the original message. Filter by member to see both sides of a conversation, or open the timeline to see all events in order. Select an arrow in the handoff graph to read the messages behind it.

### Limit a new run to its workspace

Use `--workspace-only` when the task is limited to the selected workspace. Ordinary readers may read that workspace, excluding the run store and repository metadata. Writers need individual Git worktrees. Code checks use their own snapshots and, when needed, a private scratch directory. The system runtime remains available. The engine checks the service's profile before sending work, including a new thread for a reply. Resuming keeps the existing policy. For a narrower per-role list of inputs, use project controls.

## Choosing a strategy

When you invoke the skill, the current chat chooses a strategy without an extra model call. You can override the choice. Follow-ups stay with the existing run.

- **Direct** works well for small changes and tasks that one person can check quickly.
- **Independent review** gives one writer two fresh reviewers when edits share core logic or a mistake would be costly. A short task can still need review.
- **Parallel work** makes sense when at least two substantial tasks can run independently and save more time than setup and review take. Parallel edits require a clean Git baseline, two available slots and enough budget for planning and review. Each writer’s changes need review before you apply them manually.

### Preview the CLI decision

With `--strategy auto`, the CLI uses flags to choose a strategy. It does not infer these details from your goal.

| Flag | What it tells the launcher |
| --- | --- |
| `--shared-core` | The edits touch shared logic. |
| `--needs-review` | The change needs independent checks. |
| `--parallel-units N` | N tasks can run independently. |
| `--heavy-units H` | H of those tasks are substantial enough to justify parallel work. Defaults to zero. |
| `--lightweight` | One writer can handle the work cheaply. Required checks still apply. |

Use `--strategy direct` to return control to the chat, `--strategy independent` for one writer and two checks, or `--strategy swarm` for a team. A plain `--goal` without strategy flags still launches a hive. Add `--explain-route` to preview the decision without starting a run.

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

One writer starts at Git HEAD. Two fresh sessions check the same snapshot in order, first with adversarial cases and then with the listed regression commands. Reviewers can leave suggestions without blocking approval. Automatic repairs require a specific requirement, the expected result and the observed result. A repair and both rechecks cost three more turns. Apply manually after both pass. Ordinary teams keep parallel planning with up to two corrective turns. See [review rules](docs/REVIEW.md).

## Pre-merge review

- The queen can assign a read-only verifier to an individual worktree or to several related worktrees. Other cross-worktree dependencies pass reports. Inspect the planning reason in the queen’s details and the commands, revision and outcome in the reviewer’s details.
- Joint checks combine disjoint changes from the same baseline in a private export. A conflict, stale input or missing evidence prevents application. Inspect the affected components, fix the cause, then rerun the relevant check.
- For individual snapshots the builder addresses explicit returns in its original worktree. All assigned verifiers recheck the revised files. Use `--max-reworks N` on a new run or **Usage limits** in the panel. The default is two automatic fixes per writer, and zero disables them. Repairs and rechecks share the turn budget.
- Open **Code review** to see revision IDs, decisions and command counts. After approval, inspect **Diff** and explicitly apply the reviewed revision. Blue folders, red returns and green approvals appear in replay and downloaded GIFs.
- After applying a change, a new edit needs a new review. Discarding a worktree invalidates its report and blocks dependent work. After a failed or interrupted repair, inspect the retained changes, then choose **Keep changes and request another review** to request a fresh review.
- Swarm reserves turns for rechecks. If a separate reply needs more turns, **Usage limits** shows the shortfall and suggests a new limit. Increasing it requires confirmation. [Workflow, limits and recovery](docs/REVIEW.md#workflow)

## Follow a handoff

Open **Hive and replay** to follow the writer and both reviewers. Return to **Overview** to check the snapshot, then open **Diff** on the writer. [v2.3.3 examples](docs/DEMOS.md#offline) · [Recorded pagination fix from v1.9.4](docs/DEMOS.md#pagination)

## Dispatch during planning

- The queen can put additional team-wide rules in `common` once. The local scheduler includes them in each assignment. Workers already receive the full original goal. For an independent read-only duty clearly identified there, `instruction: null` refers to its original ID. The engine checks for a whole ID token and never expands ranges to create workers. Writes, dependencies and IDs absent from the goal require explicit instructions.
- For independent read-only work with progress messages, `handoffs` defines shared sender and receiver instructions. Each entry in `links` connects one or more sender IDs to one receiver. Each complete link is eligible for dispatch after validation. If A and B both send to C, two free slots start A and C first. Under a single-slot limit, A and B can leave their messages before C starts. Scheduling adapts to limits without adding dependency edges.
- Each ID is assigned once across the entire plan. A link helps peers find one another. Only an actual send creates a letter. Work that needs an upstream result belongs in `tasks` with explicit dependencies. Existing batch and individual plans remain supported.
- Validated, explicitly read-only assignments without dependencies can start as the queen streams the final plan. For repeated inputs the queen can choose named IDs that share one instruction. Each ID launches once, subject to pause, budget, rate and concurrency limits.
- The queen can list individual tasks or batches first. Once the shared instructions are complete, each delimited batch ID can start independently.
- To send progress, use the [worker message format](docs/PANEL.md#worker-messages). Once both independent read-only assignments and the sending turn are confirmed, the engine can deliver to the recipient’s active turn before the queen finishes. If the recipient starts later, the saved message can still reach it after the sender finishes. Matching sends to the same recipient in one turn are deduplicated.
- The panel shows **Delivered during planning** only when the service confirms delivery while the queen is still planning (`acceptedDuringPlanning: true`). Check `receipt` separately for an answer. Pausing stops new deliveries. Messages to the queen, ordinary final-answer mentions and any new reply turns wait for full validation. If the plan fails, early deliveries remain in history and cannot be recalled. Pending letters are retained for review and never forwarded to a replacement team.
- Writes and dependent tasks wait for the complete plan. Clients without a streaming final answer fall back to full-plan validation. The panel indicates when the roster is still growing.
- Early reads count toward usage. An interrupted or inconsistent plan stops pending work and keeps earlier deliveries in the timeline. Let active reads finish or stop them before explicitly retrying the queen. Replanning can consume additional turns.

## When a task stalls

- **Can the browser start?** One worker checks the shared browser setup before others in the group begin.
- **Can the next task proceed?** A worker reporting blocked or partial work holds up dependent tasks. Follow-up messages stay separate from formal review decisions.
- **What will a retry reset?** Open **Choose model and retry** to preview affected tasks, cleared results and estimated extra turns. Cancel to leave the run unchanged.

## Message delivery and recovery

Workers report blocked, partial or failed work and requests for help on the first line of their response. Resolve the issue before retrying. A pilot checks shared browser prerequisites before matching workers start. Review verdicts remain separate from later replies. Resend rejected coordinator mail after recovery. Check evidence before repeating an unacknowledged request. Live coordinator follow-ups omit unchanged summaries and reload them on session restore.

- **Inline messages.** The service supplies a unique ID with each message added to an active turn. The recipient can reply on a separate final line using the [receipt format](docs/PANEL.md#worker-messages), with the supplied ID. A confirmed injection and matching reply produce `handled` and `receipt: true`. The main task report stays separate. A finished turn without a matching reply shows `delivered` without a receipt. This state ends the wait without spending another turn. A dedicated reply turn can answer its own letter directly.
- **After a restart.** Check `python3 scripts/swarm.py --status <run-directory>`. Entries in `pendingProgress` await validation. Validated, queued messages follow the usual pause, dependency and budget rules. Messages to unknown recipients and pending sends from an interrupted plan appear in `unsent`. Review or copy the original in the overview. A delivery with an uncertain outcome is flagged for review. The engine never automatically resends it or forwards provisional mail into a new plan.
- **Context.** Downstream and restored tasks keep the questions, participants and distinct replies. Each member’s identical report appears once. Old inline results are identified as whole-turn output and carry no per-letter confirmation. Receipts identify the responding message but cannot establish factual correctness.

## Automatic dispatch and replay

- Free planning supports up to 20 roles. A fixed read-only grouped plan can have up to 50 roles with a separate concurrency limit. For a release check, workers can review install instructions, packaging and test coverage in parallel. High-risk conclusions get priority for an independent check using a different method. A single check can use one worker. There are no preset staffing tiers. Additional workers can cost more and take longer. Actual concurrency depends on dependencies, the account and the service.
- Read-only workers and separate Git checkouts can run in parallel. Writers and replies sharing one directory take turns. Outside Git, ordinary worktree requests use the shared directory. A writer with snapshot verification requires a Git commit and stops before falling back to shared writes.
- A worker may end its delivery with a [request for a read-only helper](docs/PANEL.md#worker-messages). The queen can approve one extra read-only verifier for each original worker. Its downstream tasks wait for the review. Verifiers added this way cannot request another helper.
- Use **Usage limits** in the manager or start a run with `--max-parallel N` or `--turn-budget N`. Blank fields restore automatic dispatch. Every attempt to launch a worker, rerun, helper or independent reply counts as a turn. Initial planning and steering an active turn are excluded. The limit counts turns. Billing depends on your Codex account. Lowering a limit leaves existing work running.
- Rate limits pause new work. Dispatch restarts with one probe and scales up on success. Retry failed work manually. The panel explains waits for dependencies, messages, shared writes, rate limits and budgets.
- The retry dialog lists the selected worker, direct and indirect dependants, and tasks already queued. It counts each affected worker once. The estimate assumes one new turn per worker that needs to restart. Further replies, rework and reviews can add turns. A partial plan or an uncertain state has no exact estimate.
- The preview follows panel updates and keeps your model and effort selection. Cancelling sends no action. Confirmation still uses the existing full retry and its execution checks. You cannot pick a subset of dependants.
- In **Hive and replay**, select a bee to follow its tasks and letters. Select it again to restore the full view. **Download GIF** captures the current view, focus and speed. Playback advances by event. Exports over 100 steps prioritize review milestones and include the first and last steps. Check titles and message excerpts before sharing.

## Continue in the same chat

### Find a hive in chat

Swarm replies end with a local watch link and a reusable command. After a panel expires, use the command in the original workspace while its saved run is still available.

Ask Codex to reopen this chat’s hive or list the workspace history. For the exact chat shortcuts, see the [command reference](docs/PANEL.md#chat-shortcuts).

From the workspace, run `python3 scripts/swarm.py --workspace . --history` to list run IDs. Use `--open-history <ID>` to get a read-only link. Add `--bind-chat` to direct future follow-ups to that hive. If an offline run still has pending work, inspect it before resuming.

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
| Split dependent work | A directed acyclic task graph and named `@member` mail | Workers start when dependencies and related conversations are complete. Only the initial list of addresses on a line in a final reply queues follow-up mail. Names in the body do not trigger delivery. A downstream member receives handled replies from relevant message chains. |
| Review parallel edits | Separate Git worktrees | Each writer can start at HEAD in its own checkout. Review tracked changes and non-ignored new files, then apply the exact reviewed revision. |
| Explain how a result arrived | Timeline, handoff graph and GIF export | Step through assignments, deliveries and replies, or export an animation for a review. |

### Operating a run

- Add members by short ID or dispatch a batch on an ordinary run. Fixed grouped rosters stay locked after launch.
- A new hive inherits the invoking Codex chat’s indexed model and reasoning effort when available. The panel shows “Use the default Swarm model” when the chat model is missing or unavailable. If only its effort is missing or unsupported, the queen keeps the model and uses its default effort. The queen assigns a supported model and effort per task. You can override both when editing or retrying a member. For the fallback model, `--default-model ID` overrides `CODEX_SWARM_DEFAULT_MODEL`. An unavailable preference falls back to the reported default, then the first available model. A completed member can switch models for future replies.
- For a verifier to read the writer’s files, use [snapshot review](docs/REVIEW.md). Uncommitted work in the main checkout and ignored files are excluded. Discard a worktree only when you can delete its remaining files.
- `python3 scripts/swarm.py --status RUN_DIRECTORY` reads saved state. `--resume RUN_DIRECTORY` reopens the run. Closing the service retains state and worktrees. A stall warning appears after 180 seconds without activity by default. `--stall-seconds` changes the threshold for a new run.

<details>
<summary>Advanced reference · storage, diagnostics, usage and backend sleep</summary>

### Workspace storage (v1.8.0)

Open **Storage** at the top of the management panel. A watch link cannot list or change other hives. If a compatible v1.7 service is still serving the panel, finish pending work and reviews, close the old panels, then reopen by ID after that service exits.

1. **Inspect.** Compare history, worker Git worktrees and review snapshots. Sort by size or completion time, filter by status, or search titles and IDs. Select **Eligible for cleanup** to see eligible hives for the current cleanup mode. Choose **Show all** to see hidden entries and why each protected hive is skipped. Sizes estimate allocated file blocks. Actual free space may differ.
2. **Keep.** **Keep indefinitely** protects a hive across sessions. Removing this mark only changes the setting. The default is 30 days after completion, adjustable from 1 to 3650 days. The preview shows expired records and those due in the next seven days. Missing completion dates stay unknown. **Expiry, sleep and closing a panel never delete data automatically.**
3. **Preview.** Select one or more hives. **Remove large files only** removes verified worktrees and review copies while preserving tasks, letters, replies, timeline and usage. Future edits require a new worktree. **Delete entire hive** also removes history and requires a separate acknowledgement. Each preview expires in two minutes. Cancel to keep the files. Back up important data first. Confirmed removal is irreversible.
4. **Review the result.** The panel skips registered, paused, incomplete, undelivered, unreviewed, unapplied, pinned and uncertain records. A chat binding also prevents deleting the entire hive. Confirmation rechecks each selection, including changes in the delivered files, worker copies and snapshots. Refresh after an interruption to check the result.

Release packages store runs in `work/codex-swarm/.release/<run-id>/`. Git installs use `.development/`. Each run records completion in `state.json`. Retention and pins live in the channel’s `.storage-v1.json`. Keep management links private because they can affect other hives in the same workspace. Cleanup leaves project sources, other projects, Codex chat history and shared Git objects alone.

### Run diagnostics and mail timing (v1.7.0)

Use the [diagnostic shortcut](docs/PANEL.md#chat-shortcuts) in the original chat, select **Diagnostics** at the top right of the panel, or run `python3 scripts/swarm.py --workspace . --diagnose` with the original chat and workspace binding. Inspection opens no new panel, wakes no backend and spends no worker turns. Other visible tabs can still renew their own panels.

- **Why is it open?** Check the listener version and panel count, execution connection, tasks, pending delivery, reviews and unapplied files in this hive. Two files awaiting application can keep a panel available after the backend sleeps. Other hives contribute only to the count.
- **Is this live?** The command reports its launcher version and the data source. `live` confirms contact with the panel service, even if execution is disconnected. `saved` identifies a disk snapshot. A compatible 1.6 listener can still be serving panels. Finish outstanding work and let the old service close before reopening by ID for the new UI.
- **Where did a letter wait?** Select the duration or status in **Mailbox** to see the breakdown, original message and reply. The full timeline and member details also offer **Message timing**. The clock begins at enqueue. It measures time to recipient readiness, then queueing and delivery confirmation, then time to an acknowledged reply. Ordinary mail waits for the primary task to end. Progress sends may join a running turn. Pauses and concurrency or turn limits can extend the second interval.
- Times are local observations. Delivery alone supplies no reply or round-trip duration. Missing or reversed timestamps stay unknown. Dispatch and retry policies are unchanged.

### Usage tracking (v1.6.0)

Open **Usage** for estimated credits and each member’s share. Switch to **Token** to compare token volumes. Expand **How credits are calculated** for an example or open a member row to check rates and subtotals by model. The overview and member detail also refresh as Codex reports usage. Total tokens are input plus output. Cached input and reasoning are already included in input and output respectively. Reruns and replies accumulate by member ID, with a separate line for each model. Removed members stay in the totals.

Estimates use the [OpenAI Standard purchased credit rates](https://developers.openai.com/codex/pricing/) dated 2026-12-13. Unknown models count toward tokens only. The panel flags missing reports. This excludes the outer chat and other tools. It does not measure the included plan allowance or affect dispatch.

Reopen a run or inspect `usage` via `--status <run-directory>`. Managers can expand **Other runs in this workspace** to compare runs from the same workspace. Watch links show only the current run. Earlier versions did not record these counters, so previous usage cannot be recovered.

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

**Upgrading and recovery.** New runs select a service by channel and engine identity. Existing runs keep their working directories and permissions. Find a run with `--history` and inspect it with `--open-history ID`. Use the original version and channel to continue work. Dispatch stops if the launcher cannot verify the original engine. Keep the old installation, runtime snapshots and unapplied worktrees.

</details>

## Local data and permissions

The launcher keeps its private listener registration under `$CODEX_HOME/codex-swarm/panel-shared/`. Keep those credentials and each run’s `session.json` private. Use a Codex CLI login saved under that home. The shared listener starts with a limited system environment. Project-specific shell variables, including API keys supplied only in the terminal, are not forwarded. Each hive uses its own launch path and chat ID. Select tool versions before starting a hive. The queen, workers and restored conversations use non-login shells so login profiles do not reorder the search path. Hives with write access to the same folder can still edit the same files.

The service binds to `127.0.0.1` on an ephemeral port. It validates the Host header and any supplied Origin. The manager uses a one-time opening ticket. The separate watch link grants read access to the run, including prompts and results. Treat both as private. The agent project sandbox defaults to read-only. `--write` enables project edits. The launcher stores its own run data under `work/codex-swarm/` in the selected workspace in either mode.

The built-in apply action checks a SHA-256 review revision, file conflicts and `git apply --check`. It applies to the working copy and leaves commits and pushes to the user. Review task instructions before authorizing a writable agent that can run shell commands.

## Development

In a clean Git checkout, run `python3 scripts/package_release.py dist --release-channel` to build the full distribution and standalone ZIP for the release channel. Omit `--release-channel` to keep the source configuration. The build reads tracked paths from the working directory and explicitly includes required release files. Both archives use the same skill bytes and ZIP-compatible dates. Review the checkout before sharing.

```sh
node --test
python3 scripts/swarm.py --help
```

The complete runtime lives in [skills/codex-swarm](skills/codex-swarm). The root `scripts/swarm.py` forwards to the same launcher.

Unit tests use disposable Git repositories and simulated Codex events. The CI matrix runs on macOS and Ubuntu with Node 18 and 22 and Python 3.10. The repository is distributed under the [MIT License](LICENSE). See [asset provenance](docs/ASSETS.md) for the pixel art and recorded media.

## Roadmap

These ideas have no scheduled release.

| Target | Work | Acceptance criteria |
| --- | --- | --- |
| **Mail and recovery** | Reduce queue time for ordinary messages. Offer opt-in recovery for stalled work. | Compare queue, delivery and reply times using the same 15 roles. Check for duplicate dispatch and verify individual receipts. Show the expected turns before recovery and never automatically resend mail with uncertain delivery. |
| **Later experiments · Collaboration and replay** | Evaluate `thread/fork`, an opt-in board and `@all` within a hive, grouped timelines and screenshots. | Fall back to saved context if branching fails. Preview recipients and budget impact before a broadcast. Support export preview and redaction. |

Issues and pull requests with a concrete use case or a reproducible test are welcome.
