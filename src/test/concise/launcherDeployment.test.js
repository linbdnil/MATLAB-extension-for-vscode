'use strict';

const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const test = require('node:test');


const run = promisify(execFile);
const repo = path.resolve(__dirname, '../../..');
const { createLauncherManifest } = require(path.join(repo, 'build/createLauncherManifest.js'));
const windows = process.platform === 'win32';
const shell = windows && path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const env = { ...process.env };
delete env.PSModulePath;

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'launcher-deployment-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return { root, launcher: path.join(root, 'launcher') };
}

async function release(root, name, revision, change = '') {
  const extension = path.join(root, name);
  await Promise.all(['scripts', 'server/matlab', 'out'].map(dir => fs.mkdir(path.join(extension, dir), { recursive: true })));
  for (const file of ['LaunchMATLAB.ps1', 'RegisterMATLABSession.m', 'SessionLauncherEntry.ps1']) {
    await fs.copyFile(path.join(repo, 'scripts', file), path.join(extension, 'scripts', file));
  }
  if (revision >= 2) {
    for (const file of ['SessionLauncherEntry.cjs', 'LaunchMATLABLanguageServer.cjs', 'ResolveMATLABDapEndpoint.cjs']) {
      await fs.copyFile(path.join(repo, 'scripts', file), path.join(extension, 'scripts', file));
    }
    const discovery = 'services/matlab/SessionDiscovery.js';
    await fs.mkdir(path.join(extension, 'out/services/matlab'), { recursive: true });
    await fs.copyFile(path.join(repo, 'src', discovery), path.join(extension, 'out', discovery));
  }
  await fs.writeFile(path.join(extension, 'server/matlab/initmatlabls.m'), '% Fixture ' + change);
  await fs.writeFile(path.join(extension, 'scripts/launcher-release.json'), JSON.stringify({ revision }));
  const manifest = createLauncherManifest(extension);
  await fs.writeFile(path.join(extension, 'out/launcher-deployment.json'), JSON.stringify(manifest));
  return { extension, manifest };
}

async function deploy(launcher, extension) {
  const { stdout } = await run(shell, [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', path.join(repo, 'scripts/InstallSessionLauncher.ps1'),
    '-ExtensionRoot', extension, '-LauncherRoot', launcher
  ], { env, windowsHide: true, timeout: 25000 });
  return JSON.parse(stdout);
}

async function active(launcher) {
  const text = await fs.readFile(path.join(launcher, 'current.json'), 'utf8');
  return JSON.parse(text).directory;
}

test('launcher manifest distinguishes revision and payload while ignoring text line endings', async t => {
  const { root } = await fixture(t);
  const a = await release(root, 'a', 1, '\n');
  const b = await release(root, 'b', 1, '\r\n');
  const c = await release(root, 'c', 2, '\r\n');
  const d = await release(root, 'd', 1, 'changed');
  assert.deepEqual(a.manifest, b.manifest);
  assert.notEqual(a.manifest.version, c.manifest.version);
  assert.notEqual(a.manifest.version, d.manifest.version);
});

test('deployment is idempotent, updates atomically, and does not downgrade', { skip: !windows }, async t => {
  const { root, launcher } = await fixture(t);
  const old = await release(root, 'old', 1);
  const newer = await release(root, 'new', 2, 'new payload');
  const installed = await deploy(launcher, old.extension);
  assert.equal(installed.version, old.manifest.version);
  const pointer = path.join(launcher, 'current.json');
  const timestamp = (await fs.stat(pointer)).mtimeMs;
  await deploy(launcher, old.extension);
  assert.equal((await fs.stat(pointer)).mtimeMs, timestamp);
  assert.deepEqual(await fs.readdir(path.join(launcher, 'versions')), [old.manifest.version]);

  await deploy(launcher, newer.extension);
  assert.equal(await active(launcher), newer.manifest.version);
  await deploy(launcher, old.extension);
  assert.equal(await active(launcher), newer.manifest.version);
  const oldFile = path.join(launcher, 'versions', old.manifest.version, 'server/matlab/initmatlabls.m');
  assert.equal(await fs.readFile(oldFile, 'utf8'), '% Fixture ');
});

