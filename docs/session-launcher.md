# Windows MATLAB Session Launcher

The MATLAB extension checks and installs the user-level launcher in the background on first activation. Run **MATLAB: Install Session Launcher** from the Command Palette to retry or repair the deployment. VS Code and Cursor use the same per-user location.

On local Windows, open **MATLAB: Manage Sessions** and choose **Create Independent Session…**. Use the configured or default MATLAB executable, or browse to an executable for this launch. You can leave the name blank and choose Desktop or Headless. After the session registers, choose **Connect Now** or **Keep Running**. Use **Install or Update Session Launcher** in the same menu to check or repair the deployment.

The manager shows the current window's connection and registered Independent Sessions. Select a session to connect, switch, disconnect, or view available management actions. Switching away from Extension Managed MATLAB asks for confirmation because the old process closes. An Independent Session continues running after disconnect. Use **MATLAB: Change MATLAB Connection** or the status bar for quick switching. **New MATLAB Session** in that menu continues to follow your MATLAB settings.

During a switch, the extension waits for the language server to report disconnection before it attempts the next connection. The extension does not independently verify when the old managed MATLAB process exits. If registration times out, MATLAB may still be starting or waiting for licensing. Rescan before starting another session.

Open PowerShell and run:

```powershell
$launcher = "$env:LOCALAPPDATA\MATLABSessionManager\launcher\LaunchMATLAB.ps1"
& $launcher -MatlabExe 'C:\Program Files\MATLAB\R2026b\bin\matlab.exe'
```

Desktop is the default. Append `-Headless` for a session without a visible MATLAB Desktop. Omit `-MatlabExe` to use the MATLAB executable on PATH, or add `-Name 'My MATLAB'` to label the session in the editor's session picker. The deployed launcher can run while the editor is closed. Open the editor later and choose the running session from the MATLAB connection menu.

For a Windows shortcut, set its target to the following command, replacing the launcher and MATLAB executable paths with the absolute paths on your machine:

```text
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "C:\Users\you\AppData\Local\MATLABSessionManager\launcher\LaunchMATLAB.ps1" -MatlabExe "C:\Program Files\MATLAB\R2026b\bin\matlab.exe"
```

Add `-Headless` to the target for a separate headless shortcut. The extension does not edit shortcuts.

## Deployment and updates

`%LOCALAPPDATA%\MATLABSessionManager\launcher` holds the fixed `LaunchMATLAB.ps1`, the `current.json` pointer and immutable payloads in `versions`. The sibling `sessions` registry retains its existing layout. **Create Independent Session** uses the fixed user-level entry. **New MATLAB Session** uses the extension's packaged launcher when `MATLAB.session.keepAlive` is enabled.

`npm run compile` inventories the launcher and complete MATLAB initialization tree in `out/launcher-deployment.json`. A deployment identifier combines the monotonic revision in `scripts/launcher-release.json` with a SHA-256 fingerprint. Increase the revision whenever those payload files change for a release, including updates to `server/matlab`. The fingerprint treats CRLF and LF as equivalent in MATLAB, PowerShell and JavaScript files. Builds with different payloads at the same revision require a new revision before they can replace each other.

Updates verify the staged files before publishing a version and atomically replacing the pointer. An older build cannot downgrade the current deployment. Repair can publish a fresh copy of the same version while keeping the old directory. Existing MATLAB processes retain their original initialization files. Old payloads are kept on disk.

Revision 2 adds the stable `MATLABSessionLauncher.cjs` entry and versioned DAP discovery helper. Use a revision 2 or newer installer to deploy or repair that payload. Removing the Zed debugger can leave the shared Launcher in place for other editors. [Zed installation and rollback](../zed/matlab-debugger/README.md#upgrade-uninstall-and-roll-back)

If a revision 1 installer reports `A newer MATLAB Launcher deployment cannot be verified` against an installed revision 2 Launcher, it cannot validate the Node file paths added to that manifest and stops before publishing any changes. Update the affected editor to an Extension build with a revision 2 or newer installer. Check the VSIX filename or hash when builds display the same Extension version. The final ZED-5D4 VSIX was verified to reuse a matching revision 2 deployment. [Verification record](../experiments/zed-5a/STATUS.md#zed-5d4--final-integration)

On Windows, access to DAP endpoint records and their Attach tokens depends on the ACL inherited under the current user's `LOCALAPPDATA` directory. The Node file mode arguments do not enforce a Windows ACL. Keep the endpoint directory under the user's profile with its inherited permissions.
