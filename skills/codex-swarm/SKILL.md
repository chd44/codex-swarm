---
name: codex-swarm
description: Start a local pixel-art Codex team, manage worktrees, coordinate named agents, and replay their handoffs. Invoke with $codex-swarm or /codex-swarm.
---

Resolve `scripts/swarm.py` relative to this skill directory and use the user's intended workspace. With an explicit goal, tell the planner the inputs, scope, permission, and acceptance criteria available in the current chat. With only the skill name, open an empty hive or reopen the one already associated with this chat. Use the same directory for subsequent status and resume operations.

    python3 <skill-directory>/scripts/swarm.py --workspace <workspace> --panel [--goal <goal>]

Read the run directory and the final JSON line. If your host has a browser panel tool, open the returned `url` in the right panel. Display `watch` as a clickable, local read-only link. Only pass the one-time management URL to the panel tool. Keep session credentials out of chat. If a side panel is unavailable, the CLI without `--panel` opens the management UI in a local browser. A new CLI process with `--resume <run-directory>` can open the same run.

By default the Codex agent's project sandbox is read-only. Pass `--write` only for authorized project edits. Discuss the review step when a downstream task needs files written in another worktree. Independent implementations can select `worktree` in a writable Git checkout. Each such member starts from the current commit and keeps its project-relative working directory. Use the member's Diff action to review and apply changes to the main working copy. Discard only with user approval.

Assign readable IDs. Members send a message by including an actual roster handle, such as `@review`, on a line in their final answer. Mail waits for the recipient's primary task, then opens a follow-up turn. Quotes, code and escaped handles are ignored. For a real task, monitor both tasks and queued/delivering mail with `--status <run-directory>`. Report a blocked recipient rather than treating its mail as processed. A member's reply is stored separately from its initial deliverable.

Use the management panel to add or remove members, dispatch a batch, change a completed member's reply model, interrupt a reply, pause dispatch, or replay a run. The activity timeline includes stall reminders. The default inactivity threshold is 180 seconds. New runs accept `--stall-seconds` and `--default-model`. CLI help lists all flags.

The launcher reads only the model and reasoning effort indexed for the invoking CODEX_THREAD_ID in the local Codex store. The queen inherits available settings; a missing or unavailable chat model is labeled “使用 Swarm 默认模型” in the panel. The fallback model can be configured with --default-model. The queen assigns a catalog-supported model and effort for each worker. Forward any explicit task-specific choices in the goal.
