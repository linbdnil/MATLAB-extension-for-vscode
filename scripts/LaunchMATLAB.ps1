[CmdletBinding()]
param(
    [string]$MatlabExe,
    [string]$Name,
    [string]$RegistryRoot = (Join-Path $env:LOCALAPPDATA 'MATLABSessionManager'),
    [ValidateSet('register', 'official')]
    [string]$Initializer = 'register',
    [switch]$Headless,
    [Guid]$SessionId = [Guid]::NewGuid()
)

$ErrorActionPreference = 'Stop'

function New-PrivateSessionDirectory([string]$Path) {
    $directory = New-Item -ItemType Directory -Path $Path
    $user = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $acl = [Security.AccessControl.DirectorySecurity]::new()
    $acl.SetOwner($user)
    $acl.SetAccessRuleProtection($true, $false)
    $inheritance = [Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
    $rule = [Security.AccessControl.FileSystemAccessRule]::new(
        $user, 'FullControl', $inheritance, 'None', 'Allow'
    )
    $acl.AddAccessRule($rule)
    Set-Acl -LiteralPath $directory.FullName -AclObject $acl
    return $directory.FullName
}

if (-not $MatlabExe) {
    $MatlabExe = (Get-Command matlab.exe -CommandType Application | Select-Object -First 1).Source
}
$MatlabExe = (Get-Item -LiteralPath $MatlabExe).FullName
$matlabLanguageServer = (Resolve-Path -LiteralPath (
    Join-Path $PSScriptRoot '..\server\matlab'
)).ProviderPath

$sessions = [IO.Directory]::CreateDirectory((Join-Path $RegistryRoot 'sessions'))
$sessionId = $SessionId.ToString()
$sessionDirectory = New-PrivateSessionDirectory ([IO.Path]::Combine($sessions.FullName, "session-$sessionId"))
$apiKeyPath = Join-Path $sessionDirectory 'apikey'

$random = [Security.Cryptography.RandomNumberGenerator]::Create()
try {
    $bytes = [byte[]]::new(32)
    $random.GetBytes($bytes)
    $apiKey = [BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()
} finally {
    $random.Dispose()
}

$startInfo = [Diagnostics.ProcessStartInfo]::new()
$startInfo.FileName = $MatlabExe
$startInfo.Arguments = '-r "addpath(getenv(''MATLAB_SESSION_LAUNCHER_DIR'')); RegisterMATLABSession"'
if ($Headless) {
    $startInfo.Arguments = '-nodesktop -noDisplayDesktop ' + $startInfo.Arguments
    $startInfo.CreateNoWindow = $true
}
$startInfo.UseShellExecute = $false
$startInfo.EnvironmentVariables['MATLAB_SESSION_DESKTOP'] = if ($Headless) { '0' } else { '1' }
$startInfo.EnvironmentVariables['MWAPIKEY'] = $apiKey
$startInfo.EnvironmentVariables['MATLAB_SESSION_ID'] = $sessionId
$startInfo.EnvironmentVariables['MATLAB_SESSION_NAME'] = $Name
$startInfo.EnvironmentVariables['MATLAB_SESSION_DIRECTORY'] = $sessionDirectory
$startInfo.EnvironmentVariables['MATLAB_SESSION_LAUNCHER_DIR'] = $PSScriptRoot
$startInfo.EnvironmentVariables['MATLAB_SESSION_LANGUAGE_SERVER_DIR'] = $matlabLanguageServer
$startInfo.EnvironmentVariables['MATLAB_SESSION_INITIALIZER'] = $Initializer

try {
    [IO.File]::WriteAllText($apiKeyPath, $apiKey, [Text.Encoding]::ASCII)
    $process = [Diagnostics.Process]::Start($startInfo)
} catch {
    if (Test-Path -LiteralPath $apiKeyPath) {
        Remove-Item -LiteralPath $apiKeyPath
    }
    Remove-Item -LiteralPath $sessionDirectory
    throw
}
$process.Dispose()

Write-Output (Join-Path $sessionDirectory 'session.json')
