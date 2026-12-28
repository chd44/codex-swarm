# Verifying 3.0 RC2

The public source includes the tests and synthetic fixtures. The downloadable ZIP contains just the skill. Use a clean directory on macOS, Git, Node.js 22 and Python 3.10+.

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
python3 -IB scripts/package_release.py dist --release-channel
cd dist
shasum -a 256 codex-swarm-v3.0.0-rc.2.tar.gz codex-swarm-v3.0.0-rc.2.zip
```

Compare against the published [checksums](https://github.com/chd44/codex-swarm/releases/download/v3.0.0-rc.2/SHA256SUMS.txt). The two distributions should contain identical skill files. Compression may vary with the local toolchain.

## Interpreting the measurements

The earlier comparison used isolated Git copies of three real modules with synthetic inputs, one development and review round per project, and the same model at high reasoning effort. Time included scheduling and polling. The two arms overlapped. Credits used reference rates of 50, 2.5 and 250 per million uncached input, cached input and output tokens respectively, with reasoning counted once in output. Totals are estimates for workers only.

The subsequent lead review exercise used the RC's runtime scripts before release packaging. It revisited known failure modes with fresh patches. The lead's judgment is part of the skill instructions. The engine alone cannot decide whether the reviewer tested enough. Private project copies and transcripts are excluded from this distribution.
