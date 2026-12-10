'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomBytes, randomUUID } = require('node:crypto');
const { fileURLToPath } = require('node:url');

// Both locations use the same Discovery implementation. The packaged extension ships out/.
const checkout = require('node:fs').existsSync(path.join(__dirname, '../src/services/matlab/SessionDiscovery.js'));
const { discoverMatlabSessions, findMatlabSession, getSessionRegistryRoot } = require(checkout
  ? '../src/services/matlab/SessionDiscovery'
  : '../out/services/matlab/SessionDiscovery');

const usage = 'Usage: node LaunchMATLABLanguageServer.cjs (--sessionId=UUID | --sessionName=NAME) [--ls=PATH] [--dap-discovery]';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function options(args) {
  const result = Object.create(null);
  for (const arg of args) {
    if (arg === '--dap-discovery' && !result.dapDiscovery) {
      result.dapDiscovery = true;
      continue;
    }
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

  const discovery = args.dapDiscovery ? require('./ResolveMATLABDapEndpoint.cjs') : undefined;
  const dap = discovery ? {
    directory: discovery.endpointDirectory(), id: randomUUID(), token: randomBytes(32).toString('hex')
  } : undefined;
  const env = { ...process.env };
  if (dap) {
    delete env.MATLAB_LS_DAP_PORT;
    env.MATLAB_LS_DAP_DISCOVERY = '1';
    env.MATLAB_LS_DAP_TOKEN = dap.token;
  }
  const child = spawn(process.execPath, [
    ls, '--stdio', '--matlabConnectionTiming=onStart',
    '--matlabUrl=' + session.endpoint, '--matlabCertificatePath=' + session.certificatePath,
    '--matlabApiKeyPath=' + session.apiKeyPath, '--matlabRelease=' + session.release
  ], { env, stdio: dap ? ['inherit', 'inherit', 'inherit', 'ipc'] : 'inherit', windowsHide: true });

  const record = dap ? path.join(dap.directory, dap.id + '.json') : undefined;
  let publication = Promise.resolve();
  if (discovery && dap && record) {
    child.on('message', message => {
      if (message?.type === 'matlab-dap-listening' && discovery.validPort(message.port)) {
        publication = publication.then(async () => {
          const workspace = await discovery.workspaceKey(fileURLToPath(message.rootUri));
          const startedAt = (await discovery.processStarts([child.pid])).get(child.pid);
          if (!startedAt || child.exitCode !== null || child.signalCode !== null) return;
          await fs.mkdir(dap.directory, { recursive: true, mode: 0o700 });
          const temporary = record + '.tmp';
          try {
            await fs.writeFile(temporary, JSON.stringify({
              version: 1, workspace, pid: child.pid, startedAt, port: message.port, token: dap.token
            }), { flag: 'wx', mode: 0o600 });
            await fs.rename(temporary, record);
          } finally {
            await fs.rm(temporary, { force: true });
          }
        }).catch(() => console.error('Could not publish the MATLAB DAP endpoint.'));
      } else if (message?.type === 'matlab-dap-closed') {
        publication = publication.then(() => fs.rm(record, { force: true }))
          .catch(() => console.error('Could not remove the MATLAB DAP endpoint record.'));
      }
    });
  }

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
    if (record) {
      await publication;
      await fs.rm(record, { force: true }).catch(() => console.error('Could not remove the MATLAB DAP endpoint record.'));
    }
  }
}

function run(argv) {
  return main(argv).then(code => { process.exitCode = code; }, error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

if (require.main === module) run(process.argv.slice(2));

module.exports = { options, run, select };
