'use strict';

const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

function payloadFiles(root, relativeDirectory) {
  return fs.readdirSync(path.join(root, relativeDirectory), { withFileTypes: true }).flatMap(entry => {
    const relativePath = relativeDirectory + '/' + entry.name;
    if (entry.isDirectory()) return payloadFiles(root, relativePath);
    if (!entry.isFile()) throw new Error('Unexpected launcher payload entry: ' + relativePath);
    return [relativePath];
  });
}

function digest(contents) {
  return createHash('sha256').update(contents).digest('hex');
}

function createLauncherManifest(root) {
  const { revision } = JSON.parse(fs.readFileSync(path.join(root, 'scripts/launcher-release.json'), 'utf8'));
  if (!Number.isSafeInteger(revision) || revision < 1 || revision > 2147483647) {
    throw new Error('Launcher deployment revision must be a positive 32-bit integer.');
  }

  const paths = [
    'scripts/LaunchMATLAB.ps1',
    'scripts/RegisterMATLABSession.m',
    'scripts/SessionLauncherEntry.ps1',
    ...(revision < 2 ? [] : [
      'scripts/SessionLauncherEntry.cjs',
      'scripts/LaunchMATLABLanguageServer.cjs',
      'scripts/ResolveMATLABDapEndpoint.cjs',
      'out/services/matlab/SessionDiscovery.js'
    ]),
    ...payloadFiles(root, 'server/matlab')
  ].sort();
  const files = paths.map(relativePath => {
    const contents = fs.readFileSync(path.join(root, relativePath));
    // Git may check out the same text with CRLF on Windows and LF elsewhere.
    const canonical = /\.(?:m|ps1|c?js)$/i.test(relativePath) ? contents.toString('utf8').replace(/\r\n/g, '\n') : contents;
    return { path: relativePath, sha256: digest(canonical) };
  });
  const fingerprint = digest(files.map(file => file.path + '\0' + file.sha256 + '\n').join(''));
  return { schemaVersion: 1, revision, version: 'r' + revision + '-' + fingerprint, files };
}

if (require.main === module) {
  const root = path.resolve(__dirname, '..');
  const manifest = createLauncherManifest(root);
  fs.mkdirSync(path.join(root, 'out'), { recursive: true });
  fs.writeFileSync(path.join(root, 'out/launcher-deployment.json'), JSON.stringify(manifest, null, 2) + '\n');
}

module.exports = { createLauncherManifest };
