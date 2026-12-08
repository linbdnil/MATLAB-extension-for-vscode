# Concise features in the MATLAB extension fork

The fork runs the Concise features in the same extension host as the MATLAB language client, command window, debugger, and workspace browser. The `matlabConciseOpen.*` settings and commands carry over. The extension ID is `MathWorks.language-matlab`.

## Where to make changes

| Area | Source |
| --- | --- |
| Service construction and command registration | [`extension.ts`](../src/extension.ts) and [`services/ConciseFeatures.js`](../src/services/ConciseFeatures.js) |
| MATLAB calls and error handling | [`services/matlab/MatlabSession.js`](../src/services/matlab/MatlabSession.js) uses the existing MVM and language client |
| Ctrl+D, scope analysis, symbol API, and MCP | [`services/symbols/`](../src/services/symbols) shares one resolver across navigation, hover, help, and the API |
| Documentation and completion details | [`services/help/`](../src/services/help) attaches help to the language client's existing candidates |
| Section lookup, execution, and highlighting | [`services/sections/`](../src/services/sections) uses `SectionModel` for range lookup and keeps rendering and temporary script execution in separate directories |
| Breakpoint execution and debug hover | [`debug/`](../src/debug) contains Run to Here and debug response formatting |
| MAT-file imports, variable opening, and hover previews | [`workspacebrowser/`](../src/workspacebrowser) and the existing variable viewer command |
| Command window execution and echo | [`commandwindow/`](../src/commandwindow) |
| Color theme and MATLAB syntax refinements | [`themes/`](../themes) and [`grammars/matlab-concise.tmLanguage.json`](../grammars/matlab-concise.tmLanguage.json) |

The migrated JavaScript modules compile alongside the existing TypeScript. `src/services/ConciseFeatures.js` registers the migrated commands and owns their disposables. The root `package.json` defines the UI contributions. Keep display, source resolution, and execution in their respective modules when changing a command.

## Color theme

Select **MATLAB Concise** in the VS Code color theme picker to use the grayscale workbench palette. The custom TextMate and semantic token colors target MATLAB. Other languages inherit the VS Code Light+ token palette. The inherited rules come from the MIT-licensed [VS Code Light+ and Visual Studio Light themes](https://github.com/microsoft/vscode/tree/1.149.0/extensions/theme-defaults/themes). The copy includes token rules and has its own [license notice](../themes/base/LICENSE-vscode.txt).

The extension registers one injection into `source.matlab` for dotted calls, dash arguments, and standalone calls. The injection follows the extension's enabled state. Disable the previous standalone theme and MATLAB TextMate Overrides when using the integrated extension to avoid duplicate MATLAB rules.

## Execution and workspace settings

- `matlabConciseOpen.sections.debugging` defaults to enabled. `matlabConciseOpen.sections.executionMode` selects the temporary blank copy or MATLAB's `evaluateCode` path. Disabling section debugging routes the standard current-section and advance commands back through `ExecutionCommandProvider`.
- `matlabConciseOpen.selection.executionMode` selects temporary script or command-window execution. The temporary script path applies to one selection in a file-backed `.m` script outside an active MATLAB debug session.
- Workspace rows open in the MATLAB Variable Editor by default. Set `matlabConciseOpen.workspace.openInMatlab` to `false` to use the VS Code Variable Viewer.
- Symbol API v1 is available through `vscode.extensions.getExtension('MathWorks.language-matlab').activate()` and `matlabConciseOpen.resolveSymbol`. The **MATLAB: Copy Symbol MCP Configuration** command generates a configuration for the current extension host. Regenerate it after reloading because the bridge endpoint and token are session-specific.

Run `npm run test-concise:fast` after compiling the extension client to exercise the migrated modules. The `server` and `syntaxes` submodules use the versions pinned by the parent repository.
