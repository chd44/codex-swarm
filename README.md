# codex-swarm · v1.3.1

[简体中文](README.zh-CN.md)

Give the queen a goal in Codex or Antigravity. She picks a team. In the local panel you can see who is investigating, building or reviewing, then select one bee to follow its messages.

[Replay this run offline](https://github.com/chd44/codex-swarm/releases/download/v1.3.1/codex-swarm-real.html) · [Watch the video](https://github.com/chd44/codex-swarm/releases/download/v1.3.1/swarm-live.mp4) · [Full GIF](https://github.com/chd44/codex-swarm/releases/download/v1.3.1/real-15-full.gif) · [Run evidence](docs/REAL-RUN.md)

**We asked 15 Codex workers to review codex-swarm itself.** Five groups compared the docs, implementation and tests. They exchanged 18 messages and handled all 18. We specified the team size for this review. All 15 initial turns overlapped for 4.94 seconds.

![Fifteen Codex workers exchange findings about five features in a recorded review of codex-swarm](docs/media/swarm-live.gif)

*Recorded events with waits shortened. Watch 04 → 09 → 14 in the fourth column. They found a missing test for GIF export. How many steps survive a 200-step replay? [Follow the review](docs/REAL-RUN.md).*

[More recordings and examples](docs/DEMOS.md) · [Separate test with no team size specified](docs/DEMOS.md#measured)

## Quick start

Use macOS, Linux or WSL with Node.js 18+, Python 3.10+ and a signed-in Codex CLI on your PATH. The CLI must support `codex app-server`. Git is required for isolated worktrees. No package installation is required.

**Start from a Codex chat.** For a fresh install of [v1.3.1](https://github.com/chd44/codex-swarm/releases/tag/v1.3.1), run these commands.

```sh
git clone --branch v1.3.1 https://github.com/chd44/codex-swarm.git
cd codex-swarm
python3 install.py codex
```

Open a new Codex chat and enter `$codex-swarm inspect this project’s test coverage and have a second worker review the findings`. Hosts with a slash entry also accept `/codex-swarm`. Open the panel link in the reply to see the assignments and messages.

**Read-only tour.** Two members inspect the checkout and a third collects their findings.

```sh
python3 scripts/swarm.py --workspace . --goal 'Assign one member to explain the launcher, another to inspect the tests, and a third to summarize both.'
```

**Review a file change.** Run inside this Git checkout with a commit at HEAD. Open the builder’s details, select **查看改动 / Diff**, read the patch, and confirm **合回已审阅的改动** to apply it.

```sh
python3 scripts/swarm.py --workspace . --write --goal 'Give a builder an isolated worktree to create swarm-example.txt with one line of greeting. Ask a separate reader to review the greeting from the builder’s report.'
```

<details>
<summary>See the v1.3.1 overview and patch review screens</summary>

These screenshots use sample session-refresh data. Inspect the worker’s patch before applying it to your checkout.

![Overview with worker assignments, pending replies and a patch to review](docs/media/panel-overview.png)

![Worktree review showing a sample change to auth/refresh.ts](docs/media/worktree-diff.png)

</details>

The panel is currently in Chinese. **总览** shows progress, **留言板** shows messages, **成员** manages the team, and **蜂巢与回放** opens the replay. Starting a new run or reopening one with the CLI opens the manager in a browser. Sending a follow-up or assigning a goal to an existing hive runs silently by default. In a headless shell, use `--panel` to obtain the local links. Keep the one-time manager URL private.

Start the hive from chat with `/codex-swarm` and a goal. In the management panel, open a running member to send a message to its current turn. A worker can send a progress update on its own line as `发送 @worker-id message` and continue its task. Running recipients receive it in their current turn; queued recipients wait for dispatch. A mention in a final answer goes through the mailbox. If your message fails to send, the member panel keeps the draft so you can edit and retry. The overview shows outstanding messages and worktree changes awaiting review.

The board groups related messages and replies by default. Switch to chronological order, or select an arrow in the handoff or mention graph to see its source posts.

## Follow a handoff

**Select a worker.** In **蜂巢与回放** (Replay), select 08 and press play. Follow the cart task from 03 to 08 to 13. Select 08 again to restore the full view. This recording uses the [illustrative cart example](https://github.com/chd44/codex-swarm/releases/download/v1.3.1/codex-swarm-demo.html).

![Selecting 08, replaying its incoming and outgoing messages, and returning to the whole team](docs/media/click-to-follow.gif)

**Watch a recorded collaboration.** In a community garden demo repo, `@scout` checked Saturday’s schedule, `@builder` wrote an opening-hours card in an isolated worktree and `@review` checked the time and meeting place. Both named messages received replies. The patch was reviewed and applied. Here is the original event sequence replayed in v1.3.1.

![Three workers verify the schedule, make the card and review it](docs/media/garden.gif)

[Recorded 15-worker dispatch](docs/media/dispatch-15.gif) · [08 only](docs/media/follow-08.gif) · [Handoffs and mentions](docs/DEMOS.md#graphs) · [Smaller MP4](docs/media/swarm-replay.mp4)

## Dispatch during planning in v1.3.1

- Validated, explicitly read-only assignments without dependencies can start as the queen streams the final plan. For repeated inputs the queen can choose named IDs that share one instruction. Each ID launches once, subject to pause, budget, rate and concurrency limits.
- Writes, dependent tasks and message delivery wait for the complete plan. Clients without a streaming final answer fall back to full-plan validation. The panel indicates when the roster is still growing.
- Early reads count toward usage. An interrupted or inconsistent plan stops pending work and keeps earlier deliveries in the timeline. Let active reads finish or stop them before explicitly retrying the queen. Replanning can consume additional turns.

## Automatic dispatch and replay

- A simple edit may need one worker. Two independent reviews can start together before a summary, and 15 independent readings can start at once. Actual model throughput depends on the account and service.
- Read-only workers and separate Git checkouts can run in parallel. Writers and replies sharing one directory take turns. A worktree request outside a Git repo uses the shared directory. Files do not sync automatically between checkouts.
- A worker may end its delivery with a separate line such as `@coordinator 请求增援 核对数据来源`. The queen can approve one extra read-only verifier for each original worker. Its downstream tasks wait for the review. Verifiers added this way cannot request another helper.
- Use **用量保护** in the manager or start a run with `--max-parallel N` or `--turn-budget N`. Blank fields restore automatic dispatch. Every attempt to launch a worker, rerun, helper or independent reply counts as a turn. Initial planning and steering an active turn are excluded. This budget measures turns, not billing. Lowering a limit leaves existing work running.
- Rate limits pause new work. Dispatch restarts with one probe and scales up on success. Retry failed work manually. The panel explains waits for dependencies, messages, shared writes, rate limits and budgets.
- In **蜂巢与回放**, select a bee to follow its tasks and letters. Select it again to restore the full view. **下载 GIF** captures the current view, focus and speed. Playback advances by event. Exports over 100 steps sample the history and include the last step. Check titles and message excerpts before sharing.

## Continue in the same chat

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

The installer links the skill to this checkout, so keep the checkout in place. It preserves existing installations. For project scope, pass `--skills-dir .agents/skills` in the desired workspace and invoke the installer by its path. All three entry points use your local Codex CLI. Host discovery details are in the [Codex skill guide](https://developers.openai.com/codex/skills/) and [Antigravity skill guide](https://antigravity.google/docs/skills/).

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
- If a verifier needs the writer’s **files**, pause dispatch before it starts, review and apply the changes, then resume. A dependency automatically passes the upstream report. Explicitly discard a worktree only when its remaining files can be deleted.
- `python3 scripts/swarm.py --status RUN_DIRECTORY` reads saved state. `--resume RUN_DIRECTORY` reopens the run. Closing the service retains state and worktrees. A stall warning appears after 180 seconds without activity by default; `--stall-seconds` changes the threshold for a new run.

## Local data and permissions

The service binds to `127.0.0.1` on an ephemeral port. It validates the Host header and any supplied Origin. The manager uses a one-time opening ticket; the separate watch link grants read access to the run, including prompts and results. Treat both as private. The agent project sandbox defaults to read-only; `--write` enables project edits. The launcher stores its own run data under `work/codex-swarm/` in the selected workspace in either mode.

The built-in apply action checks a SHA-256 review revision, file conflicts and `git apply --check`. It applies to the working copy and leaves commits and pushes to the user. Review task instructions before authorizing a writable agent that can run shell commands.

## Development

```sh
node --test
python3 scripts/swarm.py --help
```

Unit tests use disposable Git repositories and simulated Codex events. The CI matrix runs on macOS and Ubuntu with Node 18 and 22 and Python 3.10. The repository is distributed under the [MIT License](LICENSE). See [asset provenance](docs/ASSETS.md) for the pixel art and recorded media.

## Roadmap

Potential next steps include context branching with `thread/fork`, an opt-in broadcast board and `@all`, optional recovery for stalled work, and grouped timelines with screenshots. Issues and pull requests with a concrete use case or a reproducible test are welcome.
