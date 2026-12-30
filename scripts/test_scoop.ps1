#Requires -Version 7
param([Parameter(Mandatory)][ValidatePattern('^\d+\.\d+\.\d+$')][string]$Version)

$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or
    $env:RUNNER_OS -ne 'Windows' -or !$env:RUNNER_TEMP) {
    throw 'This test requires a disposable GitHub-hosted Windows runner.'
}

$root = Join-Path $env:RUNNER_TEMP ("jend-scoop-" + [guid]::NewGuid())
$env:SCOOP = Join-Path $root 'scoop'
$env:SCOOP_GLOBAL = Join-Path $root 'global'
$env:SCOOP_CACHE = Join-Path $root 'cache'
$env:XDG_CONFIG_HOME = Join-Path $root 'config'
$core = Join-Path $env:SCOOP 'apps\scoop\current'
$bucket = Join-Path $env:SCOOP 'buckets\darkprince558'
$shim = Join-Path $env:SCOOP 'shims\jend.exe'
$previous = '8011960397707142eacc4fcf84e23b965be017a3'
$pinned = 'fdd8f6a77e42e9650a53b0a6f033b92f263e6dc5'

function Invoke-TestGit {
    & git @args
    if ($LASTEXITCODE -ne 0) { throw "Git failed: $args" }
}

function Invoke-TestScoop {
    & pwsh -NoProfile -NonInteractive -File "$core\bin\scoop.ps1" @args
    if ($LASTEXITCODE -ne 0) { throw "Scoop failed: $args" }
}

function Assert-JendVersion([string]$Expected) {
    $output = & $shim version
    if ($LASTEXITCODE -ne 0 -or $output -notcontains "JEND v$Expected") {
        throw "Expected JEND v$Expected through Scoop shim, got $output"
    }
    Write-Host "Verified JEND v$Expected through Scoop shim."
}

# A portable checkout avoids a remote bootstrap script and policy changes.
# Set the refresh time so Scoop won't replace the pinned core or selected bucket.
New-Item -ItemType Directory -Path $core, "$root\profile\.jend" | Out-Null
$env:USERPROFILE = Join-Path $root 'profile'
$marker = Join-Path $env:USERPROFILE '.jend\keep.txt'
Set-Content -Path $marker -Value 'preserved'
Invoke-TestGit -C $core init -q
Invoke-TestGit -C $core fetch --quiet --depth 1 https://github.com/ScoopInstaller/Scoop.git $pinned
Invoke-TestGit -C $core checkout --quiet --detach $pinned
@{ last_update = (Get-Date).ToString('o'); aria2_enabled = $false } |
    ConvertTo-Json | Set-Content -Path "$env:SCOOP\config.json" -Encoding utf8NoBOM

Invoke-TestScoop bucket add darkprince558 https://github.com/darkprince558/homebrew-tap
$latest = Invoke-TestGit -C $bucket rev-parse HEAD
if ((Get-Content "$bucket\jend.json" -Raw | ConvertFrom-Json).version -ne $Version) {
    throw "Published bucket does not contain v$Version."
}

# Scoop adds its shim directory to the disposable runner's user PATH.
$userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
try {
    Invoke-TestGit -C $bucket checkout --quiet --detach $previous
    Invoke-TestScoop install darkprince558/jend
    Assert-JendVersion '2.8.1'
    Invoke-TestGit -C $bucket checkout --quiet --detach $latest
    Invoke-TestScoop update jend
    Assert-JendVersion $Version
    if ([version]$Version -ge [version]'2.11.0') {
        & python "$PSScriptRoot/test_connectivity.py" loopback $shim
        if ($LASTEXITCODE -ne 0) { throw 'Scoop shim failed to transfer a file.' }
    }
    Invoke-TestScoop uninstall jend
    foreach ($path in @($shim, "$env:SCOOP\shims\jend.shim", "$env:SCOOP\apps\jend")) {
        if (Test-Path -LiteralPath $path) { throw "Scoop left behind $path" }
    }
    if ((Get-Content $marker) -ne 'preserved') { throw 'User files changed.' }
    Write-Host 'Verified Scoop removal and retained user files.'
} finally {
    [Environment]::SetEnvironmentVariable('Path', $userPath, 'User')
}
