'use strict'

const { spawnSync, execFileSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { pack } = require('@vscode/vsce/out/package')
const yauzl = require(require.resolve('yauzl', { paths: [require.resolve('@vscode/vsce/package.json')] }))

const root = path.resolve(__dirname, '..')
const output = path.join(root, 'dist', 'vsix')
const entries = ['out/extension.js', 'server/out/index.js']

function verifyArchive (filename, expected) {
    return new Promise((resolve, reject) => {
        yauzl.open(filename, { lazyEntries: true }, (error, zip) => {
            if (error) return reject(error)
            zip.once('error', reject)
            const remaining = new Map(expected)
            zip.on('entry', entry => {
                const digest = remaining.get(entry.fileName)
                if (digest === undefined) return zip.readEntry()
                zip.openReadStream(entry, (error, stream) => {
                    if (error) { zip.close(); return reject(error) }
                    const hash = createHash('sha256')
                    stream.on('data', data => hash.update(data))
                    stream.once('error', error => { zip.close(); reject(error) })
                    stream.once('end', () => {
                        if (hash.digest('hex') !== digest) {
                            zip.close()
                            return reject(new Error('VSIX content differs from the build: ' + entry.fileName))
                        }
                        remaining.delete(entry.fileName)
                        zip.readEntry()
                    })
                })
            })
            zip.once('end', () => {
                if (remaining.size > 0) reject(new Error('Missing VSIX entries: ' + [...remaining.keys()].join(', ')))
                else resolve()
            })
            zip.readEntry()
        })
    })
}

async function main () {
    if (process.argv.length !== 2) throw new Error('Usage: npm run package (outputs to dist/vsix/)')
    const version = require('../package.json').version
    const revision = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
    const lsRevision = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: path.join(root, 'server'), encoding: 'utf8' }).trim()
    const build = spawnSync(process.execPath, [process.env.npm_execpath, 'run', 'compile'], { cwd: root, stdio: 'inherit' })
    if (build.error) throw build.error
    if (build.status !== 0) throw new Error('Build failed. No new VSIX was created.')

    const expected = new Map(entries.map(entry => [
        'extension/' + entry, createHash('sha256').update(fs.readFileSync(path.join(root, entry))).digest('hex')
    ]))
    const timestamp = new Date().toISOString().replace(/[-:.]/g, '')
    const filename = path.join(output, `matlab-concise-${version}-${revision}-ls${lsRevision}-${timestamp}.vsix`)
    fs.mkdirSync(output, { recursive: true })
    const partial = filename + '.partial'
    try {
        await pack({ cwd: root, packagePath: partial, useYarn: false, rewriteRelativeLinks: false })
        await verifyArchive(partial, expected)
        fs.renameSync(partial, filename)
        console.log('Verified VSIX: ' + filename)
    } finally {
        fs.rmSync(partial, { force: true })
    }
}

main().catch(error => { console.error(error.message); process.exitCode = 1 })
