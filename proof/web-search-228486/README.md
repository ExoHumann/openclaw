# Cold web search on Windows

This comparison isolates one question in [OpenClaw #228486](https://github.com/openclaw/openclaw/pull/228486). Can the Gateway answer unrelated health requests while two first searches discover the same external provider?

Each fresh loopback Gateway allows one offline plugin with Zod 4.6.7. The plugin registers at runtime, its manifest omits the search provider ID, and no provider is pinned in configuration. A declared, selected provider can take a different path. See [the real-provider check](real-provider.md) for separate live validation.

## What we observed

The synchronous control had 372 of 1,288 cold probes take at least one second across the five runs. The unchanged package had zero of 1,180. These descriptive counts include different numbers of probes because the measured windows have different lengths. The predeclared comparison uses peaks per run.

![All cold health requests by run, transport and arm](cold-probes.svg)

[Probe timings](cold-probes.csv) cover every health request that started while the first two searches were pending, including those that finished later. Times are relative to the start of each pair. The two arms have independent clocks. [Per-run results](paired-results.json) include both the cold window and the full post-ready probe window.

Median peak HTTP latency fell from 1,963.2 to 185.1 ms. Median peak WebSocket latency fell from 1,969.4 to 190.6 ms. Both improved in all five pairs. The first two searches completed in a median of 3,312 ms on the candidate and 3,931 ms on the control. Two pairs took longer on the candidate. At five samples per arm p95 is the slowest run, which rose from 4,056 to 4,435 ms (+9.3%). That cost needs owner review.

Each run had one registration before the first searches. During the searches there was one further registration, two cold executions and one warm execution on the host. The five candidate preparation tasks overlapped 336 HTTP and 336 WS requests that started and finished at least 10 ms inside the estimated task windows.

## Repeat the comparison

Use PowerShell 7, Node **24.24.0** on PATH and a short writable path. From the directory containing this README, use a separate [OpenClaw helper checkout](https://github.com/openclaw/openclaw/tree/2dce362c929017c06959d0a25829b83fefd8330b) at `../openclaw-helper` with its dependencies installed (`pnpm install --frozen-lockfile`, pnpm 12.15.0). The checkout supplies test helpers. The Gateway runs from the installed package.

Download the [temporary Windows artifact](https://github.com/ExoHumann/openclaw/actions/runs/50570108471/artifacts/17342984580) before it expires. Extract the ZIP so the tarball, provenance and checksums are directly under `./artifact`. With GitHub CLI you can instead run `gh run download 50570108471 -R ExoHumann/openclaw -n openclaw-pr228486-e8682dc8c-windows -D ./artifact` in a fresh directory. Choose a trial path that does not exist yet. The host install runs the normal npm lifecycle scripts with your account's permissions. Use a disposable environment.

GitHub lists expiry at **2026-12-27 02:42 UTC**. A saved original still works. For a later rebuild, see the [pinned packaging workflow](https://github.com/ExoHumann/openclaw/blob/954708d3e6e5e78e379e612879c77dda165f74f4/.github/workflows/web-search-test-package.yml). A rebuild is a new measurement. Verify its provenance, tarball and runtime chunk before changing the pins in a separate copy of the runner. We used the paired workload and audit below. The package preparation and manual live instructions are portable versions of our local setup.

```powershell
$helper = (Resolve-Path ../openclaw-helper).Path
$trial = Join-Path $PWD 'trial'
$artifact = (Resolve-Path ./artifact).Path
if ((git -C $helper rev-parse HEAD) -ne '2dce362c929017c06959d0a25829b83fefd8330b') { throw 'Wrong helper revision' }
pwsh -NoProfile -File ./prepare-package.ps1 -Trial $trial -ArtifactDir $artifact
if ($LASTEXITCODE) { throw 'Preparation failed' }
pwsh -NoProfile -File ./search-paired.ps1 -Trial $trial -HelperRepo $helper
if ($LASTEXITCODE) { throw 'Comparison failed' }
```

Preparation installs the unreleased `e8682dc8` package under `p228486final` and the fixture dependency under `plugin/node_modules/zod`. The ten runs execute serially in pairs **AB, BA, AB, BA, AB**.

- **A** restores the synchronous execution lookup with one hash-checked in-memory substitution. All other code stays on the candidate revision.
- **B** runs the unchanged CI package. The audit expects one preparation worker task during search in B and zero in A, excluding startup. It checks for successful HTTP and authenticated WebSocket probes inside B’s estimated worker interval.

## Predeclared rule

Each run must return two concurrent cold receipts and one warm receipt, register once more during cold search, execute on the host and pass every independent health probe within 15 seconds. A responsiveness gain requires lower median **and** p95 of the five cold peaks for **both** transports. Evaluate cold-pair completion and warm latency separately. Any worse metric needs owner review. A 20% regression blocks acceptance even when other metrics improve.

Read `p228486final/paired/audit.json` alongside the individual run logs, probes and host-load samples. With five runs per arm, nearest-rank p95 is the maximum. Host CPU includes Gateway activity. This command recomputes the audit without starting a Gateway.

```powershell
node ./search-paired-audit.mjs "$trial/p228486final"
```

See [verification receipts](receipts.json) and [paired results](paired-results.json).
