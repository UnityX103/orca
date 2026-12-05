$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -cne 'true' -or $env:RUNNER_ENVIRONMENT -cne 'github-hosted' -or
    $env:GITHUB_REF -cne 'refs/heads/verify/89-windows-update' -or $env:RUNNER_ARCH -cne 'X64') {
  throw 'Run only in the dedicated GitHub-hosted job.'
}

$env:ORCA_89_EVIDENCE = (Resolve-Path evidence).Path
$env:ORCA_89_DESKTOP = Join-Path $env:LOCALAPPDATA 'Programs\orca\Orca.exe'
$env:ORCA_89_PROFILE = Join-Path $env:APPDATA 'orca'
$env:ORCA_89_PROJECT = Join-Path $env:RUNNER_TEMP 'orca-89-project'
$env:ORCA_89_PREVIOUS_UNINSTALLER = Join-Path $env:RUNNER_TEMP 'orca-89-real-uninstaller.exe'
$asset = 'orca-windows-setup.exe'
foreach ($package in @('baseline', 'candidate')) {
  $identity = Get-Content -LiteralPath "$package/identity.json" -Raw | ConvertFrom-Json -AsHashtable
  $workflow = if ($package -eq 'baseline') { 'd77ce181b91bc42d67a624bc47248aeeba308c2b' } else { '3415e700b67395e593f929a55ed291676efb1ed1' }
  $version = if ($package -eq 'baseline') { '1.4.290+build.47468141935.101' } else { '1.4.290+build.47468141935.102' }
  if ($identity.productSha -cne '33c85de5c5daca0947509ae4691ff3a5653081ef' -or
      $identity.workflowSha -cne $workflow -or $identity.version -cne $version -or
      (Get-FileHash -LiteralPath "$package/$asset").Hash.ToLowerInvariant() -cne $identity.sha256[$asset]) {
    throw "Wrong $package package identity."
  }
  Copy-Item -LiteralPath "$package/identity.json" -Destination "evidence/$package-identity.json"
}

$install = Split-Path -Parent $env:ORCA_89_DESKTOP
$guid = '2b325ec9-0ed1-575f-ad70-e08307aee879'
$uninstallKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$guid"
if ((Test-Path -LiteralPath $install) -or (Test-Path -LiteralPath $uninstallKey) -or
    (Test-Path -LiteralPath $env:ORCA_89_PROFILE)) { throw 'A clean runner is required.' }
$old = Start-Process -FilePath "baseline/$asset" -ArgumentList '/S' -Wait -PassThru
if ($old.ExitCode -ne 0) { throw "Baseline installer exited $($old.ExitCode)." }

$savedCommand = Get-ItemPropertyValue -LiteralPath $uninstallKey -Name UninstallString
$realUninstaller = Join-Path $install 'Uninstall Orca.exe'
Copy-Item -LiteralPath $realUninstaller -Destination $env:ORCA_89_PREVIOUS_UNINSTALLER
$csc = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$gate = Join-Path $env:RUNNER_TEMP 'orca-89-uninstaller-gate.exe'
& $csc /nologo /target:winexe /platform:x64 "/out:$gate" (Resolve-Path tests/tools/win-update-e2e/late-uninstaller-89.cs).Path
if ($LASTEXITCODE) { throw 'Could not build the test timing gate.' }

try {
  Set-ItemProperty -LiteralPath $uninstallKey -Name UninstallString -Value "`"$gate`" /currentuser"
  node --import tsx tests/tools/win-update-e2e/verify-sorca-next-hop-89.mjs block
  if ($LASTEXITCODE) { throw 'A real live instance was not safely handled.' }
} finally {
  if (Test-Path -LiteralPath $uninstallKey) {
    Set-ItemProperty -LiteralPath $uninstallKey -Name UninstallString -Value $savedCommand
  }
}

node --import tsx tests/tools/win-update-e2e/verify-sorca-next-hop-89.mjs restart
if ($LASTEXITCODE) { throw 'The clean retry or installer-started desktop did not pass.' }
if ((Get-ItemPropertyValue -LiteralPath "HKCU:\Software\$guid" -Name InstallLocation) -ne $install -or
    (Get-ItemPropertyValue -LiteralPath $uninstallKey -Name DisplayVersion) -cne $identity.version) {
  throw 'The new application was not registered in the old per-user directory.'
}
