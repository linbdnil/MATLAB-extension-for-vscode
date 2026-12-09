[CmdletBinding()]
param(
    [string]$MatlabExe,
    [string]$Name,
    [string]$RegistryRoot,
    [ValidateSet('register', 'official')]
    [string]$Initializer,
    [switch]$Headless,
    [Guid]$SessionId
)

$pointer = Join-Path $PSScriptRoot 'current.json'
try {
    $current = Get-Content -LiteralPath $pointer -Raw -Encoding UTF8 -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
    if ($current.schemaVersion -ne 1 -or $current.directory -cnotmatch '^r[1-9][0-9]*-[a-f0-9]{64}(-[a-f0-9]{32})?$') {
        throw 'Invalid Launcher deployment pointer.'
    }
    $launcher = Join-Path $PSScriptRoot "versions\$($current.directory)\scripts\LaunchMATLAB.ps1"
    if (-not (Test-Path -LiteralPath $launcher -PathType Leaf -ErrorAction Stop)) {
        throw 'The deployed MATLAB Launcher is missing.'
    }
} catch {
    throw 'The MATLAB Session Launcher installation is incomplete. Run MATLAB: Install Session Launcher in the editor to repair it.'
}

& $launcher @PSBoundParameters
