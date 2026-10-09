param(
    [int]$Port = 4444,
    [switch]$IncludeApply,
    [switch]$SkipBuild,
    [switch]$FirstRunPass,
    [switch]$ThemeContrast
)

$repoRoot = Resolve-Path (Join-Path $PSScriptRoot '..\..')
$sessionFile = Join-Path $repoRoot 'output\desktop\tauri-driver-session.json'

try {
    if (-not $SkipBuild) {
        Write-Output "TAURI_SMOKE_BUILD start=1"
        Push-Location $repoRoot
        & npm run tauri:build
        $buildResult = $LASTEXITCODE
        Pop-Location
        if ($buildResult -ne 0) {
            exit $buildResult
        }
    }

    $webdriverParams = @{
        UseSmokeFixtures = $true
        CleanSmokeProcesses = $true
        Port = $Port
        SessionFile = $sessionFile
    }
    if ($FirstRunPass) {
        $webdriverParams.SkipPathOverrides = $true
    }

    & (Join-Path $PSScriptRoot 'run-tauri-webdriver.ps1') @webdriverParams

    if (-not $?) {
        exit 1
    }

    $env:SIMSUITE_WEBDRIVER_URL = "http://127.0.0.1:$Port"
    $env:SIMSUITE_TAURI_DRIVER_SESSION_FILE = $sessionFile

    Push-Location $repoRoot
    if ($ThemeContrast) {
        Write-Output "TAURI_SMOKE_START mode=theme-contrast url=$($env:SIMSUITE_WEBDRIVER_URL)"
        & node (Join-Path $PSScriptRoot 'theme-contrast-smoke.mjs')
    } elseif ($FirstRunPass) {
        Write-Output "TAURI_SMOKE_START mode=first-run url=$($env:SIMSUITE_WEBDRIVER_URL)"
        & node (Join-Path $PSScriptRoot 'first-run-smoke.mjs')
    } elseif ($IncludeApply) {
        $env:SIMSUITE_ALLOW_APPLY_SMOKE = '1'
        Write-Output "TAURI_SMOKE_START mode=apply url=$($env:SIMSUITE_WEBDRIVER_URL)"
        & node (Join-Path $PSScriptRoot 'desktop-smoke.mjs') --include-apply
    } else {
        Write-Output "TAURI_SMOKE_START mode=base url=$($env:SIMSUITE_WEBDRIVER_URL)"
        & node (Join-Path $PSScriptRoot 'desktop-smoke.mjs')
    }
    $smokeResult = $LASTEXITCODE
    Pop-Location

    Write-Output "TAURI_SMOKE_DONE exit=$smokeResult"

    exit $smokeResult
} finally {
    foreach ($name in @('tauri-driver', 'msedgedriver', 'simsuite', 'SimSuite')) {
        try {
            Get-Process -Name $name -ErrorAction SilentlyContinue | Stop-Process -Force
        } catch {
        }
    }
}
