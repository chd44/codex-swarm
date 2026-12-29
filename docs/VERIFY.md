# Verifying 3.1.3

Use the local CLI with Python 3.11+ and Node 22 in a new trusted chat. Run `python3 -IB tests/sidebar-host.py` to test the bundled app-server against two isolated sessions without sending a model turn. The test uses a disposable home directory without a previous Swarm installation. Node tests cover privacy, receipts, mode selection and replay.

In a new real chat start a plan once, call `open_hive` and compare the CLI saved view with `--run RUN --sidebar-status`. After native workers finish, collect their events with `--run RUN`. The receipt must refer to a version actually returned to the mounted panel. Verify again after review and acceptance. Do not treat an old receipt as proof that a tab is still open. No desktop UI can approve or apply changes.

## Tab close

Check initial fullscreen mode for automatic and file entrypoints. Close the tab and inspect the conversation for a duplicate dashboard or empty frame. The host may retain a tool header. Click the original link, verify the task, then close again.

## File entrypoint
Close the automatic pane and click the generated Markdown link in the same coordinator chat. Select Swarm if prompted. Verify the run identity and use --run RUN --link-status to check a fresh render at the saved version. The separate --sidebar-status receipt cannot verify this click. Repeat after completion, and try replay. A new task must never replace the old link's target. Offline tests only simulate file input.

## Offline checks

```sh
node --test --test-concurrency=2 tests/*.test.mjs
python3 -IB tests/console/cli.test.py
python3 -IB tests/console/failures.py
```

These exercises check the engine, installation, rendering logic, read-only access to old records, interrupted processes and recovery. The failure exercise terminates only its own temporary test processes.

## System restrictions and integration

```sh
python3 -IB tests/console/permissions.py
CASE_OS_TEST=1 SWARM_GUARD_PYTHON="$(command -v python3)" node --test --test-name-pattern='real (policy|correction) [|]' tests/entry.test.mjs
python3 -IB tests/console/pipeline.py
```

These checks require the macOS process sandbox. They cover denied operations, pinned scripts, the original and corrected probes, application of the reviewed patch, and local HTTP access. An outer sandbox may prevent the guard from starting. A blocked check is inconclusive. Do not switch to unrestricted execution.

The integration test uses synthetic agent events with actual Git copies, a restricted Python process and a temporary loopback server. It checks that anonymous state requests and attempted dashboard writes fail. The suite launches no browser and sends no model requests. A live native handoff requires Codex, a user-approved workspace and agent quota.

## Packaging from the tagged Git checkout

```sh
python3 -IB scripts/package_release.py dist --release-channel --desktop-zip
cd dist
shasum -a 256 codex-swarm-v3.1.3.tar.gz codex-swarm-v3.1.3.zip codex-swarm-v3.1.3-macos.zip
```

Compare against the published [checksums](https://github.com/chd44/codex-swarm/releases/download/v3.1.3/SHA256SUMS.txt). All three distributions should contain identical skill files. Compression may vary with the local toolchain.
