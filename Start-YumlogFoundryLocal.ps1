#requires -Version 7.2
[CmdletBinding()]
param(
    [string]$Url = 'http://127.0.0.1:52495',
    [string]$Model = 'qwen3-0.6b',
    [ValidateSet('Debug', 'Release')]
    [string]$Configuration = 'Release',
    [switch]$Build,
    [switch]$NoNewWindow
)

$ErrorActionPreference = 'Stop'
$project = Join-Path $PSScriptRoot 'Yumlog.FoundryLocal.Service\Yumlog.FoundryLocal.Service.csproj'
if ($Build) {
    & dotnet build $project -c $Configuration -r win-x64 --nologo -v minimal
    if ($LASTEXITCODE -ne 0) { throw "Foundry Local service build failed with exit code $LASTEXITCODE." }
}
$exe = Join-Path $PSScriptRoot "Yumlog.FoundryLocal.Service\bin\$Configuration\net11.0\win-x64\Yumlog.FoundryLocal.Service.exe"
if (-not (Test-Path -LiteralPath $exe)) {
    throw "Foundry Local service executable not found: $exe. Run with -Build."
}

$listener = Get-NetTCPConnection -State Listen -LocalPort ([Uri]$Url).Port -ErrorAction SilentlyContinue |
    Select-Object -First 1
if ($listener) {
    $existing = Get-Process -Id $listener.OwningProcess -ErrorAction SilentlyContinue
    $health = Invoke-RestMethod -Uri "$($Url.TrimEnd('/'))/v1/models" -TimeoutSec 5 -ErrorAction SilentlyContinue
    if ($existing -and $health.data) {
        [pscustomobject]@{
            ProcessId = $existing.Id
            PrivateEndpoint = $Url
            PublicEndpoint = 'http://127.0.0.1:5118/foundry_local'
            Model = $Model
        }
        return
    }
    throw "Port $(([Uri]$Url).Port) is occupied by another process."
}

$start = @{
    FilePath = $exe
    ArgumentList = @('--url', $Url, '--model', $Model)
    WorkingDirectory = Split-Path -Parent $exe
    PassThru = $true
}
if ($NoNewWindow) { $start.NoNewWindow = $true }
else { $start.WindowStyle = 'Hidden' }
$process = Start-Process @start
$deadline = [DateTimeOffset]::UtcNow.AddMinutes(3)
$ready = $false
do {
    Start-Sleep -Milliseconds 500
    if ($process.HasExited) {
        throw "Yumlog Foundry Local exited with code $($process.ExitCode)."
    }
    try {
        $privateReady = Invoke-RestMethod -Uri "$($Url.TrimEnd('/'))/v1/models" -TimeoutSec 5
        $publicReady = Invoke-RestMethod -Uri 'http://127.0.0.1:5118/foundry_local/v1/models' -TimeoutSec 5
        if ($privateReady.data -and $publicReady.data) { $ready = $true; break }
    } catch {
        if ([DateTimeOffset]::UtcNow -ge $deadline) { throw "Foundry Local did not become ready through 5118: $($_.Exception.Message)" }
    }
} while ([DateTimeOffset]::UtcNow -lt $deadline)
if (-not $ready) { throw 'Foundry Local did not report any models through both endpoints before the deadline.' }

[pscustomobject]@{
    ProcessId = $process.Id
    PrivateEndpoint = $Url
    PublicEndpoint = 'http://127.0.0.1:5118/foundry_local'
    Model = $Model
}
