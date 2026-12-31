# Codex Swarm 3.5.3

[简体中文](README.zh-CN.md) · [**Download the full ZIP**](https://github.com/chd44/codex-swarm/releases/download/v3.5.3/codex-swarm-v3.5.3-desktop.zip) · [SHA-256](https://github.com/chd44/codex-swarm/releases/download/v3.5.3/SHA256SUMS.txt) · [Release notes](https://github.com/chd44/codex-swarm/releases/tag/v3.5.3) · [Get started](#get-started)

Coordinate native Codex agents in chat. One agent edits a separate Git worktree. A fresh reviewer checks a frozen copy of the changes. Swarm runs pinned Python checks and counterexamples under OS restrictions. You choose whether to apply the reviewed revision. **Windows runs natively in PowerShell or CMD without WSL.**

Follow handoffs, messages and usage on a read-only pixel dashboard when your Codex host supports the sidebar. If the chat is in the background, return to it to see the first frame. Reopen a saved run from the original chat or view a finished run as a private offline HTML replay.

## Platform support

**New in 3.5.3**　The built-in sidebar loads the first snapshot and artwork in parallel and acknowledges the first visible frame immediately after it renders. Windows workers now prefer UTF-8 pipes for registration and delivery, avoiding temporary command files. Codex approval rules still apply.

| Platform | Tested with isolated writes and review |
| --- | --- |
| Windows 10 | [Enterprise 22H2 x64](https://github.com/chd44/codex-swarm/actions/runs/52539023451/job/162551678719) in a Microsoft evaluation VM |
| Windows 11 | [Enterprise 26H2 native x64](https://github.com/chd44/codex-swarm/actions/runs/52642060057/job/162906042967) in a Microsoft evaluation VM, [native ARM64](https://github.com/chd44/codex-swarm/actions/runs/52647875812) and [x64 Python on ARM64](https://github.com/chd44/codex-swarm/actions/runs/52647875812/job/162925593295) |
| Windows Server | [2025 x64](https://github.com/chd44/codex-swarm/actions/runs/52647875812) |
| Linux | Ubuntu 24.04 [x86-64](https://github.com/chd44/codex-swarm/actions/runs/52647875812) and ARM64 |
| macOS | Apple silicon with the macOS sandbox |

The table summarizes 3.5.0 coverage. In one foreground test of these changes on Windows 11 x64, the first frame was acknowledged in 823 ms and both workers delivered Chinese text. A background chat may have to be brought into view before the board appears.

Use **Python 3.11+, Node.js 22, Git** and a Codex host with native subagents and local session records. Use trusted projects only. Read-only assignments do not change a worker's underlying host permissions.

- **Windows** requires an ordinary account, standard CPython, Git for Windows and a local fixed NTFS volume. A low-privilege app container and a Windows job object restrict each check. Windows x64 tests used CPython 3.11 and 3.14. Native x64 needs no ARM64 interpreter.
- **Linux** requires Landlock ABI 3 or later, `libseccomp.so.2` and `/proc` for isolated checks.
- **macOS** uses the built-in sandbox for isolated checks.

In the extracted folder, run the following before starting a write plan. On macOS and Linux, use `python3`.

```sh
python -IB scripts/swarm.py --check-isolation
python -IB tests/check.py --require-write
```

Look for `"available": true`, then confirm that the second command completes a Git write and review in a temporary repository. These tests make no model requests. If isolation is unavailable, Swarm keeps read-only coordination and replay available. Keep system protections enabled.

On Windows 11 ARM64, prefer native ARM64 Python and Node.js. For an [x64 caller on Windows 11 ARM64](https://github.com/chd44/codex-swarm/actions/runs/52647875812/job/162925593295), use a separate trusted ARM64 CPython installation with the same major and minor version. Set `SWARM_ARM64_PYTHON` to its absolute python.exe path in that terminal before testing. Only the restricted worker uses the companion installation. The launcher does not search the project for another interpreter.

On Windows, the broker stages a disposable read-only runtime. It uses the executable's manifest for static imports when a copied CPython DLL or extension has a byte-identical one. The modified copies no longer carry valid original signatures. The installed interpreter stays untouched. If local policy blocks these copies, keep using read-only mode. Never disable application control.

## Get started

All three platforms use the [same full ZIP](https://github.com/chd44/codex-swarm/releases/download/v3.5.3/codex-swarm-v3.5.3-desktop.zip). Compare its SHA-256 digest with [SHA256SUMS.txt](https://github.com/chd44/codex-swarm/releases/download/v3.5.3/SHA256SUMS.txt) before extracting. Use Get-FileHash in PowerShell, sha256sum on Linux or shasum -a 256 on Mac. Extract codex-swarm-v3.5.3-desktop.zip into a permanent folder. In the extracted directory, run the offline tests before installation. Choose one installation method. Both use the same skill location.

### Standalone skill

Use a normal Windows account and a local NTFS folder. PowerShell and CMD accept the following commands. If your installation provides the Python launcher, you may use `py -3` instead of `python`.

```powershell
python -IB tests/check.py
python -IB install.py codex
python -IB scripts/swarm.py --version
```

To test a specific desktop release before installation, use `python -IB tests/check.py --windows-client 10` or `--windows-client 11`. This rejects Windows Server and mismatched builds and requires isolated writes.

On Ubuntu, other Linux distributions or macOS, use these commands.

```sh
python3 -IB tests/check.py
python3 -IB install.py codex
python3 -IB scripts/swarm.py --version
```

Keep the extracted directory. The skill links to it. To deactivate, remove only the link at ~/.agents/skills/codex-swarm after verifying its destination. The [smaller standalone ZIP](https://github.com/chd44/codex-swarm/releases/download/v3.5.3/codex-swarm-v3.5.3.zip) is for manual skill installation only. In PowerShell, set `$OutputEncoding = [System.Text.UTF8Encoding]::new($false)` before piping a single operation object with `$operation | ConvertTo-Json -Compress -Depth 20 | & $python -IB $cli --run $run --command-stdin`. The UTF-8 input limit is 1 MiB including newlines and any BOM. Choose one of `--command-stdin`, `--command-file` or `--command`. For older runs use the options supported by their original build.

### Install the skill and sidebar together

If you already use the 3.1.3, 3.5.0, 3.5.1 or 3.5.2 sidebar, keep the installed version and task folders. Run the new installer from the extracted 3.5.3 folder. Start the desktop application once before the first installation. On Windows and Linux, set SWARM_CODEX_CLI to the absolute path of your host's CLI with local marketplace and plugin support. Windows needs an actual .exe. The installer detects the default macOS application paths. Run the following in the extracted folder, using `python` on Windows.

```sh
python3 -IB scripts/sidebar_install.py install
python3 -IB scripts/sidebar_install.py check
```

The installer registers a local plugin through the desktop CLI. Keep existing version directories and task records. Resolve any conflict with a manually managed skill before upgrading. When the host lacks plugin support, use a standalone installation in an unoccupied skill location.

After initial connection, the next open or link click in the same chat uses the active compatible build. Open panels continue working. A resident 3.1.x connection must first be recreated by Codex. The installer never triggers a global reload. Try this in a project that contains README.md.

> Use `$codex-swarm` to assign one read-only worker to count the level-two headings in README.md. Verify the result without editing the project.

If prompted for a file viewer, select **Swarm · 蜂巢**. If the desktop CLI is in a custom location, set `SWARM_CODEX_CLI` to its absolute path. Keep Node 22 on the path. If the dashboard cannot load, continue in chat without creating another plan. Ask to skip the panel with `--no-panel`. The optional legacy browser helper requires a Unix shell.

## Recover a finished board

Ask the original coordinator to reopen the saved run ID. A chat that predates plugin activation may lack a live viewer until the host reconnects. Keep running tasks active. After collecting the last events use `--run RUN --board-link` for the preferred link, or `--run RUN --replay` for an explicit offline copy. The local HTML includes displayed work, messages and results. Anyone who can read that file can view it. Keep it private. No export occurs for active work, disabled panels, browser mode or read-only status queries.

## Packages and rollback

- Use the desktop installer for sidebar updates. Retain every installed release. Copying the skill alone does not upgrade the viewer.
- Run `python3 -IB switch.py rollback` from the active release under `~/.local/share/codex-swarm/releases/` (use python on Windows) to restore its predecessor. Use uninstall to deactivate a fresh install.
- Keep the original work/codex-swarm directory. The installed CLI routes existing tasks to their original builds. Each link is scoped to its coordinator chat.

## Try one code review after a successful probe

> $codex-swarm In this clean Git project, fix the duplicate event bug in parser.py. You may delegate to one writer and a fresh blind reviewer. Use the committed check `python3 -IB checks/events.py`. Ask the reviewer to test one boundary case and report any untested requirements. Show me the evidence and diff before applying anything.

Use paths from your own project. The lead coordinates in the current chat. The reviewer sees the requirements and frozen code, without the author's self-assessment. A failed test setup can be corrected only after the lead checks the original evidence. Both records are kept. A genuine output mismatch cannot be replaced. The final evidence check is a working instruction for the lead, so a human should still inspect critical decisions.

## Limits

- Use trusted projects without secrets. A worker inherits host permissions. The restricted process covers the checks it runs. It does not sandbox the entire conversation.
- Code review accepts one to five precommitted Python checks. Each check must enter native confinement. No shell fallback is available. Windows stages a disposable read-only copy, Linux limits filesystem and syscall access, and macOS uses its existing OS policy. A successful check does not grant authority to apply a patch. Confirm the exact reviewed revision separately.
- Parallelism depends on your host and available slots. Pausing stops new assignments. Closing the chat leaves no always-on dispatcher. For dashboard controls or the previous CLI workflow, keep 2.3.3.
- For details see the [skill instructions](skills/codex-swarm/SKILL.md), [verification steps](docs/VERIFY.md) and [art credits](docs/ASSETS.md).
