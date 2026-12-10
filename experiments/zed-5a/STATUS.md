# ZED-5 validation

## ZED-5A · Standard DAP feasibility

Zed 1.32.0 loaded the experimental `MATLAB` debugger and the MATLAB language extension together. The debugger used `zed_extension_api` 0.7.0 to connect directly to the loopback Mock DAP server. Zed did not launch an adapter child process.

- Zed sent `initialize`, then `attach`. After the Attach response and `initialized`, it sent `setBreakpoints`, `configurationDone`, and `threads`.
- Breakpoint IDs allowed the gutter to distinguish verified and unverified breakpoints. The fixture used thread 0 and showed both stack frames and their local variables.
- One DAP session handled three independent runs. An `exited` event alone did not close the session. On `terminated`, Zed sent `disconnect` with `terminateDebuggee:false`. Explicit Detach also sent that request. Stop sent `terminate` with `restart:false`.
- The WASM build and two targeted Mock tests passed. The [experiment README](README.md) describes how to reproduce the checks.

## ZED-5B · Shared debugger integration

The standalone language server provides an opt-in loopback TCP DAP endpoint using the existing MVM and MATLAB session. The stdio server reads `MATLAB_LS_DAP_PORT` and `MATLAB_LS_DAP_TOKEN`. Attach requires the matching token. The Run File code action still runs over LSP, and the existing inline debugger remains the default for VS Code and Cursor.

Isolated Zed 1.32.0 and MATLAB R2026b passed two natural Run File completions in one attachment. Both source frames and local values were visible, and Step Over advanced to the next executable line. Inserting a line before the breakpoint and saving moved the actual MATLAB stop from line 9 to line 10.

One Run stayed paused after Detach. An explicit `resumePausedExecution:true` attach restored the pause, and Stop ended the Run while the MATLAB process stayed live. A separate protocol probe covered the same flow and confirmed that Stop did not produce a duplicate detail-free Run File error.

## ZED-5C · Lifecycle and compatibility

- Zed restarted the LS and reconnected to the same dedicated MATLAB process. When MATLAB was interrupted while paused, the final candidate let Zed acknowledge `terminated` with `disconnect`. Zed cleared the active line and marked the session ended.
- The shared legacy Node IPC path was exercised against MATLAB R2026b with TCP DAP disabled. Tagged replies, debugger state, a verified breakpoint, thread 0, two stack frames, local variables, Continue, and natural termination were observed. Separate VS Code and Cursor GUI passes remain pending.
- The six targeted standalone LS suites passed 56 tests, including stale requests, a hung stack read, unexpected client loss, and late Stop completion during a MATLAB disconnect. TypeScript, focused lint, and the standalone bundle build passed. The bundle reported seven dependency warnings.

At the ZED-5C checkpoint, MATLAB reported breakpoint state separately from writing it. A concurrent MATLAB Desktop edit could race with a DAP breakpoint change, the relocation guard could refuse a placement, and a crash could leave an owned breakpoint behind if cleanup could not run. After explicit Detach, Zed could still show the previous pause until another session was selected. The **+** button in the debug panel starts a new Attach.

The standalone LS candidate is based on `2653aa3f2246f8bd97b806bcf41c40e81515bf33`. This experiment leaves the extension's existing `server` pin in place. The candidate is for review and maintainer acceptance.

## BP-1–BP-4 checkpoint

Final standalone LS checkpoint for this phase: `d541ab6ee375d81a5d144f03c50904cf1da8a3d2` on `review/zed-5a-5c`. The Extension submodule pin remains at `2653aa3f2246f8bd97b806bcf41c40e81515bf33`.

BP-1–BP-3 replaced the TCP adapter's conditional ownership markers with shared native breakpoints. BP-2 captured Zed's effective breakpoint lists and informed the mapping rules. Manual testing confirmed basic Zed-to-MATLAB synchronization and adding an executable breakpoint before an existing one after the BP-4 fix. The adapter reports MATLAB's resolved line when it can confirm the landing location. Full ZED-5 acceptance remains open.

## BP-4 · Continue and lifecycle

