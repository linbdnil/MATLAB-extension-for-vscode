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

The wrapper inherits the three standard streams, leaves LSP messages untouched, and propagates the LS exit code. Errors from the wrapper are sent to stderr. The LS receives the credential file path and handles authentication. Normal clients should send LSP shutdown and exit before closing their process handles. A hard Windows termination of the wrapper does not guarantee immediate child exit if another process still holds stdin open. Close the client's streams or use its process supervision rather than killing MATLAB by name.
