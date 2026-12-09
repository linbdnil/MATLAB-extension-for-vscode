'use strict';

const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);
const sessionDirectoryPattern = /^session-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
const processStartPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{7}Z$/;
const loopbackHosts = new Set(['localhost', '127.0.0.1', '[::1]']);

function getSessionRegistryRoot() {
  return process.platform === 'win32' && process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, 'MATLABSessionManager')
    : undefined;
}

async function discoverMatlabSessions(registryRoot, readProcesses = readMatlabProcesses) {
  registryRoot ??= getSessionRegistryRoot();
  if (!registryRoot) {
    return [];
  }

  const sessionsDirectory = path.join(registryRoot, 'sessions');
  let entries;
  try {
    entries = await fs.readdir(sessionsDirectory, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') {
      return [];
    }
    throw error;
  }

  const records = await Promise.all(entries.map(entry => {
    const match = sessionDirectoryPattern.exec(entry.name);
    if (entry.isDirectory() && match) {
      return readSession(path.join(sessionsDirectory, entry.name), match[1]);
    }
  }));
  const candidates = records.flatMap(record => record ? [record] : []);
  if (!candidates.length) {
    return [];
  }

  const processes = await readProcesses();
  return candidates
    .filter(session => processes.get(session.pid) === session.startedAt)
    .sort((left, right) => right.startedAt.localeCompare(left.startedAt) || left.id.localeCompare(right.id));
}

async function findMatlabSession(registryRoot, id, readProcesses = readMatlabProcesses) {
  const directoryName = 'session-' + id;
  if (!sessionDirectoryPattern.test(directoryName)) return;

  const session = await readSession(path.join(registryRoot, 'sessions', directoryName), id);
  if (session && (await readProcesses()).get(session.pid) === session.startedAt) return session;
}

async function readSession(directory, id) {
  const recordPath = path.join(directory, 'session.json');
  const certificatePath = path.join(directory, 'certificate.pem');
  const apiKeyPath = path.join(directory, 'apikey');

  try {
    const files = await Promise.all([recordPath, certificatePath, apiKeyPath].map(file => fs.lstat(file)));
    if (files.some(file => !file.isFile() || file.size === 0)) {
      return;
    }

    const record = JSON.parse(await fs.readFile(recordPath, 'utf8'));
    if (!record || record.schemaVersion !== 1 || record.id !== id ||
        typeof record.name !== 'string' || !record.name.trim() ||
        typeof record.release !== 'string' || !/^R\d{4}[ab]$/.test(record.release) ||
        !Number.isSafeInteger(record.pid) || record.pid < 1 ||
        typeof record.startedAt !== 'string' || !processStartPattern.test(record.startedAt) ||
        typeof record.desktop !== 'boolean' || record.ownership !== 'independent' ||
        !isLocalEndpoint(record.endpoint)) {
      return;
    }

    const { name, pid, release, endpoint, desktop, ownership, startedAt } = record;
    return { id, name, pid, release, endpoint, desktop, ownership, startedAt, certificatePath, apiKeyPath };
  } catch (error) {
    if (!(error instanceof SyntaxError) && !['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error.code)) {
      throw error;
    }
  }
}

function isLocalEndpoint(endpoint) {
  if (typeof endpoint !== 'string') {
    return false;
  }
  try {
    const url = new URL(endpoint);
    return url.protocol === 'https:' && loopbackHosts.has(url.hostname) &&
      url.pathname === '/messageservice/async' && !url.username && !url.password && !url.search && !url.hash;
  } catch {
    return false;
  }
}

async function readMatlabProcesses() {
  const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const command = `
$processes = foreach ($process in Get-Process -Name MATLAB -ErrorAction SilentlyContinue) {
    try {
        $startedAt = $process.StartTime.ToUniversalTime().ToString('o');
        @{ pid = $process.Id; startedAt = $startedAt }
    } catch {
        # Access can fail or the process can exit while the snapshot is collected.
    }
}
ConvertTo-Json -InputObject @($processes | Where-Object { $_ }) -Compress
`;
  const env = { ...process.env };
  delete env.PSModulePath;
  const { stdout } = await execFileAsync(powershell, ['-NoProfile', '-NonInteractive', '-Command', command], {
    env,
    windowsHide: true,
    timeout: 5000
  });
  return new Map(JSON.parse(stdout).map(process => [process.pid, process.startedAt]));
}

module.exports = { discoverMatlabSessions, findMatlabSession, getSessionRegistryRoot };
