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

Standalone LS checkpoint: `68ff5d690b21b1cda5f1d4c3d03e871eec8b27db` on `review/zed-5a-5c`. The Extension submodule pin remains at `2653aa3f2246f8bd97b806bcf41c40e81515bf33`.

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
| D2 · Run File submitted before Attach | **Product semantics pending.** Attach can display the existing pause. Decide whether an explicit `resumePausedExecution:true` should also allow taking control of an existing MATLAB pause that never belonged to a DAP session. |

The December 10 failure was D2. The last owned session completed Terminate at 16:34:02. The 16:34:21 Run File completed every preflight step and submitted with `attached owner=false`. New DAP sessions completed Attach and read the stack and variables for the resulting pause. Step Over was refused before any MVM step command. The original Run File settled at 16:36:33 after MATLAB left the pause, following Zed's 120-second command timeout. These attempts showed no pending DAP recovery. Normal Detach and socket close share the same LS cleanup, and reattach can transfer only a Run File previously owned by a closed DAP session.

The successful December 10 D1 retest reset the socket at 16:47:23. The LS logged the session closing at pause 40 with no active DAP request and no Disconnect or Terminate request. At 16:47:50, a new session attached in the same MVM generation and replayed pause 40. Step Over carried run ownership and completed the original run at 16:48:03. A second Run File in the same attachment hit the first breakpoint at 16:48:06 and reached READY at 16:48:15.

For D1, run `node experiments/zed-5a/drop-dap-socket.cjs` from the Extension root. The loopback relay listens on port 47152 and forwards to the existing LS port 47151. In the isolated workspace, choose **MATLAB BP-4 D1 socket reset** on both Attach attempts. After the first stop, confirm `Run File submitted, attached owner=true` in the LS log, then type `drop` in the relay terminal. After the relay reports both sockets reset, reattach, Step Over to completion, and start a second Run File. Record the socket close, ownership on the next step, and the final READY prompt. If preflight hangs on a new run, record the last `begin` without a matching result.