test('a bad copy or same-revision conflict leaves the working launcher selected', { skip: !windows }, async t => {
  const { root, launcher } = await fixture(t);
  const good = await release(root, 'good', 1);
  const damaged = await release(root, 'damaged', 2);
  const conflict = await release(root, 'conflict', 1, 'different payload');
  await deploy(launcher, good.extension);
  const entry = path.join(launcher, 'LaunchMATLAB.ps1');
  const original = await fs.readFile(entry);

  await fs.writeFile(path.join(damaged.extension, 'server/matlab/initmatlabls.m'), '% Changed after manifest');
  await assert.rejects(deploy(launcher, damaged.extension), /checksum mismatch/i);
  await fs.unlink(path.join(damaged.extension, 'server/matlab/initmatlabls.m'));
  await assert.rejects(deploy(launcher, damaged.extension));
  await assert.rejects(deploy(launcher, conflict.extension), /same deployment revision/i);
  assert.equal(await active(launcher), good.manifest.version);
  assert.deepEqual(await fs.readFile(entry), original);
  assert.deepEqual(await fs.readdir(path.join(launcher, 'versions')), [good.manifest.version]);
});

test('concurrent installers publish complete versions and repair keeps the original directory', { skip: !windows }, async t => {
  const { root, launcher } = await fixture(t);
  const old = await release(root, 'old', 1);
  const newer = await release(root, 'new', 2, 'new payload');
  await Promise.all([deploy(launcher, old.extension), deploy(launcher, newer.extension), deploy(launcher, newer.extension)]);
  assert.equal(await active(launcher), newer.manifest.version);
  const versions = path.join(launcher, 'versions');
  const broken = path.join(versions, newer.manifest.version, 'server/matlab/initmatlabls.m');
  await fs.writeFile(broken, '% Damaged');
  await assert.rejects(deploy(launcher, old.extension), /newer MATLAB Launcher deployment cannot be verified/);
  await deploy(launcher, newer.extension);
  const repaired = await active(launcher);
  assert.ok(repaired.startsWith(newer.manifest.version + '-'));
  assert.equal(await fs.readFile(broken, 'utf8'), '% Damaged');
  assert.equal(await fs.readFile(path.join(versions, repaired, 'server/matlab/initmatlabls.m'), 'utf8'), '% Fixture new payload');
  assert.equal((await fs.readdir(versions)).some(name => name.startsWith('.staging-')), false);
});

test('the fixed Zed discovery command uses the installed version and resolves the workspace', { skip: !windows }, async t => {
  const { root } = await fixture(t);
  const registry = path.join(root, 'MATLABSessionManager');
  const launcher = path.join(registry, 'launcher');
  const releaseFiles = await release(root, 'incoming', 2);
  await deploy(launcher, releaseFiles.extension);
  const entry = path.join(launcher, 'MATLABSessionLauncher.cjs');
  const workspace = path.join(root, 'workspace with spaces');
  const endpoints = path.join(registry, 'dap-endpoints');
  await fs.mkdir(workspace);
  await fs.mkdir(endpoints);

  const source = await fs.readFile(path.join(repo, 'zed/matlab-debugger/src/lib.rs'), 'utf8');
  const manifest = await fs.readFile(path.join(repo, 'zed/matlab-debugger/extension.toml'), 'utf8');
  const bootstrap = source.match(/const DISCOVERY_BOOTSTRAP: &str = "([^"]+)";/)[1];
  assert.ok(manifest.includes(`command = "node", args = ["-e", '''${bootstrap}''', "--", "*"]`));
  const lookup = () => run(process.execPath, ['-e', bootstrap, '--', workspace], {
    env: { ...env, LOCALAPPDATA: root }, cwd: root, windowsHide: true, timeout: 10000
  });
  await assert.rejects(lookup(), /No MATLAB DAP endpoint/);

  const resolver = require(path.join(launcher, 'versions', await active(launcher), 'scripts/ResolveMATLABDapEndpoint.cjs'));
  const token = 'a'.repeat(64);
  const record = {
    version: 1, workspace: await resolver.workspaceKey(workspace), pid: process.pid,
    startedAt: (await resolver.processStarts([process.pid])).get(process.pid), port: 4242, token
  };
  await fs.writeFile(path.join(endpoints, '12345678-1234-1234-1234-123456789abc.json'), JSON.stringify(record));
  assert.deepEqual(JSON.parse((await lookup()).stdout), { port: 4242, token });
  await assert.rejects(run(process.execPath, [entry], { env: { ...env, LOCALAPPDATA: root } }), /Usage: node LaunchMATLABLanguageServer/);
});
