$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -cne 'true' -or $env:RUNNER_ENVIRONMENT -cne 'github-hosted' -or
    $env:GITHUB_REF -cne 'refs/heads/verify/89-windows-update' -or $env:RUNNER_ARCH -cne 'X64') {
  throw 'This test installs both packages into the current Windows user. Run only in the dedicated GitHub-hosted job.'
}

function Get-Sha256($File) {
  (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash.ToLowerInvariant()
}

$asset = 'orca-windows-setup.exe'
$baseline = Join-Path baseline $asset
$candidate = Join-Path candidate $asset
$identity = Get-Content -LiteralPath candidate/identity.json -Raw | ConvertFrom-Json -AsHashtable
if ($identity.workflowSha -cne 'd77ce181b91bc42d67a624bc47248aeeba308c2b' -or
    $identity.productSha -cne '33c85de5c5daca0947509ae4691ff3a5653081ef' -or
    $identity.version -cne '1.4.290+build.47468141935.101') { throw 'Wrong candidate identity.' }
if ((Get-Sha256 $baseline) -cne $env:BASELINE_SHA256 -or
    (Get-Sha256 $candidate) -cne $identity.sha256[$asset]) { throw 'Installer digest mismatch.' }
Write-Output "Baseline $env:BASELINE_VERSION SHA-256 $env:BASELINE_SHA256"
Write-Output "Candidate $($identity.version) SHA-256 $($identity.sha256[$asset]) from $($identity.productSha)"
Copy-Item -LiteralPath candidate/identity.json -Destination evidence/identity.json

$directory = Join-Path $env:LOCALAPPDATA 'Programs\orca'
$desktop = Join-Path $directory 'Orca.exe'
$cli = Join-Path $directory 'resources\bin\orca.exe'
$profile = Join-Path $env:APPDATA 'orca'
$legacyProfile = Join-Path $env:APPDATA 'SOrca'
$guid = '2b325ec9-0ed1-575f-ad70-e08307aee879'
$installKey = "HKCU:\Software\$guid"
$uninstallKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$guid"
if ((Test-Path -LiteralPath $directory) -or (Test-Path -LiteralPath $installKey) -or
    (Test-Path -LiteralPath $profile) -or (Test-Path -LiteralPath $legacyProfile)) {
  throw 'A clean runner is required.'
}

function Assert-Installed($Version) {
  $actual = & $cli --version
  if ($LASTEXITCODE -ne 0 -or $actual -cne $Version) { throw "CLI version $actual differs from $Version." }
  $registryPath = Get-ItemPropertyValue -LiteralPath $installKey -Name InstallLocation
  $displayVersion = Get-ItemPropertyValue -LiteralPath $uninstallKey -Name DisplayVersion
  $uninstallCommand = Get-ItemPropertyValue -LiteralPath $uninstallKey -Name UninstallString
  if ($registryPath -ne $directory -or $displayVersion -cne $Version -or
      !$uninstallCommand.StartsWith('"' + (Join-Path $directory 'Uninstall Orca.exe') + '"', [StringComparison]::OrdinalIgnoreCase)) {
    throw "Unexpected HKCU registration: $registryPath, $displayVersion, $uninstallCommand"
  }
  $exeVersion = (Get-Item -LiteralPath $desktop).VersionInfo.ProductVersion
  Write-Output "CLI=$actual EXE ProductVersion=$exeVersion HKCU=$registryPath DisplayVersion=$displayVersion UninstallString=$uninstallCommand"
}

$old = Start-Process -FilePath $baseline -ArgumentList '/S' -Wait -PassThru
if ($old.ExitCode -ne 0) { throw "Baseline installer exited $($old.ExitCode)." }
Assert-Installed $env:BASELINE_VERSION
$hashBefore = Get-Sha256 $desktop

$env:ORCA_89_PROFILE = $profile
$env:ORCA_89_PROJECT = Join-Path $env:RUNNER_TEMP 'orca-89-project'
$env:ORCA_89_DESKTOP = $desktop
$seed = "
import { buildFreshProfile, createSeededRepo, seedFreshProfile } from './tests/tools/win-update-e2e/onboarding-profile.mjs'
const repo = createSeededRepo(process.env.ORCA_89_PROJECT)
const profile = buildFreshProfile({ repo })
profile.settings.telemetry.optedIn = false
profile.settings.automaticUpdateMode = 'notify'
profile.settings.automaticUpdates = false
seedFreshProfile(process.env.ORCA_89_PROFILE, profile)
"
$seed | node --input-type=module
if ($LASTEXITCODE) { throw 'Could not seed the test project and configuration.' }
New-Item -ItemType Directory -Path $legacyProfile | Out-Null
$legacyMarker = Join-Path $legacyProfile '89-upgrade-marker.txt'
Set-Content -LiteralPath $legacyMarker -Value 'existing legacy profile'
$files = @((Join-Path $profile 'orca-data.json'), (Join-Path $env:ORCA_89_PROJECT 'README.md'), $legacyMarker)
$before = $files | ForEach-Object { Get-Sha256 $_ }

if ($env:ORCA_89_IN_APP -ceq 'true') {
  node --import tsx tests/tools/win-update-e2e/verify-sorca-installed-updater-89.mjs
  if ($LASTEXITCODE) { throw 'The installed desktop updater or its auto-restart failed.' }
} else {
  node --import tsx config/scripts/desktop-distribution/runtime-verification/smoke-sorca-windows-upgrade.mjs `
    $candidate $desktop $env:BASELINE_VERSION $identity.version
  if ($LASTEXITCODE) { throw 'Deferred installer did not return and consume an installed receipt.' }
  Write-Output 'Installer exit 0 and installed receipt verified and consumed.'
}
Assert-Installed $identity.version
if ((Get-Sha256 $desktop) -ceq $hashBefore) { throw 'Desktop EXE was not replaced.' }
foreach ($file in @('Orca.exe', 'resources/app.asar', 'resources/bin/orca.exe')) {
  $digest = Get-Sha256 (Join-Path $directory $file)
  if ($digest -cne $identity.sha256["win-unpacked/$file"]) { throw "Installed $file differs from candidate payload." }
  Write-Output "Installed $file SHA-256 $digest"
}
for ($i = 0; $i -lt $files.Count; $i++) {
  if ($i -eq 0 -and $env:ORCA_89_IN_APP -ceq 'true') { continue }
  if ((Get-Sha256 $files[$i]) -cne $before[$i]) { throw "Upgrade changed $($files[$i])." }
}
Write-Output 'The project fixture and legacy-profile marker remained byte-for-byte intact.'
