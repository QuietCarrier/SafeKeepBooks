# Import the same Linux rootfs into WSL2 and run the appliance.
# Requires Windows 10/11 with the WSL2 feature. The installer turns that feature
# on (one administrator prompt, and a reboot the first time). Docker Desktop is
# not used. Business data stays on the distro's ext4 volume, not on DrvFs.
param(
    [Parameter(Mandatory = $true, Position = 0)]
    [ValidateSet("daemon", "exec", "stop")]
    [string]$Command,
    [string]$RootfsTar = "",
    [string]$Edition = "",
    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$Rest
)

$ErrorActionPreference = "Stop"
$Distro = "SafeKeepBooks"
$InstallDir = Join-Path $env:LOCALAPPDATA "SafeKeepBooks"
$VhdxDir = Join-Path $InstallDir "wsl"
$ExportDir = Join-Path $InstallDir "backups"

function Require-Wsl {
    $wsl = Get-Command wsl.exe -ErrorAction SilentlyContinue
    if (-not $wsl) {
        throw "WSL is not installed. Re-run the SafeKeepBooks installer, approve the administrator prompt, and reboot if Windows asks."
    }
}

function Ensure-Distro([string]$Tar) {
    Require-Wsl
    $names = @(wsl.exe -l -q | ForEach-Object { $_.Trim() } | Where-Object { $_ })
    if ($names -contains $Distro) {
        return
    }
    if (-not $Tar -or -not (Test-Path $Tar)) {
        throw "Cannot find the runtime archive. Expected a rootfs .tar next to the app."
    }
    New-Item -ItemType Directory -Force -Path $VhdxDir | Out-Null
    wsl.exe --import $Distro $VhdxDir $Tar --version 2
}

function Invoke-Inside([string[]]$Arguments) {
    & wsl.exe -d $Distro -u frappe -- /usr/bin/tini -- /opt/logicethos/entrypoint.sh @Arguments
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

if (-not $RootfsTar) {
    $beside = Join-Path $PSScriptRoot "logicethos-runtime.tar"
    if (Test-Path $beside) { $RootfsTar = $beside }
}

switch ($Command) {
    "daemon" {
        Ensure-Distro $RootfsTar
        New-Item -ItemType Directory -Force -Path $ExportDir | Out-Null
        Invoke-Inside @("daemon")
    }
    "exec" {
        Ensure-Distro $RootfsTar
        Invoke-Inside $Rest
    }
    "stop" {
        Require-Wsl
        & wsl.exe -d $Distro -u frappe -- /bin/bash -lc "touch /data/shutdown.requested"
    }
}
