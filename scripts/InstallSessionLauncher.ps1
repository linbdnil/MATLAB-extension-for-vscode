[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [string]$ExtensionRoot,
    [Parameter(Mandatory)]
    [string]$LauncherRoot
)

$ErrorActionPreference = 'Stop'
$utf8 = [Text.UTF8Encoding]::new($false)
$versionPattern = '^r([1-9][0-9]{0,9})-[a-f0-9]{64}$'
$directoryPattern = '^(r([1-9][0-9]{0,9})-[a-f0-9]{64})(-[a-f0-9]{32})?$'
$entryScript = 'scripts/SessionLauncherEntry.ps1'
$nodeEntryScript = 'scripts/SessionLauncherEntry.cjs'
$nodeFiles = @(
    $nodeEntryScript, 'scripts/LaunchMATLABLanguageServer.cjs',
    'scripts/ResolveMATLABDapEndpoint.cjs', 'out/services/matlab/SessionDiscovery.js'
)
$requiredFiles = @(
    'scripts/LaunchMATLAB.ps1', 'scripts/RegisterMATLABSession.m',
    $entryScript, 'server/matlab/initmatlabls.m'
)

function Get-Digest([byte[]]$Bytes) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        return [BitConverter]::ToString($sha.ComputeHash($Bytes)).Replace('-', '').ToLowerInvariant()
    } finally {
        $sha.Dispose()
    }
}

function Read-Manifest([string]$Path) {
    $manifest = Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($manifest.schemaVersion -ne 1 -or $manifest.version -cnotmatch $versionPattern -or
        $manifest.revision -ne [long]$Matches[1] -or $manifest.revision -gt [int]::MaxValue) {
        throw 'Invalid MATLAB Launcher release manifest.'
    }

    $seen = @{}
    $fingerprint = [Text.StringBuilder]::new()
    foreach ($file in $manifest.files) {
        $relativePath = $file.path
        if (($relativePath -cnotmatch '^server/matlab(/[A-Za-z0-9_+.-]+)+$' -and $relativePath -cnotin ($requiredFiles + $nodeFiles)) -or
            ($relativePath.Split('/') -contains '.' -or $relativePath.Split('/') -contains '..') -or
            $file.sha256 -cnotmatch '^[a-f0-9]{64}$' -or $seen.ContainsKey($relativePath)) {
            throw 'Invalid MATLAB Launcher manifest file list.'
        }
        $seen[$relativePath] = $true
        [void]$fingerprint.Append($relativePath).Append([char]0).Append($file.sha256).Append([char]10)
    }
    $expectedFiles = $requiredFiles
    if ($manifest.revision -ge 2) { $expectedFiles += $nodeFiles }
    foreach ($required in $expectedFiles) {
        if (-not $seen.ContainsKey($required)) { throw 'Incomplete MATLAB Launcher release manifest.' }
    }
    $digest = Get-Digest $utf8.GetBytes($fingerprint.ToString())
    if ($manifest.version -cne "r$($manifest.revision)-$digest") {
        throw 'MATLAB Launcher release manifest checksum mismatch.'
    }
    return $manifest
}

function Confirm-Payload([string]$Root, $Manifest) {
    foreach ($file in $Manifest.files) {
        $bytes = [IO.File]::ReadAllBytes((Join-Path $Root $file.path))
        if ($file.path -match '\.(m|ps1|c?js)$') {
            $bytes = $utf8.GetBytes($utf8.GetString($bytes).Replace("`r`n", "`n"))
        }
        if ((Get-Digest $bytes) -cne $file.sha256) {
            throw "MATLAB Launcher payload checksum mismatch for $($file.path)."
        }
    }
}

function Publish-File([string]$Target, [byte[]]$Bytes) {
    if ([IO.File]::Exists($Target) -and
        (Get-Digest ([IO.File]::ReadAllBytes($Target))) -ceq (Get-Digest $Bytes)) {
        return
    }

    $temporary = "$Target.$([Guid]::NewGuid().ToString('N')).tmp"
    try {
        [IO.File]::WriteAllBytes($temporary, $Bytes)
        for ($attempt = 0; ; $attempt++) {
            try {
                if ([IO.File]::Exists($Target)) {
                    [IO.File]::Replace($temporary, $Target, [NullString]::Value)
                } else {
                    [IO.File]::Move($temporary, $Target)
                }
                break
            } catch [IO.IOException] {
                if ($attempt -ge 5) { throw }
                Start-Sleep -Milliseconds 100
            }
        }
    } finally {
        if ([IO.File]::Exists($temporary)) { [IO.File]::Delete($temporary) }
    }
}

