'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

function endpointDirectory() {
  if (process.platform !== 'win32' || !path.isAbsolute(process.env.LOCALAPPDATA ?? '')) {
    throw Error('MATLAB DAP discovery requires a local Windows user profile.');
  }
  return path.join(process.env.LOCALAPPDATA, 'MATLABSessionManager', 'dap-endpoints');
}

async function workspaceKey(root) {
  if (typeof root !== 'string' || !path.isAbsolute(root)) throw Error('A local workspace folder is required.');
  const resolved = await fs.realpath(root);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

async function processStarts(pids) {
  if (pids.length === 0) return new Map();
  if (pids.some(pid => !Number.isSafeInteger(pid) || pid < 1)) throw Error('Invalid LS instance identity.');
  const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = `
$items = foreach ($item in Get-Process -Id ${pids.join(',')} -ErrorAction SilentlyContinue) {
    try { @{ pid = $item.Id; startedAt = $item.StartTime.ToUniversalTime().ToString('o') } } catch {}
}
ConvertTo-Json -InputObject @($items | Where-Object { $_ }) -Compress
`;
  const env = { ...process.env };
  delete env.PSModulePath;
  const { stdout } = await promisify(execFile)(powershell, ['-NoProfile', '-NonInteractive', '-Command', script],
    { env, timeout: 5000, windowsHide: true });
  return new Map(JSON.parse(stdout).map(item => [item.pid, item.startedAt]));
}

function validPort(port) {
  return Number.isInteger(port) && port > 0 && port <= 65535;
}

async function resolveEndpoint(root, directory = endpointDirectory(), readStarts = processStarts) {
  const workspace = await workspaceKey(root);
  const entries = await fs.readdir(directory, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const candidates = [];
  for (const entry of entries) {
    if (!entry.isFile() || !/^[0-9a-f-]{36}\.json$/.test(entry.name)) continue;
    const filename = path.join(directory, entry.name);
    const record = await fs.readFile(filename, 'utf8').then(JSON.parse).catch(() => undefined);
    if (record?.version === 1 && record.workspace === workspace && validPort(record.port) &&
        Number.isSafeInteger(record.pid) && record.pid > 0 && typeof record.startedAt === 'string' &&
        typeof record.token === 'string' && /^[a-f0-9]{64}$/.test(record.token)) {
      candidates.push(record);
    }
  }
  const starts = await readStarts([...new Set(candidates.map(record => record.pid))]);
  const matches = candidates.filter(record => starts.get(record.pid) === record.startedAt);
  if (matches.length === 0) throw Error('No MATLAB DAP endpoint for this workspace. Start the MATLAB language server with discovery enabled.');
  if (matches.length !== 1) throw Error('Multiple MATLAB language servers match this workspace. Close the extra workspace instance and retry.');
  const [{ port, token }] = matches;
  return { port, token };
}

module.exports = { endpointDirectory, processStarts, resolveEndpoint, validPort, workspaceKey };
