# ZED-5D4-A review handoff

ZED-5D3 passed in Zed, VS Code and Cursor. Zed Continue remains Upstream Blocked. Integration and release artifacts await independent source review. [Acceptance record](STATUS.md#zed-5d3--cross-editor-regression) · [Zed issue #65410](https://github.com/zed-industries/zed/issues/65410)

## Comparison bases

- Standalone LS `session-management` at `2653aa3f2246f8bd97b806bcf41c40e81515bf33`. Reviewed candidate `b6fd037b562b97495daf9226eb12d26643a5031a`.
- Extension `concise` at `023c901ea41a45dd5c7f9e4ed6a8270def83a64e`. Review branch `review/zed-5a-5c`. The Extension's `server` gitlink still points at the LS comparison base.

## Accepted artifacts

| Artifact | SHA-256 or identity |
| --- | --- |
| Standalone LS `out/index.js`, installed Zed LS and shared VS Code/Cursor staged LS | `122fc43e268bfe8a0de81e41681487ace6f6f4c3dd5875ecb57927637b0001ed` |
| Shared VS Code/Cursor client bundle | `c12aa91b489d0e841f87cbf4106fe8f60411fa0ae170ab7a4355dd10b4fd8782` |
| Installed Zed dev extension WASM, also present in its tested staging directory | `4eab718f7f0aa899e246c25cdd1de1be783ef66b2c089aa9884c75c20ea8aff4` |
| User-level Session Launcher | `r2-054baa0c70d6baf58ff6091a046da9c7aab8e40c1cec986ee9fd2db7197dd117` |

The standalone LS source map matches all seven changed production source files at the candidate commit. The VS Code and Cursor client reused the existing local 1.3.16 artifact. Its production client source and build inputs match the earlier packaged client, and both editors used the staged Extension directory with the candidate LS overlaid. Zed's installed Rust source, schema and manifests match the review tree. Its dev installation reordered the local package block in Cargo.lock, with identical locked dependencies. The separately built Cargo release WASM has a different hash from the Zed dev-installed WASM. A final integrated VSIX and Marketplace artifacts have their own validation after review and integration.

## Production files

- Standalone LS debugger: `src/debug/BoundedDapInput.ts`, `src/debug/MatlabDebugAdaptor.ts`, `src/debug/TcpBreakpoints.ts`, `src/debug/TcpDebugServer.ts`.
- Standalone LS execution and wiring: `src/providers/lspCommands/ExecutionCodeActionProvider.ts`, `src/providers/lspCommands/RunFile.ts`, `src/server.ts`.
- Extension runtime: `scripts/LaunchMATLABLanguageServer.cjs`, `scripts/ResolveMATLABDapEndpoint.cjs`, `scripts/SessionLauncherEntry.cjs`; `zed/matlab-debugger/src/lib.rs`, `extension.toml` and `schemas/matlab.json` under that debugger directory.
- Extension deployment and build: `scripts/InstallSessionLauncher.ps1`, `scripts/launcher-release.json`, `build/createLauncherManifest.js`, `build/stageZedDebugger.js`, `.vscodeignore`, and the debugger crate's `Cargo.toml` and `Cargo.lock`.

Mock A/B/C, the D1 socket reset relay, the experimental adapter and its mock workspace are under `experiments/zed-5a`. VSIX packaging excludes experiments, the Zed extension tree and the standalone staging script. Only the versioned Launcher files and resolver enter its Windows deployment payload.

## Test inventory

- LS: `tests/debug/TcpBreakpoints.test.ts`, `tests/debug/TcpDebugServer.test.ts`, `tests/providers/lspCommands/RunFileProvider.test.ts`.
- Extension: `src/test/concise/launcherDeployment.test.js`, `experiments/zed-5a/dap-discovery.test.cjs`, `experiments/zed-5a/mock-dap.test.cjs`. The existing `src/test/concise/portableLsLauncher.test.js` also ran with the targeted Launcher checks.
- Manual: installed Zed runtime and Inline Debugger in VS Code and Cursor, including LSP, session connection, execution and lifecycle. See the [acceptance record](STATUS.md).

## Known limits

- Windows, local workspace, verified MATLAB session, one workspace root per endpoint and explicit Attach. Same-workspace ambiguity fails closed. After LS restart, open a fresh Attach to discover its new endpoint.
- Zed Continue can lose the new pause. VS Code and Cursor Continue passed. Full native breakpoint visibility remains in MATLAB Desktop. Zed mirrors mapped breakpoints within its protocol support. Native relocation can change the actual line. Ignore Breakpoints affects mapped entries, and an explicit breakpoint is the fallback for Run to Position.
- The LS runtime must include external dependencies such as `chokidar`. The Launcher revision is monotonic. Follow the [installation and rollback guide](../../zed/matlab-debugger/README.md).