**Continue — Upstream Blocked.** On Zed 1.32.0, real MATLAB reached the next breakpoint and the LS sent the Continue success response before the new `stopped` event. Zed requested `threads` but did not request the new `stackTrace`. The UI could retain the old source line and show running controls while MATLAB was paused. [Zed issue #65410](https://github.com/zed-industries/zed/issues/65410)

| Mock mode | Observed result |
| --- | --- |
| A · `immediate` | The second `stopped` followed the Continue response by 1 ms. Zed requested the new stack and received line 9. |
| B · `delayed` | The same event followed the response by 511 ms in the recorded run, with a configured 500 ms delay. Zed requested the new stack and received line 9. |
| C · `coalesced` | The Mock released the response and new `stopped` together, in that order. Both attachments reproduced the failure. Zed requested `threads` and made no new `stackTrace` request. |

C isolates the same failure from MATLAB, MVM, and the language server. The LS keeps its TCP Continue response ordering. The Mock modes and their tests remain available in [mock-dap.cjs](mock-dap.cjs) and [mock-dap.test.cjs](mock-dap.test.cjs). The 500 ms delay is diagnostic only.

### Manual acceptance

Use a dedicated MATLAB test session and record the Zed version, loaded standalone LS bundle, and run time. Use Step Over to reach natural completion while Continue remains blocked.

| Check | Latest result |
| --- | --- |
| A · Normal debug lifecycle | **Passed.** Includes Step Over through natural completion and repeated Run File in one attachment. Continue is tracked separately above. |
| B · Explicit termination | **Passed.** Paused and busy Terminate worked, followed by fresh Attach. |
| C · Paused Detach and reattach | **Passed.** `resumePausedExecution:true` restored the existing pause and transferred control within the same LS/MVM connection. |
| D1 · Unexpected socket loss during an owned Run File | **Passed.** A controlled TCP reset preserved the MATLAB pause and the LS/MVM connection. A new Attach took control and both the recovered Run File and a second run completed. |
| D2 · Run File submitted before Attach | **Passed.** With no prior DAP owner, explicit Attach recovered the pause, two Step Over requests advanced, and paused Terminate ended the run while MATLAB stayed running. Continue remains subject to the upstream issue above. |

Before the D2 change, the December 10 Run File at 16:34:21 completed preflight and submitted with `attached owner=false`. New DAP sessions read the stack and variables, and the LS refused Step Over before sending any MVM step command. The original Run File settled at 16:36:33 after MATLAB left the pause, following Zed's 120-second command timeout. These attempts showed no pending DAP recovery.

In the successful December 10 D2 retest, Run File submitted with `attached owner=false` at 17:00:37 and stopped at line 2. After explicit Attach, Step Over reached lines 3 and 9. At 17:01:12, paused Terminate sent `dbquit` with no Run File ownership, MATLAB reported READY, and the run and DAP session ended. The D2 checkpoint also passed 34 targeted TCP DAP tests.

The successful December 10 D1 retest reset the socket at 16:47:23. The LS logged the session closing at pause 40 with no active DAP request and no Disconnect or Terminate request. At 16:47:50, a new session attached in the same MVM generation and replayed pause 40. Step Over carried run ownership and completed the original run at 16:48:03. A second Run File in the same attachment hit the first breakpoint at 16:48:06 and reached READY at 16:48:15.

For D1, run `node experiments/zed-5a/drop-dap-socket.cjs` from the Extension root. The loopback relay listens on port 47152 and forwards to the existing LS port 47151. In the isolated workspace, choose **MATLAB BP-4 D1 socket reset** on both Attach attempts. After the first stop, confirm `Run File submitted, attached owner=true` in the LS log, then type `drop` in the relay terminal. After the relay reports both sockets reset, reattach, Step Over to completion, and start a second Run File. Record the socket close, ownership on the next step, and the final READY prompt. If preflight hangs on a new run, record the last `begin` without a matching result.

## ZED-5D1 · Automatic endpoint discovery

The Windows probe adds `--dap-discovery` to the existing stdio launcher. It reuses the verified MATLAB Session selection and generates a distinct DAP token for each LS. The LS binds an OS-assigned IPv4 loopback port after it receives a single local workspace in LSP initialize. It reports the workspace URI and port to the launcher via child IPC. The launcher publishes the token, endpoint, canonical workspace, LS PID, and process start time in a versioned record under `%LOCALAPPDATA%\MATLABSessionManager\dap-endpoints`. Records inherit the per-user directory permissions. Normal shutdown removes the instance record. Discovery ignores records whose LS process is gone or whose PID has been reused.

Zed 1.32.0 passes the worktree to `get_dap_binary`. The extension uses its root path and a short-lived Node helper to read the user-local records outside the WASM work directory. The helper requires exactly one live workspace match and does not connect to MATLAB or start an LS. An Attach configuration with adapter `MATLAB` and no `tcp_connection` uses discovery. Pause takeover defaults to `true`; an explicit `resumePausedExecution:false` remains available. Existing explicit TCP configurations still work. The token stays out of project settings and LS traces. Zed's raw DAP RPC view can show Attach arguments and should be treated as sensitive.

TypeScript, the targeted TCP DAP suite, the WASM build, and resolver tests passed. A two-process LS smoke check verified different loopback ports and IPC shutdown notifications without MATLAB. In isolated Zed, the same discovery configuration established a connection to a replacement LS on a new port.

Zed's **Restart Debug Session** reuses the resolved adapter configuration and can retain a stale endpoint. Start a fresh **MATLAB Attach (discovery)** from the debug picker to resolve the current endpoint. Before D3, a fresh Attach could reach the replacement LS and still fail during initial breakpoint setup because the new LS had no recorded pause.

The repeat trial at 18:06 confirmed that a fresh Attach can still fail after reaching the newly discovered endpoint. MATLAB stopped before the replacement LS started. The resolver selected the replacement endpoint and Zed established TCP, then initial breakpoint setup was rejected. Changing the profile label is unnecessary for a fresh lookup and does not recover a pause that predates the LS.

**D3 paused restart recovery passed with real MATLAB and Zed 1.32.0.** The same discovery configuration attached to the replacement LS, restored the existing pause, stepped, terminated the paused execution, and ran the file again. During connection initialization, an idle MATLAB DEBUG prompt triggers a read-only `dbstack` query. A confirmed pause enters the regular Pause Sequence and Attach replay path. A newer native debug event or connection change invalidates the earlier query.

The final 5D1 standalone LS checkpoint is `b6fd037b562b97495daf9226eb12d26643a5031a`. The 40 TCP DAP tests and three discovery tests are retained. The discovery tests cover live workspace matching, stale PID identity, rediscovery and ambiguity. Real Zed testing of multiple live candidates is deferred to 5D3. Continue remains Upstream Blocked.

## ZED-5D2 · Formal installation

The maintainer passed manual acceptance in the installed Windows environment using MATLAB Debugger 0.1.0, Launcher revision 2, and the standalone LS checkpoint above. The formal extension discovers the workspace's existing LS and takes over a paused MATLAB execution by default. The release WASM built successfully and the 10 targeted Launcher deployment, discovery and portable launcher tests passed. Mock A/B/C and the D1 socket-reset tool remain separate from the formal runtime. Continue remains Upstream Blocked. [Installation guide](../../zed/matlab-debugger/README.md)

## ZED-5D3 · Cross-editor regression

Pending manual acceptance. Use LS `b6fd037b562b97495daf9226eb12d26643a5031a`. The SHA-256 of the candidate `out/index.js` is `122FC43E268BFE8A0DE81E41681487ACE6F6F4C3DD5875ECB57927637B0001ED`. In Zed check the installed `--ls` path in **Server Info**. For VS Code and Cursor, point both isolated editor profiles at the same staged Extension directory using `--extensionDevelopmentPath`. The Inline Debugger resolves `server/out/index.js` under that directory. Check that bundle hash before opening the editors. The staging directory is a test build and the repository submodule pin remains the release integration reference.

Reuse the two-function `fixture.m` and one dedicated registered MATLAB test session sequentially across editors. Disconnect before moving to the next editor. Use a second dedicated test session only if needed to keep both LS instances live for the ambiguity check.

| Editors | Manual checks |
| --- | --- |
| All three | Select the dedicated session through the normal connection path. Check completion or Go to Definition, run a selection, a section and the saved file, and confirm MATLAB output. |
| Zed | Use the formal installed debugger and fresh **MATLAB Attach**. Set breakpoints, check the stack and variables, step, terminate, and run again. Detach while paused and reattach to take control. Repeat with an LS restart while MATLAB is paused. Continue remains Upstream Blocked. |
| Zed multi-instance | With two live LS endpoints for distinct workspace roots, verify each Attach selects its own endpoint. Then use two isolated Zed profiles on the same test root and verify a fresh Attach reports multiple matching LS instances. Close the extra LS and retry successfully. |
| VS Code and Cursor | Use the original Inline Debugger. In `fixture.m`, set breakpoints on the call to `worker` and its assignment to `result`. Continue from the first to the second, inspect frames and `localValue`, and stop while paused. Repeat with Step In, Step Over and Step Out, then confirm another run is possible. |

Record the editor and MATLAB versions, the checked LS hash, and pass/fail/blocked per row. Retain the existing isolated D1 procedure for a forced socket-reset retest if needed. [Zed issue #65410](https://github.com/zed-industries/zed/issues/65410)
