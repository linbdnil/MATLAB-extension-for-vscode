'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createLauncherManifest } = require('./createLauncherManifest');

const root = path.resolve(__dirname, '..');
const extension = 'zed/matlab-debugger';
const stage = path.join(root, 'dist', 'zed-matlab-debugger');

function copy(source, target) {
  const destination = path.join(stage, target);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.copyFileSync(path.join(root, source), destination);
}

const manifest = createLauncherManifest(root);
copy(extension + '/target/wasm32-wasip2/release/matlab_debugger.wasm', 'extension/extension.wasm');
for (const file of ['Cargo.toml', 'Cargo.lock', 'extension.toml', 'README.md', 'src/lib.rs', 'schemas/matlab.json']) {
  copy(extension + '/' + file, 'extension/' + file);
}
for (const { path: file } of manifest.files) copy(file, 'launcher/' + file);
copy('scripts/InstallSessionLauncher.ps1', 'launcher/scripts/InstallSessionLauncher.ps1');
fs.writeFileSync(path.join(stage, 'launcher/out/launcher-deployment.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(stage);
