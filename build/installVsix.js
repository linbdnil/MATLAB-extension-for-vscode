'use strict'

const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const { parseArgs } = require('node:util')

const editors = {
    vscode: { cli: 'code', env: 'VSCODE_EXE', folder: 'Microsoft VS Code', exe: 'Code.exe' },
    cursor: { cli: 'cursor', env: 'CURSOR_EXE', folder: 'cursor', exe: 'Cursor.exe' }
}

function windowsCli (editor) {
    const programDirs = [process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs'), process.env.ProgramFiles]
    const executable = process.env[editor.env] || programDirs.filter(Boolean)
        .map(dir => path.join(dir, editor.folder, editor.exe)).find(file => fs.existsSync(file))
    if (!executable) throw new Error(`Cannot find ${editor.exe}. Set ${editor.env} to its absolute path.`)
    const directory = path.dirname(executable)
    const launcher = path.join(directory, 'bin', editor.cli + '.cmd')
    const launcherScript = fs.existsSync(launcher) ? fs.readFileSync(launcher, 'utf8') : ''
    // VS Code can place its CLI under a version-specific directory.
    const relative = launcherScript.match(/"%~dp0\.\.\\([^"]+cli\.js)"/i)?.[1] ?? 'resources/app/out/cli.js'
    const cli = path.join(directory, relative)
    if (!fs.existsSync(cli)) throw new Error('Editor CLI not found: ' + cli)
    return { executable, args: [cli], env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }
}

function main () {
    const { positionals, values } = parseArgs({
        allowPositionals: true,
        options: { 'user-data-dir': { type: 'string' }, 'extensions-dir': { type: 'string' } }
    })
    const [target, requested, ...extra] = positionals
    if (!['vscode', 'cursor', 'both'].includes(target) || extra.length > 0) {
        throw new Error('Usage: npm run install:vsix -- <vscode|cursor|both> [VSIX] [--user-data-dir DIR] [--extensions-dir DIR]')
    }
    if (target === 'both' && Object.keys(values).length > 0) {
        throw new Error('Install each editor separately when supplying isolated directories.')
    }
    const output = path.resolve(__dirname, '../dist/vsix')
    const latest = requested === undefined && fs.existsSync(output) ? fs.readdirSync(output)
        .filter(name => name.endsWith('.vsix'))
        .map(name => ({ file: path.join(output, name), built: fs.statSync(path.join(output, name)).mtimeMs }))
        .sort((a, b) => b.built - a.built)[0]?.file : undefined
    const filename = requested === undefined ? latest : path.resolve(requested)
    if (!filename || path.extname(filename).toLowerCase() !== '.vsix' ||
        !fs.existsSync(filename) || !fs.statSync(filename).isFile()) {
        throw new Error('No VSIX found. Specify an existing VSIX or run npm run package.')
    }
    console.log('Installing VSIX: ' + filename)
    const flags = Object.entries(values).flatMap(([name, value]) => ['--' + name, path.resolve(value)])
    for (const name of target === 'both' ? Object.keys(editors) : [target]) {
        const editor = editors[name]
        const cli = process.platform === 'win32' ? windowsCli(editor) : { executable: editor.cli, args: [], env: process.env }
        const result = spawnSync(cli.executable, [...cli.args, ...flags, '--install-extension', filename, '--force'],
            { stdio: 'inherit', env: cli.env })
        if (result.error) throw result.error
        if (result.status !== 0) throw new Error(`${name} installation failed (exit ${result.status ?? result.signal}).`)
    }
}

try { main() } catch (error) { console.error(error.message); process.exitCode = 1 }
