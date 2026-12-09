'use strict';

const assert = require('node:assert/strict');
const { execFile, spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { test } = require('node:test');
const { promisify } = require('node:util');
const { SessionRegistry, validateSessionName } = require('../../services/matlab/SessionRegistry');

const execFileAsync = promisify(execFile);
const script = path.resolve(__dirname, '../../../scripts/ManageSessionRegistry.ps1');
const shell = path.join(process.env.SystemRoot || '', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const windowsOnly = { skip: process.platform !== 'win32' };

async function powershell(command, environment) {
  const env = { ...process.env, ...environment };
  delete env.PSModulePath;
  return await execFileAsync(shell, ['-NoProfile', '-NonInteractive', '-Command', command],
    { env, windowsHide: true, timeout: 10000 });
}

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'matlab-registry-test-'));
  const sessions = path.join(root, 'sessions');
  await fs.mkdir(sessions);
  const children = [];
  t.after(async () => {
    for (const child of children) {
      if (child.exitCode === null) {
        const exited = once(child, 'exit');
        child.stdin.end();
        await exited;
      }
    }
    await fs.rm(root, { recursive: true, force: true });
  });
  return { root, sessions, children, registry: new SessionRegistry(script, root) };
}

async function recordAt(parent, values, privateAcl = true) {
  const id = randomUUID();
  const directory = path.join(parent, 'session-' + id);
  await fs.mkdir(directory);
  if (privateAcl) {
    await powershell([
      "$ErrorActionPreference = 'Stop'",
      '$user = [Security.Principal.WindowsIdentity]::GetCurrent().User',
      '$acl = [Security.AccessControl.DirectorySecurity]::new()',
      '$acl.SetOwner($user)',
      '$acl.SetAccessRuleProtection($true, $false)',
      "$inherit = [Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'",
      "$rule = [Security.AccessControl.FileSystemAccessRule]::new($user, 'FullControl', $inherit, 'None', 'Allow')",
      '$acl.AddAccessRule($rule)',
      'Set-Acl -LiteralPath $env:MATLAB_TEST_SESSION_DIRECTORY -AclObject $acl'
    ].join('\n'), { MATLAB_TEST_SESSION_DIRECTORY: directory });
  }
  const record = {
    schemaVersion: 1,
    id,
    name: 'Probe',
    pid: 2147483647,
    release: 'R2026b',
    endpoint: 'https://localhost:22222/messageservice/async',
    desktop: true,
    ownership: 'independent',
    startedAt: '2026-12-09T01:02:03.1234567Z',
    extra: { name: 'Nested name stays unchanged', value: 'x' },
    ...values
  };
  const recordPath = path.join(directory, 'session.json');
  const raw = JSON.stringify(record, null, 2).replace('"value": "x"', '"value": 123456789012345678901');
  await fs.writeFile(recordPath, raw);
  await fs.writeFile(path.join(directory, 'apikey'), 'credential contents');
  await fs.writeFile(path.join(directory, 'certificate.pem'), 'certificate contents');
  return { directory, record, recordPath, raw };
}

async function startTime(pid) {
  const { stdout } = await powershell('[Diagnostics.Process]::GetProcessById([int]$env:MATLAB_TEST_PID).StartTime.ToUniversalTime().ToString("o")',
    { MATLAB_TEST_PID: String(pid) });
  return stdout.trim();
}

test('rename validates empty names and control and formatting characters', () => {
  for (const invalid of ['', '  ', 'line\nbreak', 'tab\there', 'bidi\u202ehere', 'next\u2028line']) {
    assert.equal(typeof validateSessionName(invalid), 'string');
  }
  assert.equal(validateSessionName('同名 Session'), undefined);
});

