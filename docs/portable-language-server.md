# Portable MATLAB Language Server Launcher

Use a local Windows checkout of MATLAB Extension with its LS submodule built, or a package containing the script, compiled SessionDiscovery and built LS. This component does not install MATLAB, Node or the language server. It also works with a different built LS entry via `--ls=PATH` if that LS implements the same external-session arguments.

Start a registered Persistent Session using the existing Launcher. Configure a standard stdio client to launch Node with these arguments:

```text
node scripts/LaunchMATLABLanguageServer.cjs --sessionId=YOUR-SESSION-UUID
node scripts/LaunchMATLABLanguageServer.cjs "--sessionName=My MATLAB"
```

Names are case-sensitive and must identify one verified registration. A new live registration with the same unique name can be used on the next LS start. UUIDs use the canonical lowercase registration form. Selection failure exits before starting the LS. The registry location is the same per-user location used by the Extension.

Example Zed configuration for the MATLAB extension:

```json
{
  "languages": {
    "MATLAB": {
      "language_servers": ["matlab-language-server"],
      "formatter": "language_server"
    }
  },
  "lsp": {
    "matlab-language-server": {
      "settings": {
        "enableExecutionCodeActions": true
      },
      "binary": {
        "path": "D:/DevTools/NodeJS/node.exe",
        "arguments": [
          "D:/Dev/MATLAB-extension-for-vscode/scripts/LaunchMATLABLanguageServer.cjs",
          "--sessionName=My MATLAB"
        ]
      }
    }
  }
}
```

Place `enableExecutionCodeActions` directly under the language server's `settings` in Zed. This setting enables MATLAB Run Code Actions and their execution feedback.

You can invoke a cached Run Code Action again after the previous execution settles and MATLAB reports an idle prompt. Each invocation gets its own execution progress, and Run File revalidates the saved file and MATLAB path each time. Request a fresh action after changing or reopening the document, or after reconnecting MATLAB.

With a Language Server build that includes ZED-4D2, run a long MATLAB command, then click back into the editor or change the selection before reopening Code Actions. Zed can reuse its cached menu if you simply reopen it. Select **MATLAB: Interrupt Session** while the Run is still active. This action applies to the shared MATLAB session and may affect other work in it. The confirmation reports that the LS requested an interrupt. Check MATLAB or the original Run's progress for what happens next.

If a Chinese input method intercepts `Ctrl+.`, invoke Code Actions from the command palette or switch input methods.

The wrapper inherits the three standard streams, leaves LSP messages untouched, and propagates the LS exit code. Errors from the wrapper are sent to stderr. The LS receives the credential file path and handles authentication. Normal clients should send LSP shutdown and exit before closing their process handles. A hard Windows termination of the wrapper does not guarantee immediate child exit if another process still holds stdin open. Close the client's streams or use its process supervision rather than killing MATLAB by name.

## Validate session output in Zed

Verify that the ZED-4D3 changes are present in the standalone checkout at `D:/Dev/MATLAB-language-server`. Run `git rev-parse --show-toplevel` and `git status --short --branch` there to verify the source checkout. From that root, run `npm run compile` after [dependency setup](development.md#setup). Expect `D:/Dev/MATLAB-language-server/out/index.js`.

Check the exact bundle path passed to `--ls` before restarting the language server in Zed. From the standalone checkout in PowerShell, run `Select-String -Quiet -SimpleMatch 'enableSessionOutputLogging' -Path .\out\index.js` and expect `True`. The checkpoint bundle can execute Run actions while silently ignoring this setting.

Start a dedicated registered MATLAB test session. In the Zed example above, keep `enableExecutionCodeActions` enabled and set `lsp.matlab-language-server` to use these settings and launcher arguments. Substitute your Node executable and standalone build path.

```json
{
  "settings": {
    "enableExecutionCodeActions": true,
    "enableSessionOutputLogging": false
  },
  "binary": {
    "path": "D:/DevTools/NodeJS/node.exe",
    "arguments": [
      "D:/Dev/MATLAB-extension-for-vscode/scripts/LaunchMATLABLanguageServer.cjs",
      "--sessionName=Zed D3 Test",
      "--ls=D:/Dev/MATLAB-language-server/out/index.js"
    ]
  }
}
```

Open a MATLAB file. Run **dev: open language server logs**, select **matlab-language-server**, then choose **Server Logs** with log level **Log**. If output is missing, check the launcher arguments and configuration in **Server Info**. You can also enable **RPC Messages** before running a marker and check the received methods `text` (the existing custom MVM notification) and `window/logMessage` (the D3 mirror). Zed keeps recent entries in a rolling history. [Zed log viewer](https://zed.dev/docs/languages/python#troubleshooting) · [Zed log storage](https://github.com/zed-industries/zed/blob/main/crates/project/src/lsp_store/log_store.rs)

1. With the setting omitted or false, use **MATLAB: Run Selection** on `disp('zed-d3-disabled')`. Expect the usual execution feedback and no session output entry for that marker.
2. Set `enableSessionOutputLogging` to `true` within the same `settings` object. Run `fprintf(1,'zed-d3-stdout\n'); fprintf(2,'zed-d3-stderr\n');` in a selection. Expect the markers under `[MATLAB stdout]` and `[MATLAB stderr]` in Server Logs. Writing to stream 2 should leave the Run's structured error handling idle. Check live changes with the same LS process. If Zed restarts the process when settings change, record that behavior and verify the resulting configuration in the new process.
3. Run `fprintf(1,'%s\n',repmat('x',1,250000));` and then run `disp('zed-d3-after-burst')` once MATLAB is idle. Expect bounded batches and an explicit `Output truncated` entry if the MVM text received within a batch exceeds its limits. Verify the later marker arrives.
4. Set the option to `false` and run a new marker. Expect no new session text. Previously displayed entries remain in Zed's log history. Re-enable it and verify that another fresh marker appears.
5. End only the dedicated MATLAB test session while the LS is attached. Check for a discard notice if a batch was pending, then register a fresh session with the same unique name and use **editor: restart language server**. Expect fresh output after reconnect. The automated test checks the same-LS disconnect/reconnect boundary and ensures late text from the disconnected period stays out of the new batch.
6. Run `error('zed:d3','D1 feedback check')` and confirm the existing structured error feedback. Run `pause(30)`, refresh the Code Action menu and invoke **MATLAB: Interrupt Session** to confirm the existing acknowledgment.

The LS forwards text already visible to its MVM connection and labels the stream. Output from elsewhere in MATLAB is visible only if that connection receives it. The log has session scope and no per-Run attribution. Each batch holds up to 4,096 UTF-16 code units and 16 consecutive stream blocks, with at least 250 ms before each send. The LS reports text omitted by the batch limits and pending text discarded when logging is disabled or MATLAB disconnects.
