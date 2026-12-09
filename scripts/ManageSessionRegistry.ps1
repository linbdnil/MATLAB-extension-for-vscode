$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$request = ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
$user = [Security.Principal.WindowsIdentity]::GetCurrent().User
$files = @('session.json', 'certificate.pem', 'apikey')
$idPattern = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'

function Assert-SafeDirectory([string]$Path) {
    # Check every ancestor for junctions, symbolic links and other reparse points.
    for ($p = [IO.DirectoryInfo]::new($Path); $null -ne $p; $p = $p.Parent) {
        $attributes = [IO.File]::GetAttributes($p.FullName)
        if (($attributes -band [IO.FileAttributes]::Directory) -eq 0 -or
            ($attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw 'Unsafe registry directory.'
        }
    }
}

function Get-SessionRecord([string]$Directory, [string]$Id) {
    Assert-SafeDirectory $Directory
    $acl = Get-Acl -LiteralPath $Directory
    if (!$acl.AreAccessRulesProtected -or $acl.GetOwner([Security.Principal.SecurityIdentifier]) -ne $user) {
        throw 'Unverified registry directory owner.'
    }
    $rules = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
    if (!$rules.Count -or @($rules | Where-Object { $_.IdentityReference -ne $user }).Count) {
        throw 'Unverified registry directory permissions.'
    }

    $entries = @([IO.Directory]::EnumerateFileSystemEntries($Directory))
    if ($entries.Count -ne $files.Count) { throw 'Incomplete or unexpected registry contents.' }
    foreach ($entry in $entries) {
        if ($files -cnotcontains [IO.Path]::GetFileName($entry)) { throw 'Unexpected registry entry.' }
        $attributes = [IO.File]::GetAttributes($entry)
        if (($attributes -band ([IO.FileAttributes]::ReparsePoint -bor [IO.FileAttributes]::Directory)) -ne 0 -or
            [IO.FileInfo]::new($entry).Length -eq 0) {
            throw 'Invalid registry file.'
        }
    }

    $raw = [IO.File]::ReadAllText([IO.Path]::Combine($Directory, 'session.json'))
    $record = ConvertFrom-Json -InputObject $raw
    $keys = @($record.PSObject.Properties.Name)
    foreach ($key in @('schemaVersion', 'id', 'pid', 'startedAt', 'name', 'desktop', 'release', 'ownership', 'endpoint')) {
        if ($keys -cnotcontains $key) { throw 'Incomplete registry record.' }
    }
    $uri = $null
    if ($record.schemaVersion -isnot [int] -or $record.schemaVersion -ne 1 -or
        $record.id -isnot [string] -or $record.id -cne $Id -or
        ($record.pid -isnot [int] -and $record.pid -isnot [long]) -or
        $record.pid -lt 1 -or $record.pid -gt [int]::MaxValue -or
        $record.startedAt -isnot [string] -or
        $record.startedAt -cnotmatch '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{7}Z$' -or
        $record.name -isnot [string] -or [string]::IsNullOrWhiteSpace($record.name) -or
        $record.desktop -isnot [bool] -or $record.release -isnot [string] -or $record.release -cnotmatch '^R\d{4}[ab]$' -or
        $record.ownership -cne 'independent' -or $record.endpoint -isnot [string] -or
        ![uri]::TryCreate($record.endpoint, [UriKind]::Absolute, [ref]$uri) -or
        $uri.Scheme -ne 'https' -or @('localhost', '127.0.0.1', '[::1]') -notcontains $uri.Host -or
        $uri.AbsolutePath -cne '/messageservice/async' -or $uri.UserInfo -or $uri.Query -or $uri.Fragment) {
        throw 'Invalid registry record.'
    }
    $nameToken = Get-NameToken $raw
    [void][DateTimeOffset]::ParseExact($record.startedAt, 'yyyy-MM-ddTHH:mm:ss.fffffffZ',
        [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AssumeUniversal)
    return @{ Raw = $raw; Record = $record; NameToken = $nameToken }
}

function Get-ProcessMatch($Record) {
    $process = $null
    try {
        try {
            $process = [Diagnostics.Process]::GetProcessById([int]$Record.pid)
        } catch [ArgumentException] {
            return 'exited'
        }
        $startedAt = $process.StartTime.ToUniversalTime().ToString('o')
        if ($startedAt -cne $Record.startedAt) { return 'reused' }
        if ($process.ProcessName -ieq 'MATLAB') { return 'live' }
        return 'unknown'
    } catch {
        # Unreadable process, including a process that disappeared while being inspected.
        return 'unknown'
    } finally {
        if ($null -ne $process) { $process.Dispose() }
    }
}

function Test-SameSession($Record, $Expected) {
    return $Record.id -ceq $Expected.id -and $Record.pid -eq $Expected.pid -and $Record.startedAt -ceq $Expected.startedAt
}

function Get-SessionSummary($Record) {
    return @{ id = $Record.id; pid = $Record.pid; name = ($Record.name -replace '[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]', ' ');
        startedAt = $Record.startedAt; desktop = $Record.desktop; release = $Record.release }
}

function Get-NameToken([string]$Raw) {
    # Locate the top-level name and reject duplicate top-level keys.
    $depth = 0
    $keys = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $span = $null
    $tokens = [regex]::Matches($Raw, '"(?:\\.|[^"\\])*"|[{}\[\]:,]')
    for ($i = 0; $i -lt $tokens.Count; $i++) {
        $token = $tokens[$i]
        switch ($token.Value) {
            { $_ -eq '{' -or $_ -eq '[' } { $depth++ }
            { $_ -eq '}' -or $_ -eq ']' } { $depth-- }
            default {
                if ($depth -eq 1 -and $token.Value.StartsWith('"') -and
                    $i + 2 -lt $tokens.Count -and $tokens[$i + 1].Value -eq ':') {
                    $key = (ConvertFrom-Json -InputObject ('{"key":' + $token.Value + '}')).key
                    if (!$keys.Add($key)) { throw 'Ambiguous registry record.' }
                    if ($key -ceq 'name') { $span = $tokens[$i + 2] }
                }
            }
        }
    }
    if ($null -eq $span -or !$span.Value.StartsWith('"')) { throw 'Invalid session name field.' }
    return $span
}

function Set-SessionName([string]$Directory, [string]$Raw, $Span, [string]$Name) {
    # Windows PowerShell 5.1 can serialize a scalar string when passed as InputObject.
    $encoded = ConvertTo-Json -InputObject $Name -Compress
    $updated = $Raw.Substring(0, $span.Index) + $encoded + $Raw.Substring($span.Index + $span.Length)
    $recordPath = [IO.Path]::Combine($Directory, 'session.json')
    $temporary = [IO.Path]::Combine($Directory, 'session-name-' + [Guid]::NewGuid().ToString('N') + '.tmp')
    $created = $false
    try {
        $stream = [IO.File]::Open($temporary, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
        $created = $true
        try {
            $bytes = [Text.Encoding]::UTF8.GetBytes($updated)
            $stream.Write($bytes, 0, $bytes.Length)
            $stream.Flush($true)
        } finally { $stream.Dispose() }
        Assert-SafeDirectory $Directory
        if ([IO.File]::ReadAllText($recordPath) -cne $Raw) { throw 'The registration changed.' }
        [IO.File]::Replace($temporary, $recordPath, [NullString]::Value, $false)
    } finally {
        if ($created) {
            Assert-SafeDirectory $Directory
            [IO.File]::Delete($temporary)
        }
    }
}

function Invoke-ProcessAction($Record, [string]$Action) {
    if (!('RegistryProcess' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

public static class RegistryProcess {
    [DllImport("kernel32.dll", SetLastError=true)] static extern SafeWaitHandle OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetProcessTimes(SafeWaitHandle h, out long created, out long exit, out long kernel, out long user);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool QueryFullProcessImageName(SafeWaitHandle h, uint flags, StringBuilder image, ref uint size);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool TerminateProcess(SafeWaitHandle h, uint code);
    [DllImport("kernel32.dll", SetLastError=true)] static extern uint WaitForSingleObject(SafeWaitHandle h, uint timeout);

    static bool Exited(SafeWaitHandle handle, uint timeout) {
        uint result = WaitForSingleObject(handle, timeout);
        if (result == 0) return true;
        if (result == 258) return false;
        throw new Win32Exception();
    }

    public static string Run(int pid, long expected, string action) {
        const uint synchronize = 0x100000, query = 0x1000, terminate = 1;
        bool force = action == "force";
        using (var handle = OpenProcess(synchronize | query | (force ? terminate : 0), false, pid)) {
            if (handle.IsInvalid) {
                int error = Marshal.GetLastWin32Error();
                if (error == 87) return "exited";
                throw new Win32Exception(error);
            }
            if (Exited(handle, 0)) return "exited";
            long created, exit, kernel, user;
            if (!GetProcessTimes(handle, out created, out exit, out kernel, out user)) throw new Win32Exception();
            if (created != expected) return "reused";
            var image = new StringBuilder(32768);
            uint length = (uint)image.Capacity;
            if (!QueryFullProcessImageName(handle, 0, image, ref length)) throw new Win32Exception();
            if (!String.Equals(Path.GetFileName(image.ToString()), "MATLAB.exe", StringComparison.OrdinalIgnoreCase)) return "unverified";
            if (action == "check") return "live";
            if (force && !TerminateProcess(handle, 1)) {
                int error = Marshal.GetLastWin32Error();
                if (Exited(handle, 0)) return "exited";
                throw new Win32Exception(error);
            }
            return Exited(handle, 15000) ? "exited" : "timeout";
        }
    }
}
'@
    }
    $expected = [DateTimeOffset]::ParseExact($Record.startedAt, 'yyyy-MM-ddTHH:mm:ss.fffffffZ',
        [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AssumeUniversal)
    return [RegistryProcess]::Run([int]$Record.pid, $expected.ToFileTime(), $Action)
}


function Invoke-SessionAction($Expected, [string]$Action) {
    if ($Expected.id -isnot [string] -or $Expected.id -cnotmatch $idPattern) { throw 'Invalid session ID.' }
    $directory = [IO.Path]::Combine($sessions, 'session-' + $Expected.id)
    $mutex = [Threading.Mutex]::new($false, ('Global\MATLABSessionManager-' + $user.Value + '-' + $Expected.id))
    $locked = $false
    try {
        try { $locked = $mutex.WaitOne(5000) } catch [Threading.AbandonedMutexException] { $locked = $true }
        if (!$locked) { throw 'The registry record is busy.' }
        $entry = Get-SessionRecord $directory $Expected.id
        if (!(Test-SameSession $entry.Record $Expected)) { throw 'The session identity changed.' }
        if (@('force', 'check', 'wait') -contains $Action) { return Invoke-ProcessAction $entry.Record $Action }
        if ($Action -eq 'rename') {
            if ($request.name -isnot [string] -or [string]::IsNullOrWhiteSpace($request.name) -or
                $request.name -match '[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]') { throw 'Invalid session name.' }
            if ((Get-ProcessMatch $entry.Record) -ne 'live') { throw 'The session is no longer verifiable.' }
            Set-SessionName $directory $entry.Raw $entry.NameToken $request.name
            return $true
        }

        if (@('exited', 'reused') -notcontains (Get-ProcessMatch $entry.Record)) { return $false }
        # Remove the published name first. Validate the moved directory again before unlinking any file.
        $quarantine = [IO.Path]::Combine($sessions, '.cleanup-' + [Guid]::NewGuid().ToString('N'))
        Assert-SafeDirectory $directory
        [IO.Directory]::Move($directory, $quarantine)
        try {
            $moved = Get-SessionRecord $quarantine $Expected.id
            if ($moved.Raw -cne $entry.Raw -or @('exited', 'reused') -notcontains (Get-ProcessMatch $moved.Record)) {
                throw 'The record changed during cleanup.'
            }
        } catch {
            [IO.Directory]::Move($quarantine, $directory)
            throw
        }
        foreach ($file in $files) {
            Assert-SafeDirectory $quarantine
            [IO.File]::Delete([IO.Path]::Combine($quarantine, $file))
        }
        [IO.Directory]::Delete($quarantine, $false)
        return $true
    } finally {
        if ($locked) { $mutex.ReleaseMutex() }
        $mutex.Dispose()
    }
}

$sessions = [IO.Path]::Combine([IO.Path]::GetFullPath($request.root), 'sessions')
try {
    Assert-SafeDirectory $sessions
} catch [IO.DirectoryNotFoundException], [IO.FileNotFoundException] {
    if ($request.action -eq 'scan') { Write-Output '[]'; exit }
    throw
}
switch ($request.action) {
    'scan' {
        $stale = foreach ($directory in [IO.Directory]::EnumerateDirectories($sessions)) {
            $leaf = [IO.Path]::GetFileName($directory)
            if (!$leaf.StartsWith('session-', [StringComparison]::Ordinal)) { continue }
            $id = $leaf.Substring(8)
            if ($id -cnotmatch $idPattern) { continue }
            try {
                $entry = Get-SessionRecord $directory $id
                $match = Get-ProcessMatch $entry.Record
                if (@('exited', 'reused') -contains $match) {
                    $summary = Get-SessionSummary $entry.Record
                    $summary.reason = $match
                    $summary
                }
            } catch { continue }
        }
        ConvertTo-Json -InputObject @($stale | Where-Object { $_ }) -Compress
    }
    { $_ -in @('force', 'check', 'wait') } {
        ConvertTo-Json -InputObject (Invoke-SessionAction $request.session $request.action) -Compress
    }
    'rename' {
        if (Invoke-SessionAction $request.session 'rename') { Write-Output 'true' }
    }
    'cleanup' {
        $removed = 0
        foreach ($session in $request.sessions) {
            try {
                if (Invoke-SessionAction $session 'cleanup') { $removed++ }
            } catch { continue }
        }
        ConvertTo-Json -InputObject $removed -Compress
    }
    default { throw 'Unknown registry action.' }
}