test('Windows registry rename serializes writers, preserves ACL and only replaces the name token', windowsOnly, async t => {
  const { root, sessions, children, registry } = await fixture(t);
  // A dedicated executable-name fixture exercises the OS identity checks without requiring MATLAB.
  const image = path.join(root, 'MATLAB.exe');
  await fs.copyFile(path.join(process.env.SystemRoot, 'System32', 'cmd.exe'), image);
  const child = spawn(image, ['/d', '/q', '/k'], { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
  children.push(child);
  await once(child, 'spawn');
  const launched = { pid: child.pid, startedAt: await startTime(child.pid) };
  const desktop = await recordAt(sessions, launched);
  const headless = await recordAt(sessions, { ...launched, desktop: false });
  const acl = async () => (await powershell('(Get-Acl -LiteralPath $env:MATLAB_TEST_RECORD).Sddl',
    { MATLAB_TEST_RECORD: desktop.recordPath })).stdout.trim();
  const beforeAcl = await acl();

  await Promise.all([
    registry.rename(desktop.record, 'First writer'),
    new SessionRegistry(script, root).rename(desktop.record, '第二个 "writer"'),
    registry.rename(headless.record, '第二个 "writer"'),
    registry.cleanup([desktop.record]).then(count => assert.equal(count, 0))
  ]);
  const raw = await fs.readFile(desktop.recordPath, 'utf8');
  const finalName = JSON.parse(raw).name;
  assert.ok(['First writer', '第二个 "writer"'].includes(finalName));
  assert.equal(raw, desktop.raw.replace('"name": "Probe"', '"name": ' + JSON.stringify(finalName)));
  assert.equal(await acl(), beforeAcl);
  await registry.rename(desktop.record, JSON.parse(await fs.readFile(headless.recordPath, 'utf8')).name);
  assert.equal(JSON.parse(await fs.readFile(desktop.recordPath, 'utf8')).name, '第二个 "writer"');
  assert.deepEqual(await registry.scanStale(), []);
  await assert.rejects(registry.rename({ ...desktop.record, startedAt: '2026-12-09T00:00:00.0000000Z' }, 'Wrong identity'));
  const reused = await recordAt(sessions, { pid: child.pid });
  assert.equal(await registry.processAction(reused.record, 'force'), 'reused');
  assert.equal(await registry.processAction(desktop.record, 'check'), 'live');
  await assert.rejects(registry.processAction({ ...desktop.record, pid: child.pid + 1 }, 'force'));
  const exited = once(child, 'exit');
  assert.equal(await registry.processAction(desktop.record, 'force'), 'exited');
  await exited;
  assert.equal(await registry.processAction(desktop.record, 'force'), 'exited');
  await fs.access(desktop.recordPath);
});

test('Windows cleanup requires definite stale evidence and preserves uncertain or unsafe registrations', windowsOnly, async t => {
  const { root, sessions, registry } = await fixture(t);
  const exited = await recordAt(sessions);
  const reused = await recordAt(sessions, { pid: process.pid });
  const unknown = await recordAt(sessions, { pid: process.pid, startedAt: await startTime(process.pid) });
  const unclearOwnership = await recordAt(sessions, {}, false);
  const unreadable = await recordAt(sessions);
  await powershell([
    '$acl = Get-Acl -LiteralPath $env:MATLAB_TEST_RECORD',
    '$user = [Security.Principal.WindowsIdentity]::GetCurrent().User',
    "$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($user, 'ReadData', 'Deny'))",
    'Set-Acl -LiteralPath $env:MATLAB_TEST_RECORD -AclObject $acl'
  ].join('\n'), { MATLAB_TEST_RECORD: unreadable.recordPath });
  await assert.rejects(fs.readFile(unreadable.recordPath));
  await assert.rejects(registry.processAction(unreadable.record, 'force'));
  assert.equal(await registry.processAction(unknown.record, 'force'), 'unverified');
  const { stdout: queryStatus } = await powershell([
    '$process = [Diagnostics.Process]::GetProcessById(4)',
    "try { $null = $process.StartTime.ToUniversalTime(); 'readable' } catch { 'unreadable' }"
  ].join('\n'), {});
  const protectedProcess = queryStatus.trim() === 'unreadable' ? await recordAt(sessions, { pid: 4 }) : undefined;
  const corrupt = await recordAt(sessions);
  await fs.writeFile(corrupt.recordPath, '{"broken":');
  const startup = await recordAt(sessions);
  await fs.rename(startup.recordPath, startup.recordPath + '.tmp');
  const extra = await recordAt(sessions);
  await fs.writeFile(path.join(extra.directory, 'do-not-remove.txt'), 'outside the supported record');
  const invalidTime = await recordAt(sessions, { startedAt: '2026-99-09T01:02:03.1234567Z' });
  const ambiguous = await recordAt(sessions);
  await fs.writeFile(ambiguous.recordPath, ambiguous.raw.replace('"name": "Probe",', '"name": "Duplicate", "name": "Probe",'));
  const linkedFile = await recordAt(sessions);
  const linkTarget = path.join(root, 'outside-file');
  await fs.writeFile(linkTarget, 'preserve outside file');
  await fs.unlink(path.join(linkedFile.directory, 'certificate.pem'));
  await fs.link(linkTarget, path.join(linkedFile.directory, 'certificate.pem'));
  // Hard links are regular files. Unlinking a registry entry must leave the outside entry intact.
  const outside = await recordAt(root);
  const junction = path.join(sessions, path.basename(outside.directory));
  await fs.symlink(outside.directory, junction, 'junction');

  const stale = await registry.scanStale();
  assert.deepEqual(Object.fromEntries(stale.map(record => [record.id, record.reason])),
    { [exited.record.id]: 'exited', [reused.record.id]: 'reused', [linkedFile.record.id]: 'exited' });
  assert.doesNotMatch(JSON.stringify(stale), /https:|credential|certificate|apikey/i);
  assert.equal(await registry.cleanup([{ ...exited.record, startedAt: reused.record.startedAt.replace('01:', '02:') }]), 0);
  assert.equal(await registry.cleanup([{ ...exited.record, id: '../outside' }, outside.record]), 0);
  const changedAfterPreview = { ...exited.record, pid: process.pid, startedAt: unknown.record.startedAt };
  await fs.writeFile(exited.recordPath, JSON.stringify(changedAfterPreview));
  assert.equal(await registry.cleanup(stale), 2);
  assert.equal(await fs.readFile(linkTarget, 'utf8'), 'preserve outside file');
  assert.equal(await registry.cleanup(stale), 0);
  await fs.access(exited.directory);
  await assert.rejects(fs.access(reused.directory));
  for (const item of [unknown, unclearOwnership, unreadable, corrupt, startup, extra, invalidTime, ambiguous, outside]) {
    await fs.access(item.directory);
  }
  if (protectedProcess !== undefined) await fs.access(protectedProcess.directory);
  assert.equal((await fs.lstat(junction)).isSymbolicLink(), true);
});
