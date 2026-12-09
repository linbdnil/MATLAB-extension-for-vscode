'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');

// Both locations use the same Discovery implementation. The packaged extension ships out/.
const checkout = require('node:fs').existsSync(path.join(__dirname, '../src/services/matlab/SessionDiscovery.js'));
const { discoverMatlabSessions, findMatlabSession, getSessionRegistryRoot } = require(checkout
  ? '../src/services/matlab/SessionDiscovery'
  : '../out/services/matlab/SessionDiscovery');

const usage = 'Usage: node LaunchMATLABLanguageServer.cjs (--sessionId=UUID | --sessionName=NAME) [--ls=PATH]';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function options(args) {
  const result = Object.create(null);
  for (const arg of args) {
    const match = /^--(sessionId|sessionName|ls)=(.+)$/su.exec(arg);
    if (!match || Object.hasOwn(result, match[1])) throw Error(usage);
    result[match[1]] = match[2];
  }
  if (Boolean(result.sessionId) === Boolean(result.sessionName) ||
      (result.sessionId && !uuid.test(result.sessionId)) || (result.sessionName && !result.sessionName.trim())) {
    throw Error(usage);
  }
  return result;
}

async function select(args, root, discovery = { discoverMatlabSessions, findMatlabSession }) {
  try {
    if (args.sessionId) return await discovery.findMatlabSession(root, args.sessionId);
    const matches = (await discovery.discoverMatlabSessions(root)).filter(session => session.name === args.sessionName);
    if (matches.length === 1) return matches[0];
    if (matches.length === 0) return;
  } catch {
    throw Error('Could not verify the MATLAB Session Registry or process identity.');
  }
  throw Error('Multiple verified sessions have that exact name. Select a session UUID.');
}

async function main(argv) {
  const args = options(argv);
  const root = getSessionRegistryRoot();
  if (!root) throw Error('Registered MATLAB sessions require a local Windows Registry.');
  const session = await select(args, root);
  if (!session) throw Error('No verified MATLAB session matches the selector.');
  const ls = path.resolve(args.ls ?? path.join(__dirname, '../server/out/index.js'));
  try {
    if (!(await fs.stat(ls)).isFile()) throw Error();
  } catch {
    throw Error('The built MATLAB Language Server entry is unavailable.');
  }

  const child = spawn(process.execPath, [
    ls, '--stdio', '--matlabConnectionTiming=onStart',
    '--matlabUrl=' + session.endpoint, '--matlabCertificatePath=' + session.certificatePath,
    '--matlabApiKeyPath=' + session.apiKeyPath, '--matlabRelease=' + session.release
  ], { stdio: 'inherit', windowsHide: true });

  const signals = ['SIGINT', 'SIGTERM', 'SIGBREAK'];
  const forward = signal => { if (child.exitCode === null && child.signalCode === null) child.kill(signal); };
  for (const signal of signals) process.on(signal, forward);
  try {
    return await new Promise((resolve, reject) => {
      child.once('error', () => reject(Error('Could not start the MATLAB Language Server.')));
      child.once('exit', (code, signal) => {
        if (code !== 0) console.error('MATLAB Language Server exited with ' + (signal ?? code) + '.');
        resolve(code ?? 1);
      });
    });
  } finally {
    for (const signal of signals) process.removeListener(signal, forward);
  }
}

if (require.main === module) main(process.argv.slice(2)).then(code => { process.exitCode = code; }, error => {
  console.error(error.message);
  process.exitCode = 1;
});

module.exports = { options, select };