$incomingPath = Join-Path $ExtensionRoot 'out/launcher-deployment.json'
$incoming = Read-Manifest $incomingPath
$launcherRoot = [IO.Path]::GetFullPath($LauncherRoot)
$versions = Join-Path $launcherRoot 'versions'
[void][IO.Directory]::CreateDirectory($versions)
$lockPath = Join-Path $launcherRoot '.deployment.lock'
$started = [Diagnostics.Stopwatch]::StartNew()
while ($true) {
    try {
        $lock = [IO.File]::Open($lockPath, 'OpenOrCreate', 'ReadWrite', 'None')
        break
    } catch [IO.IOException] {
        if ($started.Elapsed.TotalSeconds -ge 15) { throw 'Another MATLAB Launcher deployment is in progress. Try again.' }
        Start-Sleep -Milliseconds 100
    }
}

try {
    $pointerPath = Join-Path $launcherRoot 'current.json'
    $current = $null
    if ([IO.File]::Exists($pointerPath)) {
        try {
            $pointer = Get-Content -LiteralPath $pointerPath -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($pointer.schemaVersion -eq 1 -and $pointer.directory -cmatch $directoryPattern) {
                $current = [pscustomobject]@{ Directory = $pointer.directory; Version = $Matches[1]; Revision = [long]$Matches[2] }
            }
        } catch {
            # Published version directories also protect against a missing or invalid pointer.
        }
    }

    $installed = @(Get-ChildItem -LiteralPath $versions -Directory | ForEach-Object {
        if ($_.Name -cmatch $directoryPattern) {
            [pscustomobject]@{ Directory = $_.Name; Version = $Matches[1]; Revision = [long]$Matches[2] }
        }
    })
    $available = @($installed)
    if ($current) { $available += $current }
    $available += [pscustomobject]@{ Directory = $incoming.version; Version = $incoming.version; Revision = $incoming.revision }
    $latestRevision = ($available | Measure-Object -Property Revision -Maximum).Maximum
    $latestVersions = @($available | Where-Object Revision -eq $latestRevision | Select-Object -ExpandProperty Version -Unique)
    if ($latestVersions.Count -ne 1) {
        throw 'Conflicting MATLAB Launcher payloads have the same deployment revision. Install a build with a newer deployment revision.'
    }
    $latestVersion = $latestVersions[0]

    $candidates = @($installed | Where-Object Version -ceq $latestVersion)
    if ($current -and $current.Version -ceq $latestVersion) {
        $candidates = @($current) + @($candidates | Where-Object Directory -cne $current.Directory)
    }
    $selected = $null
    foreach ($candidate in $candidates) {
        $candidateRoot = Join-Path $versions $candidate.Directory
        try {
            $manifest = Read-Manifest (Join-Path $candidateRoot 'manifest.json')
            if ($manifest.version -cne $latestVersion) { continue }
            Confirm-Payload $candidateRoot $manifest
            $selected = $candidate
            break
        } catch {
            # Repair publishes a fresh directory so a running MATLAB keeps its original files.
        }
    }

    if (-not $selected) {
        if ($incoming.version -cne $latestVersion) {
            throw 'A newer MATLAB Launcher deployment cannot be verified. Repair it with the same or a newer build.'
        }
        $directory = $incoming.version
        if (Test-Path -LiteralPath (Join-Path $versions $directory)) {
            $directory += '-' + [Guid]::NewGuid().ToString('N')
        }
        $staging = [IO.Path]::GetFullPath((Join-Path $versions ('.staging-' + [Guid]::NewGuid().ToString('N'))))
        if ([IO.Path]::GetDirectoryName($staging) -cne $versions) { throw 'Invalid MATLAB Launcher staging directory.' }
        [void][IO.Directory]::CreateDirectory($staging)
        try {
            foreach ($file in $incoming.files) {
                $target = Join-Path $staging $file.path
                [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target))
                [IO.File]::Copy((Join-Path $ExtensionRoot $file.path), $target)
            }
            Confirm-Payload $staging $incoming
            [IO.File]::Copy($incomingPath, (Join-Path $staging 'manifest.json'))
            [IO.Directory]::Move($staging, (Join-Path $versions $directory))
        } finally {
            if ([IO.Directory]::Exists($staging)) { [IO.Directory]::Delete($staging, $true) }
        }
        $selected = [pscustomobject]@{ Directory = $directory; Version = $incoming.version }
    }

    $root = Join-Path $versions $selected.Directory
    $entry = Join-Path $launcherRoot 'LaunchMATLAB.ps1'
    Publish-File $entry ([IO.File]::ReadAllBytes((Join-Path $root $entryScript)))
    if ($latestRevision -ge 2) {
        $nodeEntry = Join-Path $launcherRoot 'MATLABSessionLauncher.cjs'
        Publish-File $nodeEntry ([IO.File]::ReadAllBytes((Join-Path $root $nodeEntryScript)))
    }
    $pointerJson = [ordered]@{ schemaVersion = 1; directory = $selected.Directory } | ConvertTo-Json -Compress
    Publish-File $pointerPath $utf8.GetBytes($pointerJson)
    @{ launcherPath = $entry; version = $selected.Version } | ConvertTo-Json -Compress
} finally {
    $lock.Dispose()
}
