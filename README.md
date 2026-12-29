# Codex Swarm 3.1.3

[简体中文](README.zh-CN.md) · [**Download for macOS**](https://github.com/chd44/codex-swarm/releases/download/v3.1.3/codex-swarm-v3.1.3-macos.zip) · [Release notes](https://github.com/chd44/codex-swarm/releases/tag/v3.1.3) · [SHA-256](https://github.com/chd44/codex-swarm/releases/download/v3.1.3/SHA256SUMS.txt)

Run a team of native Codex agents from a local project chat. Follow assignments, messages, handoffs and usage in a read-only pixel dashboard. The board opens in the right sidebar when the lead creates a plan. Close the tab to leave just a link in the conversation. Click it in the original chat to return to the same run, even after the work is done.

## Install the sidebar

Use a Mac with Git, Python 3.11+, Node.js **22**, and a Codex desktop app that supports local plugins, MCP Apps file viewers, native subagents and local session logs. Start Codex at least once. The installer registers a local plugin through the desktop CLI and links the skill at `~/.agents/skills/codex-swarm`. No prior Swarm version is required.

1. Download the **macOS ZIP** and **SHA256SUMS.txt** to an empty folder. In that folder, run the check below. Continue only if it prints `OK`.
2. Finish existing Swarm tasks. If you already have the skill, move its folder or symlink outside the skill discovery directories first. Keep the original release and all project histories. The installer stops on a name collision.
3. Extract the package once. If Finder already extracted it, skip the unzip line.

```sh
grep '  codex-swarm-v3.1.3-macos.zip$' SHA256SUMS.txt | shasum -a 256 -c -
```

```sh
unzip codex-swarm-v3.1.3-macos.zip
cd codex-swarm-v3.1.3
python3 -IB scripts/sidebar_install.py install
python3 -IB scripts/sidebar_install.py check
```

Open a **new local project chat** and try this in a project that contains README.md.

> Use `$codex-swarm` to assign one read-only worker to count the level-two headings in README.md. Verify the result without editing the project.

If prompted for a file viewer, select **Swarm · 蜂巢**. If the desktop CLI is in a custom location, set `SWARM_CODEX_CLI` to its absolute path. Keep Node 22 on the path. If the dashboard cannot load, continue in chat without creating another plan. Ask to skip the panel with `--no-panel`. The older browser viewer is available on explicit request.

## Packages and rollback

- The macOS ZIP and the versioned source tarball contain the sidebar installer, skill, tests and source. The smaller [skill-only ZIP](https://github.com/chd44/codex-swarm/releases/download/v3.1.3/codex-swarm-v3.1.3.zip) and `install.py codex` install only the skill. They omit plugin registration.
- To deactivate this public installation, run `python3 -IB ~/.local/share/codex-swarm/releases/v3.1.3/switch.py uninstall`. It removes its skill link and plugin registration while retaining version files and project data. Restore your previous skill entry, or run the same command with `install` to reactivate.
- Use the original version for older tasks. A 3.1.3 link points to one run and is scoped to its coordinator chat. Keep its `work/codex-swarm` directory. Estimated credits can differ from actual charges.
- [Version 2.3.3](https://github.com/chd44/codex-swarm/releases/tag/v2.3.3) remains available on `main` for the earlier CLI workflow. The 3.1.3 source is on the `v3.1.3` tag.

## Try one review

> $codex-swarm In this clean Git project, fix the duplicate event bug in parser.py. You may delegate to one writer and a fresh blind reviewer. Use the committed check `python3 -IB checks/events.py`. Ask the reviewer to test one boundary case and report any untested requirements. Show me the evidence and diff before applying anything.

Use paths from your own project. The lead coordinates in the current chat. The reviewer sees the requirements and frozen code, without the author's self-assessment. A failed test setup can be corrected only after the lead checks the original evidence. Both records are kept. A genuine output mismatch cannot be replaced. The final evidence check is a working instruction for the lead, so a human should still inspect critical decisions.

## Limits

- Use trusted projects without secrets. A worker inherits host permissions. The restricted process covers the checks it runs. It does not sandbox the entire conversation.
- Code review accepts one to five precommitted Python checks. The macOS guard must start successfully. If it cannot, review blocks. Do not rely on this release for arbitrary shell checks, Linux or Windows code review.
- Parallelism depends on your host and available slots. Pausing stops new assignments. Closing the chat leaves no always-on dispatcher. For dashboard controls or the previous CLI workflow, keep 2.3.3.
- For details see the [skill instructions](skills/codex-swarm/SKILL.md), [verification steps](docs/VERIFY.md) and [art credits](docs/ASSETS.md).
