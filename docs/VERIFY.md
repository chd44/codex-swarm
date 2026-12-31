# Verifying 3.5.3

## Native operating system checks

Use a clean ordinary Windows account on a local NTFS volume, a Linux account on a local filesystem, or macOS. Extract the complete desktop ZIP. Keep the system name and version with each result. On Windows, run these checks in PowerShell or CMD. On Unix use python3 in place of python.

```powershell
python --version
node --version
python -IB scripts/swarm.py --check-isolation
python -IB tests/check.py --require-write
```

The test creates temporary users' directories, local fixtures and synthetic event records. It does not contact a model. The tests verify private files, process locks, rejection of links, registration failure recovery, rollback, an actual stdio viewer with simulated host input, conflicting assignments, UTF-8 JSON files, history, cross-thread rejection and a private offline HTML replay. A single successful assignment must be recorded after the race. On Windows also verify ACL inheritance, refusal of overly broad grants, junction traversal refusal and the write gate. An unavailable feature is not a successful desktop test.

In a disposable Windows or Linux account with a compatible desktop host, set SWARM_CODEX_CLI to its absolute path and try the sidebar installer. Verify the selected task after reopening and compare the rendered version with the saved one. On a host without a sidebar, confirm that a completed task can still be replayed and the client does not dispatch the job twice. If isolation is unavailable, write plans must be refused before dispatch. Otherwise verify that the portable write test exercises a fixed script, a real counterexample and a version-confirmed application. A changed source or test file must prevent application. Do not run the following macOS-specific probes on those systems.

## macOS desktop

Use the local CLI with Python 3.11+ and Node 22 in a new trusted chat. Run `python3 -IB tests/sidebar-host.py` to test the bundled app-server against two isolated sessions without sending a model turn. The test uses a disposable home directory without a previous Swarm installation. Node tests cover privacy, receipts, mode selection and replay.

In a new real chat start a plan once, call `open_hive` and compare the CLI saved view with `--run RUN --sidebar-status`. After native workers finish, collect their events with `--run RUN`. The receipt must refer to a version actually returned to the mounted panel. Verify again after review and acceptance. Do not treat an old receipt as proof that a tab is still open. No desktop UI can approve or apply changes.

## Tab close

Check initial fullscreen mode for automatic and file entrypoints. Close the tab and inspect the conversation for a duplicate dashboard or empty frame. The host may retain a tool header. Click the original link, verify the task, then close again.

## File entrypoint
Close the automatic pane and click the generated Markdown link in the same coordinator chat. Select Swarm if prompted. Verify the run identity and use --run RUN --link-status to check a fresh render at the saved version. The separate --sidebar-status receipt cannot verify this click. Repeat after completion, and try replay. A new task must never replace the old link's target. Offline tests only simulate file input.

## Sidebar startup and UTF-8 commands

Run `node --test tests/sidebar-display.test.mjs tests/viewer.test.mjs tests/panel.test.mjs` and `python -IB tests/portable-flow.py`. Check that a hidden fullscreen document can prefetch once, that stale data is refreshed on return and that no paint acknowledgement precedes two animation frames. Inline or closed panels must stay silent.

For a live test, measure the first receipt from open_hive to the first valid --sidebar-status timestamp in the same run. Record whether the coordinator chat was in the foreground. Check the version in the actual panel. Have two Windows workers register and deliver Chinese text over --command-stdin, then compare the final rendered and saved revisions. Check the host for pending approvals without changing the approval policy.

## Completed run recovery

Keep the coordinator chat open while two workers run. Check that --sidebar-status advances from the first frame to the final saved version. If the panel was recently expanded but is still drawing, the first completed --run may wait up to 11 seconds from the last state write. A matching final frame should return the .swarmboard link with no automatic HTML export. Check that --chat-status remains immediate and --replay still exports on request. The late acknowledgement test in tests/portable-flow.py uses the local sidebar protocol. A live desktop check also requires reading the actual board in the coordinator chat.

Test the original thread after a newer run. Use open_hive with the older run ID. Check that the old run receives a sidebar receipt and the current chat pointer is unchanged. On a completed run without a final receipt, --board-link must return open_replay plus native_board. Disconnect the network, reload the HTML, try member details and step through replay. A final acknowledgement from either viewer suppresses automatic export. --replay explicitly requests a copy. An unconnected host cannot load the plugin by clicking a file repeatedly.

## Additional macOS and Linux offline checks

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

These checks require a working macOS or Linux isolation backend. They cover denied operations, pinned scripts, the original and corrected probes, application of the reviewed patch, and local HTTP access. An outer sandbox may prevent the guard from starting. A blocked check is inconclusive. Do not switch to unrestricted execution.

The integration test uses synthetic agent events with actual Git copies, a restricted Python process and a temporary loopback server. It checks that anonymous state requests and attempted dashboard writes fail. The suite launches no browser and sends no model requests. A live native handoff requires Codex, a user-approved workspace and agent quota.

## Packaging from the local Git index

```sh
python3 -IB scripts/package_release.py dist --release-channel --desktop-zip
cd dist
shasum -a 256 codex-swarm-v3.5.3.tar.gz codex-swarm-v3.5.3.zip codex-swarm-v3.5.3-desktop.zip
```

Compare all three local archives with the source files. No publication is required.

Run python3 -IB tests/sidebar-host.py with the bundled Codex CLI available. It checks two upgrades and rollbacks on a single backend with no model turn. Use python3 -IB tests/sidebar-migration.py <installed-3.1.3-directory> <desktop-cli> to exercise the previous installer in a temporary home. The test only copies version files.
