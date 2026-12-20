# Run in a child PowerShell 7 process on Windows. The trial directory must not exist.
[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$Trial,
  [Parameter(Mandatory)][string]$ArtifactDir
)
$ErrorActionPreference = 'Stop'
$revision = 'e8682dc8c25861692fb5869e2ac2334e0f0f3069'
$expected = 'a93382c022c0bcbfeee925f36b961d558313a7508ea97b23e3fe1b36e213cf1f'
$name = 'openclaw-pr228486-e8682dc8c.tgz'
$src = Join-Path $ArtifactDir $name
if ((Get-FileHash -LiteralPath $src -Algorithm SHA256).Hash -ne $expected) {
  throw 'The downloaded tarball does not match the reviewed Windows build.'
}
$prov = Get-Content -Raw -LiteralPath (Join-Path $ArtifactDir 'provenance.json') | ConvertFrom-Json
if ($prov.sourceCommit -ne $revision -or $prov.sha256 -ne $expected -or $prov.runId -ne '50570108471') {
  throw 'Unexpected source or package workflow'
}
if (Test-Path -LiteralPath $Trial) { throw 'Choose a new trial directory' }
$runtime = Get-Command -All node.exe | Where-Object { (Get-Item $_.Source).VersionInfo.ProductVersion -eq '24.24.0' } | Select-Object -First 1
if (!$runtime) { throw 'Put Node 24.24.0 on PATH' }
$npmShim = (Get-Command npm.cmd -CommandType Application | Select-Object -First 1).Source
$npmCli = @($runtime.Source,$npmShim) | ForEach-Object {
  Join-Path (Split-Path -Parent $_) 'node_modules/npm/bin/npm-cli.js'
} | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
if (!$npmCli) { throw 'Expected npm-cli.js beside Node or npm.cmd' }
$base = (New-Item -ItemType Directory -Path $Trial).FullName
$pkg = Join-Path $base 'p228486final'
$prefix = Join-Path $pkg 'host'
$archive = Join-Path $pkg 'artifact'
$driver = Join-Path $base 'plugin'
$state = Join-Path $pkg 'install-home'
foreach ($dir in @($archive,$prefix,$driver,$state,"$state\local","$state\roaming","$state\temp","$state\state")) {
  $null = New-Item -ItemType Directory -Path $dir
}
Copy-Item -LiteralPath $src -Destination $archive
foreach ($key in @(Get-ChildItem Env: | Select-Object -ExpandProperty Name)) {
  if ($key -notmatch '^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|LANG|LC_ALL|TZ|OS|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|PROGRAMFILES(?:\(X86\))?|PROGRAMW6432|SYSTEMDRIVE|PUBLIC|PROGRAMDATA|COMPUTERNAME|USERNAME|USERDOMAIN|PSMODULEPATH)$') {
    [Environment]::SetEnvironmentVariable($key,$null,'Process')
  }
}
$env:PATH = (Split-Path -Parent $runtime.Source) + ';' + $env:PATH
$env:HOME = $state
$env:USERPROFILE = $state
$env:APPDATA = "$state\roaming"
$env:LOCALAPPDATA = "$state\local"
$env:TEMP = "$state\temp"
$env:TMP = $env:TEMP
$env:OPENCLAW_HOME = $state
$env:OPENCLAW_STATE_DIR = "$state\state"
$env:OPENCLAW_CONFIG_PATH = "$state\state\openclaw.json"
$env:npm_config_userconfig = "$state\empty.npmrc"
$env:npm_config_cache = "$state\cache"
Push-Location $base
try {
  $tgz = Join-Path $archive $name
  if ((Get-FileHash -LiteralPath $tgz -Algorithm SHA256).Hash -ne $expected) { throw 'Trial tarball mismatch' }
  & $runtime.Source $npmCli install --prefix $prefix --no-audit --no-fund $tgz
  if ($LASTEXITCODE) { throw 'Package installation failed' }
  & $runtime.Source $npmCli install --prefix $driver --ignore-scripts --no-audit --no-fund zod@4.6.7
  if ($LASTEXITCODE) { throw 'Dependency installation failed' }
  $build = Get-Content -Raw -LiteralPath "$prefix\node_modules\openclaw\dist\build-info.json" | ConvertFrom-Json
  if ($build.commit -ne $revision) { throw 'Installed revision mismatch' }
  & $runtime.Source "$prefix\node_modules\openclaw\openclaw.mjs" --version
  if ($LASTEXITCODE) { throw 'Installed CLI failed' }
  @{installed=$true;commit=$revision;sha256=$expected} | ConvertTo-Json | Set-Content -LiteralPath "$pkg\receipt.json"
} finally { Pop-Location }
