'use strict';

const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { promisify } = require('node:util');
const { findMatlabSession, getSessionRegistryRoot } = require('./SessionDiscovery');

const execFileAsync = promisify(execFile);

/** @param {{ executable?: string, name?: string }} [selection] */
async function launchPersistentMatlab(launcherPath, installPath, launchDesktop, workingDirectory, selection) {
  const registryRoot = getSessionRegistryRoot();
  if (!registryRoot || !process.env.SystemRoot) {
    throw new Error('Persistent MATLAB sessions require a local Windows extension host.');
  }

  const id = randomUUID();
  const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const args = [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', launcherPath,
    '-RegistryRoot', registryRoot, '-SessionId', id
  ];
  if (!launchDesktop) args.push('-Headless');
  const executable = selection?.executable || (installPath && path.join(installPath, 'bin', 'matlab.exe'));
  if (executable) {
    try {
      if (!(await fs.stat(executable)).isFile()) throw new Error();
    } catch {
      throw new Error(selection?.executable
        ? 'The selected MATLAB executable could not be found.'
        : 'MATLAB.installPath does not point to a MATLAB installation.');
    }
    args.push('-MatlabExe', executable);
  }
  if (selection?.name) {
    args.push('-Name:' + selection.name);
  }

  // Windows PowerShell must load its own modules, even when the host inherited PowerShell 7 settings.
  const env = { ...process.env };
  delete env.PSModulePath;
  try {
    await execFileAsync(powershell, args, { cwd: workingDirectory, env, windowsHide: true, timeout: 15000 });
  } catch (error) {
    if (error.killed) {
      throw new Error('The MATLAB launcher did not respond within 15 seconds. Check whether MATLAB started before retrying.');
    }
    throw new Error('Could not start MATLAB. Check MATLAB.installPath or make sure matlab.exe is on PATH.');
  }

  return await waitForMatlabRegistration(registryRoot, id);
}

async function waitForMatlabRegistration(registryRoot, id, timeout = 90000) {
  const deadline = performance.now() + timeout;
  while (true) {
    let session;
    try {
      session = await findMatlabSession(registryRoot, id);
    } catch {
      throw new Error('Could not read the MATLAB session registration.');
    }
    if (session) return session;

    const remaining = deadline - performance.now();
    if (remaining <= 0) {
      throw new Error('MATLAB did not register in time. MATLAB may still be starting or waiting for licensing. Rescan before retrying.');
    }
    await delay(Math.min(250, remaining));
  }
}

module.exports = { launchPersistentMatlab, waitForMatlabRegistration };
