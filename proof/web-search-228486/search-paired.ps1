param([Parameter(Mandatory)][string]$Trial, [string]$HelperRepo = "$PSScriptRoot\..\..\repository")
$ErrorActionPreference = 'Stop'
$package = if ((Split-Path -Leaf $Trial) -eq 'p228486final') { $Trial } else { Join-Path $Trial 'p228486final' }
$package = (Resolve-Path -LiteralPath $package).Path
$repo = (Resolve-Path -LiteralPath $HelperRepo).Path
$audit = Join-Path $PSScriptRoot 'search-paired-audit.mjs'
$runtime = Get-Command -All node.exe | Where-Object { (Get-Item $_.Source).VersionInfo.ProductVersion -eq '24.24.0' } | Select-Object -First 1
if (!$runtime) { throw 'Expected Node 24.24.0' }
$node = $runtime.Source
$paired = Join-Path $package 'paired'
if (Test-Path -LiteralPath $paired) { throw "Preserving existing evidence at $paired" }
$info = Get-Content -Raw -LiteralPath "$package\host\node_modules\openclaw\dist\build-info.json" | ConvertFrom-Json
$proof = Get-Content -Raw -LiteralPath "$package\receipt.json" | ConvertFrom-Json
if (!$proof.installed -or $proof.commit -ne 'e8682dc8c25861692fb5869e2ac2334e0f0f3069' -or $info.commit -ne $proof.commit) { throw 'Unexpected installation' }
$tarball = Join-Path $package 'artifact\openclaw-pr228486-e8682dc8c.tgz'
if ($proof.sha256 -ne 'a93382c022c0bcbfeee925f36b961d558313a7508ea97b23e3fe1b36e213cf1f' -or (Get-FileHash -LiteralPath $tarball).Hash -ne $proof.sha256) { throw 'Unexpected package hash' }
$null = New-Item -ItemType Directory -Path $paired
# Use the existing isolated Gateway helper. Run one fresh process per arm, never concurrently.
Push-Location $repo
try {
  foreach ($id in '01-a','01-b','02-b','02-a','03-a','03-b','04-b','04-a','05-a','05-b') {
    Write-Host "Starting $id at $([DateTime]::UtcNow.ToString('o'))"
    & $node $audit $package --measure $id *> "$paired\$id.log"
    $code = $LASTEXITCODE
    Get-Content -LiteralPath "$paired\$id.log" -Tail 2
    if ($code -ne 0) { throw "Measurement $id failed ($code), see $paired\$id.log" }
  }
  & $node $audit $package > "$paired\audit.json"
  if ($LASTEXITCODE -ne 0) { throw "Paired evidence audit failed at $paired" }
  $result = Get-Content -LiteralPath "$paired\audit.json" -Raw | ConvertFrom-Json
  $result.pairs | Format-Table
  $result.comparison | Format-Table
  foreach ($warning in $result.warnings) { Write-Warning $warning }
  Write-Host "Complete paired evidence at $paired\audit.json"
} finally { Pop-Location }
