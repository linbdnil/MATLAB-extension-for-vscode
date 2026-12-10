# ZED-5A–5C validation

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

MATLAB reports breakpoint state separately from writing it. A concurrent MATLAB Desktop edit can race with a DAP breakpoint change, and the protection against overwriting an existing breakpoint can refuse a placement that might relocate. A crash can leave an owned breakpoint behind if cleanup cannot run. After explicit Detach, Zed can still show the previous pause until another session is selected. Use the **+** button in the debug panel to start a new Attach.

The standalone LS candidate is based on `2653aa3f2246f8bd97b806bcf41c40e81515bf33`. This experiment leaves the extension's existing `server` pin in place. The candidate is for review and maintainer acceptance.
