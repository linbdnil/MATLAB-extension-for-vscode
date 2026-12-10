'use strict';

const fs = require('node:fs');
const path = require('node:path');

function installedScripts() {
  const pointer = JSON.parse(fs.readFileSync(path.join(__dirname, 'current.json'), 'utf8'));
  if (pointer.schemaVersion !== 1 || typeof pointer.directory !== 'string' ||
      !/^r[1-9][0-9]{0,9}-[a-f0-9]{64}(?:-[a-f0-9]{32})?$/.test(pointer.directory)) {
    throw Error('Invalid MATLAB Session Launcher deployment.');
  }
  return path.join(__dirname, 'versions', pointer.directory, 'scripts');
}

async function run(argv) {
  try {
    const scripts = installedScripts();
    if (argv[0] === '--resolve-dap' && argv.length === 2) {
      const result = await require(path.join(scripts, 'ResolveMATLABDapEndpoint.cjs')).resolveEndpoint(argv[1]);
      process.stdout.write(JSON.stringify(result));
    } else {
      const args = [...argv];
      if (!args.includes('--dap-discovery')) args.push('--dap-discovery');
      if (!args.some(arg => arg.startsWith('--ls='))) {
        args.push('--ls=' + path.join(__dirname, '..', 'language-server', 'out', 'index.js'));
      }
      await require(path.join(scripts, 'LaunchMATLABLanguageServer.cjs')).run(args);
    }
  } catch (error) {
    // Filesystem and process errors can contain private paths or child output.
    console.error(error.code ? 'Could not access the installed MATLAB Session Launcher or DAP endpoint.' : error.message);
    process.exitCode = 1;
  }
}

if (require.main === module) run(process.argv.slice(2));

module.exports = { run };
