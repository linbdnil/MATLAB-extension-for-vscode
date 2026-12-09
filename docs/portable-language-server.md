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
