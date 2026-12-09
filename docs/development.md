# Developer workflow

Develop LS features in the standalone checkout at `D:/Dev/MATLAB-language-server`. Run targeted LS tests and builds there, and use its `out/index.js` for Zed runtime validation. The Extension checkout contains the VS Code/Cursor client and the `server` and `syntaxes` submodules. Its `server` Git link pins a validated LS checkpoint for integration and release builds.

Synchronize through Git. Commit LS changes in the standalone repository and update the Extension's submodule reference after validation. Before providing runtime acceptance steps, verify the source checkout and revision (including any uncommitted changes), the absolute path of the built artifact, and the path the editor actually loads. For Zed, check the effective launcher arguments in **Server Info**, including `--ls`, and restart the language server after rebuilding.

## Setup

Use Git, Node.js 20 or newer with npm, and install VS Code and/or Cursor for local installation. This guide uses Windows PowerShell. In the Extension root, run:

```powershell
git submodule update --init --recursive
npm run project-install-clean
```

The locked install covers the Extension, the pinned LS, and the LS licensing GUI. Run it again to synchronize dependencies after changing checkouts or lockfiles. `npm run project-install` uses `npm install` in those same directories, which can update lockfile resolution. For a standalone LS checkout, run the same npm dependency command there. The project's `.npmrc` disables automatic npm lifecycle hooks, so invoke the relevant scripts explicitly.

## Commands

| Run from | Command | What it does |
| --- | --- | --- |
| Extension | `npm run compile:extension` | Compile Extension TypeScript, copy webview resources, build webviews, and create the Launcher manifest from the initialized submodules. |
| Standalone LS | `npm run compile` | Build the LS bundle and licensing GUI into the standalone checkout's `out/`. |
| Extension | `npm run compile` | Build the Extension and its pinned LS once. |
| Either root | `npm run lint` | Lint the full `src` tree. For targeted lint use `node node_modules/eslint/bin/eslint.js src/path/to/file.ts`. |
| Standalone LS | `npm test` | Run the full LS Mocha suite from TypeScript. Use `npm test -- --grep "pattern"` for a targeted group. Use `npm run test-compile -- --noEmit` for the separate type check. |
| Extension | `npm run test-unit:fast` | Run the compiled Extension unit suite. Run `compile:extension` first. |
| Extension | `npm run test-concise:fast` | Run all compiled Concise tests. Run `compile:extension` first. For a single compiled test, use `node --test out/test/concise/<name>.test.js`. |
| Extension | `npm test` | Build, copy test fixtures/config, and run the unit, Concise, smoke, Workspace Browser, Variable Viewer and UI suites. Run lint separately. |
| Extension | `npm run package` | Build both components once and produce a verified VSIX. |
| Extension | `npm run install:vsix -- vscode` / `cursor` / `both` | Install the most recently written VSIX in `dist/vsix/`. Optionally supply a VSIX path after the target. |

The full Extension suite uses the existing test runners, which can download VS Code test builds and start test MATLAB processes. Set `$env:MATLAB_PATH = 'C:/Program Files/MATLAB/R2026b'` to the intended local test installation before running it. Use a test environment disconnected from research sessions. Once build and fixture setup are done, `npm run test:fast` reruns the same suite without rebuilding. For an individual integration suite use `npm run test-setup` followed by its existing `test-smoke:fast`, `test-ui:fast`, `test-wsb:fast` or `test-vv:fast` script.

## Package and install

From the Extension root, `npm run package` explicitly runs `compile` before archiving. It checks the actual VSIX entry hashes for `out/extension.js` and `server/out/index.js` against the files just built, then publishes the verified file in the local output directory. The filename includes the manifest version, both Git short hashes and a UTC timestamp. The hashes identify the checked-out commits, so build from clean checkouts for release provenance. A failed build leaves previous VSIX files in place and creates no new installable VSIX. Packaging leaves dependencies, versions, Git refs and installed extensions alone.

VS Code and Cursor use the same VSIX. Installation runs the editor CLI with `--force` to replace an existing extension with the same ID and version. It does not shut down the editor. A running window may need a reload to pick up the installed build. An explicit file path is preferred when several builds exist:

```powershell
npm run install:vsix -- vscode "D:/path/to/package.vsix"
npm run install:vsix -- both
$test = Join-Path ([IO.Path]::GetTempPath()) 'matlab-vscode-install-check'
npm run install:vsix -- vscode --user-data-dir "$test/profile" --extensions-dir "$test/extensions"
```

Use the same isolation flags with `cursor` and separate directories. For nonstandard Windows installs, set `VSCODE_EXE` or `CURSOR_EXE` to the editor executable's absolute path. On other platforms, the script uses `code` or `cursor` on PATH.

## Changing the pinned LS

Commit the LS change in the standalone repository. Make the commit available from the LS fork before sharing an Extension revision that references it. In the Extension repository:

```powershell
$lsCommit = 'PASTE_LS_COMMIT_HERE'
git -C server fetch origin
git -C server checkout --detach $lsCommit
git add server
```

For a local-only LS checkpoint, fetch from the standalone repository with `git -C server fetch D:/Dev/MATLAB-language-server $lsCommit` and check out `FETCH_HEAD` before staging. Use `git ls-tree HEAD server` and `git -C server rev-parse HEAD` to compare the committed pin with the current checkout. Building reads the current submodule checkout. The packager never fetches or checks out an LS revision.

## Verification levels

1. Daily development: compile the changed component, run its targeted lint and tests, and run the Concise or Extension unit suite when the change spans their boundary.
2. Release candidate: check clean Extension and submodule checkouts, run the LS and Extension full tests and lint, package once, then install the same artifact into isolated VS Code and Cursor profiles. Run relevant integration checks with dedicated MATLAB sessions. Existing automated suites remain the shared test entry points. Prior ad hoc editor scripts are not a release dependency.
3. Check before distributing: record both commits, the VSIX SHA-256, and any untested editor/MATLAB combinations. Promote or distribute the artifact already verified by the isolated installs.

## Troubleshooting

- A missing LS or Launcher source file usually means a submodule is uninitialized. Run the setup command from the Extension root.
- Missing `webpack`, `tsc`, or licensing GUI build dependencies point to incomplete setup. Run the locked dependency command explicitly. The packager never installs dependencies or prunes the LS checkout.
- Repository-wide lint can report existing diagnostics. In a checkout with missing GUI lint plugins, install the LS GUI development dependencies through the setup command. Use targeted lint during development and review baseline failures separately before a release.
- The fork can display the same version as the Marketplace extension. Prefer the verified VSIX path and check the actual package or bundle hashes when determining which build an editor uses.
