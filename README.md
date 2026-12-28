# Codex Swarm 3.0 RC3

[简体中文](README.zh-CN.md) · [Install](#installation-and-rollback) · [Stable 2.3.3](https://github.com/chd44/codex-swarm/releases/tag/v2.3.3)

**[3.0 RC3 · Release candidate](https://github.com/chd44/codex-swarm/releases/tag/v3.0.0-rc.3)** · [Try the skill ZIP](https://github.com/chd44/codex-swarm/releases/download/v3.0.0-rc.3/codex-swarm-v3.0.0-rc.3.zip) · [SHA-256](https://github.com/chd44/codex-swarm/releases/download/v3.0.0-rc.3/SHA256SUMS.txt)

**Try native subagents in Codex.** Assign work in chat, watch the pixel hive and ask for a missing check before a patch reaches your working copy. RC3 targets macOS and trusted Git projects with Python checks. The dashboard is read-only. Swarm is an installed skill invoked with `$codex-swarm`. It does not register a built-in `/swarm` command.

### The dashboard opens with the plan

Start an authorized Swarm task from a supported Codex desktop chat. RC3 opens the read-only pixel dashboard in the right-hand browser pane. It shows worker activity, deliveries and replay. The same run reuses its active viewer. Keep giving instructions in chat.

The [chat adapter](skills/codex-swarm/scripts/codex-panel.cjs) uses the built-in Codex browser only. A terminal alone cannot open the pane. With no desktop integration, work continues in chat. Ask to skip the dashboard or use `--no-panel` when creating a plan. Status checks and history lookups never open it. A viewer with no authenticated reads expires after about 90 seconds.

## What changes in 3.0

| Workflow | Stable 2.3.3 | 3.0 RC3 |
| --- | --- | --- |
| Assign work | Swarm launches worker sessions through the Codex CLI. | The lead chat delegates to native Codex subagents and can ask the same reviewer for another check. |
| Check a patch | A blind reviewer looks for defects. A second worker runs regression checks. | A fresh reviewer designs counterexamples. The lead runs pinned Python checks and approved probes on the frozen patch in a restricted process. |
| Decide whether to merge | Inspect the workers’ verdicts and evidence. | The lead checks each requirement against the evidence, including what went untested, before accepting a verdict. Applying the reviewed revision still needs authorization. |
| Follow progress | Use dashboard controls or chat. | Watch live progress and replay handoffs on the read-only pixel dashboard. Send instructions in chat. |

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

## Installation and rollback

Use a Mac with Git, Python 3.10+ and Node.js 22. The release tests used Python 3.14 and Node.js 22. You need a Codex host that supports native subagents, exposes the current thread ID and saves local session logs. The skill instructions and panel are primarily in Chinese.

1. Download the **skill ZIP** and **SHA256SUMS.txt** above. In your downloads directory, verify the ZIP with the command below. Continue only if it reports `OK`.
2. Finish active work first. If `~/.agents/skills/codex-swarm` exists, move that directory or symlink intact to a backup **outside** any skills directory. Keep its original files and the project's `work/codex-swarm` directory.
3. Extract the ZIP's single `codex-swarm` folder into `~/.agents/skills/`. Open a fresh Codex chat. If discovery has not refreshed, restart Codex when convenient.

```sh
grep '  codex-swarm-v3.0.0-rc.3.zip$' SHA256SUMS.txt | shasum -a 256 -c -
```

Check the installed version and preview a plan without starting agents.

```sh
skill="$HOME/.agents/skills/codex-swarm/scripts/swarm.py"
python3 -IB "$skill" --version
python3 -IB "$skill" --explain-route --parallel-units 2 --heavy-units 2 --needs-review
```

Expect `codex-swarm 3.0.0-rc.3` and a route of `swarm`. To install from this tag's source checkout, run `python3 install.py codex` with the target path free. The installer links to the checkout, so keep it in place.

**Roll back** by moving the RC folder or link outside the discovery directory and restoring your saved entry at the same path. If you have no backup, reinstall [stable 2.3.3](https://github.com/chd44/codex-swarm/releases/tag/v2.3.3). Keep only one active copy. Use the original version to continue a previous run. RC3 can list and inspect compatible history but does not migrate active tasks.

## Try one review

> $codex-swarm In this clean Git project, fix the duplicate event bug in parser.py. You may delegate to one writer and a fresh blind reviewer. Use the committed check `python3 -IB checks/events.py`. Ask the reviewer to test one boundary case and report any untested requirements. Show me the evidence and diff before applying anything.

Use paths from your own project. The lead coordinates in the current chat. The reviewer sees the requirements and frozen code, without the author's self-assessment. A failed test setup can be corrected only after the lead checks the original evidence. Both records are kept. A genuine output mismatch cannot be replaced. The final evidence check is a working instruction for the lead, so a human should still inspect critical decisions.

## Limits

- Use trusted projects without secrets. A worker inherits host permissions. The restricted process covers the checks it runs. It does not sandbox the entire conversation.
- Code review accepts one to five precommitted Python checks. The macOS guard must start successfully. If it cannot, review blocks. Do not rely on this release for arbitrary shell checks, Linux or Windows code review.
- Parallelism depends on your host and available slots. Pausing stops new assignments. Closing the chat leaves no always-on dispatcher. For dashboard controls or the previous CLI workflow, keep 2.3.3.
- For details see the [skill instructions](skills/codex-swarm/SKILL.md), [verification steps](docs/VERIFY.md) and [art credits](docs/ASSETS.md).
