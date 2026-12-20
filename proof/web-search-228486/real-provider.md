# Installed Parallel Free check

We tested the [Windows fork artifact](https://github.com/ExoHumann/openclaw/actions/runs/50570108471) for PR #228486 on Node 24.24.0. The package reports 2026.12.15. This is an unreleased build. Verify the tarball before installing in a fresh test prefix and check the installed `dist/build-info.json`.

- `openclaw-pr228486-e8682dc8c.tgz` SHA-256 `a93382c022c0bcbfeee925f36b961d558313a7508ea97b23e3fe1b36e213cf1f`
- Source `e8682dc8c25861692fb5869e2ac2334e0f0f3069`

## Repeat the live check

Use the installed CLI entrypoint from the prepared trial. Save the **whole** block as `live.ps1` and run it in a disposable Windows session with `pwsh -NoProfile -File ./live.ps1 -Trial $trial`. It creates a separate home and uses interactive plugin confirmation. Our automated run used the OpenClaw test helper with equivalent isolation. We confirmed the non-ClawHub source and declared capabilities only for this reviewed plugin after checking its npm integrity and installed files. The live calls send the three public queries below to Parallel Free.

```powershell
param([Parameter(Mandatory)][string]$Trial)
$ErrorActionPreference = 'Stop'
$runtime = Get-Command -All node.exe | Where-Object { (Get-Item $_.Source).VersionInfo.ProductVersion -eq '24.24.0' } | Select-Object -First 1
if (!$runtime) { throw 'Put Node 24.24.0 on PATH' }
$env:PATH = (Split-Path -Parent $runtime.Source) + ';' + $env:PATH
if ((node --version) -ne 'v24.24.0') { throw 'Wrong Node runtime' }
$entry = (Resolve-Path -LiteralPath (Join-Path $Trial 'p228486final/host/node_modules/openclaw/openclaw.mjs')).Path
$build = Get-Content -Raw -LiteralPath (Join-Path (Split-Path -Parent $entry) 'dist/build-info.json') | ConvertFrom-Json
if ($build.commit -ne 'e8682dc8c25861692fb5869e2ac2334e0f0f3069') { throw 'Wrong build' }
$root = (New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ('oc-search-' + [guid]::NewGuid().ToString('N')))).FullName
Set-Location -LiteralPath $root
foreach ($key in @(Get-ChildItem Env: | Select-Object -ExpandProperty Name)) {
  if ($key -notmatch '^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|LANG|LC_ALL|TZ|OS|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|PROGRAMFILES(?:\(X86\))?|PROGRAMW6432|SYSTEMDRIVE|PUBLIC|PROGRAMDATA|COMPUTERNAME|USERNAME|USERDOMAIN|PSMODULEPATH)$') {
    [Environment]::SetEnvironmentVariable($key,$null,'Process')
  }
}
$env:OPENCLAW_HOME = $env:HOME = $env:USERPROFILE = $root
$env:OPENCLAW_STATE_DIR = Join-Path $root '.openclaw'
$env:OPENCLAW_CONFIG_PATH = Join-Path $env:OPENCLAW_STATE_DIR 'openclaw.json'
$env:APPDATA = Join-Path $root 'roaming'
$env:LOCALAPPDATA = Join-Path $root 'local'
$env:NO_PROXY = 'localhost,127.0.0.1'
$workspace = Join-Path $root 'workspace'
$prefix = Join-Path $root 'plugin'
$null = New-Item -ItemType Directory -Path $workspace,$prefix,$env:APPDATA,$env:LOCALAPPDATA,$env:OPENCLAW_STATE_DIR
$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0)
$listener.Start()
try { $port = $listener.LocalEndpoint.Port } finally { $listener.Stop() }
$token = [guid]::NewGuid().ToString('N')
@{
  agents = @{defaults = @{workspace = $workspace}}
  plugins = @{enabled = $true}
  tools = @{web = @{search = @{enabled = $true; cacheTtlMinutes = 0}}}
  gateway = @{mode = 'local'; port = $port; auth = @{mode = 'token'; token = $token}; controlUi = @{enabled = $false}}
} | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $env:OPENCLAW_CONFIG_PATH
Write-Host "Temporary config at $env:OPENCLAW_CONFIG_PATH, loopback port $port"
npm.cmd install --prefix $prefix --ignore-scripts --legacy-peer-deps --no-audit --no-fund '@openclaw/parallel-plugin@2026.12.15'
if ($LASTEXITCODE) { throw 'Plugin install failed' }
$plugin = Join-Path $prefix 'node_modules/@openclaw/parallel-plugin'
node $entry config validate --json
if ($LASTEXITCODE) { throw 'Initial validation failed' }
node $entry plugins install --link $plugin
if ($LASTEXITCODE) { throw 'Plugin link failed' }
node $entry config set tools.web.search.provider parallel-free
if ($LASTEXITCODE) { throw 'Selection failed' }
node $entry config validate --json
if ($LASTEXITCODE) { throw 'Final validation failed' }
node $entry gateway --bind loopback --port $port
```

Use the token from the temporary config only for these loopback clients. Keep the token and the file private. After testing, stop the test process and remove the disposable home.

Both validations must return `valid: true`. After readiness, start the independent [probe](./recovery-availability-probe.ts) with HTTP `GET /healthz` and authenticated WebSocket `health {}` every 25 ms, with 15 s deadlines. Send two authenticated `POST /tools/invoke` requests in order. Then use an authenticated operator session with admin scope for the settings RPCs.

```jsonl
{"tool":"web_search","args":{"query":"OpenClaw","count":1},"sessionKey":"main"}
{"tool":"web_search","args":{"query":"Node.js documentation","count":1},"sessionKey":"main"}
```

```jsonl
{"type":"req","id":"s","method":"webSearch.status","params":{"agentId":"main","modelProvider":"openai","modelId":"gpt-4o"}}
{"type":"req","id":"t","method":"webSearch.test","params":{"agentId":"main","modelProvider":"openai","modelId":"gpt-4o","providerId":"parallel-free","query":"TypeScript handbook"}}
```

## Observed results

Gateway ready in 16.08 s. Both tool calls returned HTTP 200, the requested query and provider, and an uncached result with a URL, title and snippet. Live rankings and latencies vary.

| Operation | Time | Observed |
| --- | ---: | --- |
| First search | 1,565 ms | docs.openclaw.ai |
| Second search | 1,263 ms | nodejs.org |
| Status | 192.5 ms | 17 providers, one installed, configured and available Parallel Free entry, pinned for testing |
| Explicit provider test | 1,171 ms | Five uncached results from www.typescriptlang.org |

Across the probe window, HTTP passed 208/208 (p95 10.8 ms, max 198.8 ms) and WS passed 208/208 (p95 8.3 ms, max 202.4 ms). Zero deadline misses. We closed the sockets, joined shutdown and verified the temporary home was removed.

## Model route control

The live status reported `route.kind=unavailable`. In a second fresh home, repeat setup with the following config fragment and run only `webSearch.status` with read scope. No model server or provider key is needed.

```json
{
  "agents": {"defaults": {"model": {"primary": "local-route-check/local-test-model"}}},
  "models": {"mode": "replace", "providers": {"local-route-check": {
    "baseUrl": "http://127.0.0.1:1/v1", "api": "openai-completions",
    "models": [{"id":"local-test-model","name":"Local route check","reasoning":false,"input":["text"],"contextWindow":32768,"maxTokens":2048}]
  }}}
}
```

We varied `modelProvider` and `modelId` on the same Gateway. Both `openai/gpt-4o` and `local-route-check/undeclared-model` reported a missing prepared catalog entry and an unavailable route. `local-route-check/local-test-model` returned runtime `openclaw`, route `managed`, provider `parallel-free` and `testable=true`. Parallel Free remained available and pinned in all three responses. This verifies route selection. We did not run a model turn or measure a live-provider speedup.
