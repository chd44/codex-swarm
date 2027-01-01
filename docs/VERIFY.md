# Verifying 3.5.9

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

## Windows output and permissions in 3.5.9

Run `python -IB scripts/swarm.py --check-isolation` in a fresh standard account. Require `available=true`. The eight-second script clock starts at the trusted worker's first readiness signal. Pinned checks and cases stay within the combined 32-second budget. Only the built-in empty probe has a 90-second overall budget for cold startup. The 8-second execution and CPU limits still apply. A failed probe must block writing. Neither probes nor scripts are retried automatically.

Run `python -IB tests/console/permissions.py` and `python -IB tests/windows-guard.py`. The first uses the Windows JSON receipt and tests a local NTFS junction without requiring symlink privileges. The second requires clean output at 20,001 and 65,536 bytes on each stream, refusal at 65,537 bytes, and preservation of warnings deliberately printed by a script. Test both Python 3.11 and 3.14.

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
shasum -a 256 codex-swarm-v3.5.9.tar.gz codex-swarm-v3.5.9.zip codex-swarm-v3.5.9-desktop.zip
```

Compare all three local archives with the source files. No publication is required.

Run python3 -IB tests/sidebar-host.py with the bundled Codex CLI available. It checks two upgrades and rollbacks on a single backend with no model turn. Use python3 -IB tests/sidebar-migration.py <installed-3.1.3-directory> <desktop-cli> to exercise the previous installer in a temporary home. The test only copies version files.

## Completed upgrades and case evidence

With a local desktop CLI, pass an original, checksum-pinned 3.5.3, 3.5.4, 3.5.5, 3.5.6, 3.5.7 or 3.5.8 desktop ZIP to `python3 -IB tests/upgrade-completed.py path/to/previous-desktop.zip`. The test creates an isolated home, finishes a task with the older installation, upgrades to this package, checks the original and current routers, checks offline replay and status, and rolls back. Supply both 3.5.3 archives as separate arguments to test both identities. It never edits a saved runtime to simulate an upgrade.

Cases support data expressions, assignments, loops, comprehensions, typed exception handlers, public project functions and selected standard library operations such as json.dumps and math.sqrt. Reflection, exception bindings, unrestricted imports and dynamic code are unavailable. Use pinned checks for full Python scripts. Run cases only on trusted projects. An independent receiver collects execution events and requires a normal completion marker as well as exit code zero. The tests cover unavailable capabilities, project exceptions, shutdown-time exit overrides, empty replacements, large call lists and the original confirmation flow.

### 3.5.8 case language

Use `operator.itemgetter(1)` for one key or `sorted(rows, key=operator.itemgetter("group", "id"))` for several. Read a regular snapshot file by relative path with `open` in `r`, `rt` or `rb` mode. Iteration shares the cursor with `read`, `readline` and `readlines`. Call `close()` when done. The native handle, file descriptor and buffer stay private. A project subclass or its instance can read a public data constant defined by a project base class. Each read returns an independent copy.

An assertion evaluates its optional message only on failure. Use an explicit exception such as `raise ValueError("invalid quantity")`. The syntax check rejects bare `raise`, bare `except:` and starred assignment targets even in unreachable branches. Positional argument expansion in calls remains supported.

A generator creates its first iterator immediately. Filters, inner iterables and output expressions read current bindings during iteration. Augmented assignments to local names preserve aliases for lists, dictionaries, sets, Counter, defaultdict and deque. Use an explicit assignment for indexed writes.

The reviewer supplies syntax. The interpreter evaluates data, slicing, assignments, unpacking, indexed container writes, conditions, for/else, break, continue, comprehensions, generator expressions, assertions, raise, typed exception tuples, positional unpacking and named arguments. It supports public project fields, properties, inherited methods, static and class methods, named tuples, SimpleNamespace, Enum members, cached functions and classes re-exported inside the snapshot. Container constants are detached copies. No private attributes, frame inspection, exception binding, format methods or dynamic execution. Only plain scalar interpolation is available. The vars helper returns a copy of approved exports.

The case interpreter and trusted project code share an OS-confined process. The receiver is separate. A trusted project is required. Use pinned checks for full scripts. Check the exact method lists in [VALUE_API and CLASS_API](../skills/codex-swarm/scripts/case_worker.py). SSL and SQLite expose metadata only. Library availability depends on the interpreter build.

| Module | Allowed exports |
|---|---|
| `json` | `dumps loads` |
| `hashlib` | `sha224 sha256 sha384 sha512 sha3_256 sha3_512 blake2b blake2s` |
| `urllib.parse` | `quote unquote quote_plus unquote_plus urlencode parse_qs parse_qsl urlparse urlsplit urljoin urlunparse urlunsplit` |
| `dataclasses` | `asdict` |
| `sqlite3` | `sqlite_version sqlite_version_info` |
| `ssl` | `OPENSSL_VERSION OPENSSL_VERSION_INFO OPENSSL_VERSION_NUMBER HAS_TLSv1_3` |
| `math` | 公开成员 / Public members |
| `cmath` | 公开成员 / Public members |
| `statistics` | `mean median mode fmean multimode stdev variance quantiles` |
| `itertools` | `accumulate chain combinations permutations product repeat islice pairwise` |
| `collections` | `Counter defaultdict deque` |
| `decimal` | `Decimal` |
| `fractions` | `Fraction` |
| `datetime` | `date datetime time timedelta timezone` |
| `re` | `match fullmatch search findall split sub escape compile IGNORECASE MULTILINE` |
| `string` | `ascii_letters ascii_lowercase ascii_uppercase digits punctuation whitespace` |
| `functools` | `reduce` |
| `operator` | `add sub mul truediv itemgetter` |
