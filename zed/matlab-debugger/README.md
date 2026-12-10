# MATLAB Debugger for Zed

Version 0.1.0 targets local Windows workspaces on Zed 1.32.0. Install it alongside the MATLAB language extension. Use a single local workspace root, Node.js 20 or newer on Zed's PATH, a registered MATLAB session, and a standalone Language Server build with ZED-5D1 support.

## Install the Windows runtime

Deploy the Session Launcher from the prepared `launcher` payload. It installs the stable entry at `%LOCALAPPDATA%\MATLABSessionManager\launcher\MATLABSessionLauncher.cjs` and selects the verified payload through `current.json`.

```powershell
$runtime = Join-Path $env:LOCALAPPDATA 'MATLABSessionManager'
$payload = 'PATH-TO-STAGED-BUILD\launcher'
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$payload\scripts\InstallSessionLauncher.ps1" -ExtensionRoot $payload -LauncherRoot "$runtime\launcher"
```

Use a standalone LS installation containing its built `out` directory and runtime dependencies. The launcher's default entry is `%LOCALAPPDATA%\MATLABSessionManager\language-server\out\index.js`. For an LS installed elsewhere, add `--ls=<absolute installed entry path>` after the session selector. The launcher enables endpoint discovery and starts the workspace LS when Zed starts LSP. If you redeploy the Launcher from VS Code or Cursor, use a build with Launcher revision 2 or later. The revision 1 installer cannot validate the new files.

Keep the LS bundle and its dependencies together when copying an installation. With `$entry` set to the installed `out\index.js`, verify the external `chokidar` dependency before starting Zed:

```powershell
node -e "console.log(require('node:module').createRequire(process.argv[1]).resolve('chokidar'))" "$entry"
```

Check that the resolved path belongs to that LS installation.

In Zed, remove **MATLAB DAP Probe** from the profile if present. Both extensions register the same adapter ID. Use **zed: install dev extension** and select the staged `extension` directory. Keep the **MATLAB** language extension installed. Zed may rebuild the staged extension during dev installation.

Configure the existing language server in the test workspace's `.zed/settings.json`. Use the installed Node and Launcher paths and the name of your registered test session. The session selector is also allowed in UUID form, `--sessionId=<uuid>`.

```json
{
  "lsp": {
    "matlab-language-server": {
      "binary": {
        "path": "C:/path/to/node.exe",
        "arguments": [
          "C:/Users/you/AppData/Local/MATLABSessionManager/launcher/MATLABSessionLauncher.cjs",
          "--sessionName=Zed DAP Test"
        ]
      },
      "settings": { "enableExecutionCodeActions": true }
    }
  }
}
```

## Attach

Add this to `.zed/debug.json`. Put it in the existing array if the workspace already has debug tasks.

```json
[
  { "label": "MATLAB Attach", "adapter": "MATLAB", "request": "attach" }
]
```

Open a MATLAB file to start LSP. Press **F4** and choose **MATLAB Attach**. A fresh Attach discovers the matching workspace LS and connects over IPv4 loopback. It takes control of an existing MATLAB pause by default. Set `"resumePausedExecution": false` for a read-only paused Attach. The debug locator API converts existing Zed tasks into debug scenarios, so the three-field config keeps Attach explicit without introducing a separate task. [Zed debugger extensions](https://zed.dev/docs/extensions/debugger-extensions#defining-debug-locators)

Confirm single stepping from a breakpoint in a dedicated test session. To check rediscovery, leave MATLAB paused, restart the language server, and start a fresh **MATLAB Attach** from the picker. Confirm that the same pause appears and **Step Over** works. **Restart Debug Session** reuses the last resolved endpoint and can fail after an LS restart. Continue remains Upstream Blocked. [Zed issue #65410](https://github.com/zed-industries/zed/issues/65410)

## Upgrade, uninstall and roll back

- **Upgrade.** Detach, deploy the new Launcher payload with the same installer, and install the new staged debugger in the same Zed profile. If the LS changed, install the new bundle and its runtime dependencies together, update `--ls` if needed, restart LSP, and start a fresh Attach.
- **Uninstall.** Detach and uninstall **MATLAB Debugger** from Zed's Extensions view in the relevant profile. Remove its **MATLAB Attach** entry from the workspace. Keep the MATLAB language extension and the shared Session Launcher if you still use MATLAB LSP or another editor.
- **Roll back.** Reinstall the previous debugger from its staged directory or restore the previous LSP `binary` settings and remove the Attach entry. To roll back only the LS, point `--ls` at the previous complete installation. Restart LSP afterward. The shared Launcher installer selects revisions monotonically. Keep revision 2 installed when reverting the debugger or LS. If the Launcher payload itself must be reverted, deploy the vetted prior payload as a new, higher revision through the installer.

## Maintainer build

Build the component from the repository root with Rust's `wasm32-wasip2` target. Stage it alongside the existing compiled Extension `out/services/matlab/SessionDiscovery.js` and Session Launcher payload. The standalone LS is installed separately.

```powershell
cargo build --locked --release --target wasm32-wasip2 --manifest-path zed/matlab-debugger/Cargo.toml
node build/stageZedDebugger.js
```

The staged output is `dist/zed-matlab-debugger`. Keep the manifest and Cargo versions in sync. The Zed process capability matches one fixed Node bootstrap and accepts a single workspace argument. The bootstrap locates the installed Launcher through `LOCALAPPDATA` since Zed's process API inherits the host working directory. Mock adapters and diagnostics remain under `experiments/zed-5a`.
