# MATLAB Extension and Language Server Roadmap

The two forks extend the MATLAB editor workflow with reusable MATLAB sessions and native execution in VS Code, Cursor, and standard-protocol clients such as Zed. The Extension owns its editor UI and pins the Language Server (LS) through the `server` submodule. The LS also builds independently.

## Architecture principles

- Keep editor UI separate from MATLAB communication and execution where their responsibilities differ.
- Treat MATLAB Runtime as the authority for runtime state and MATLAB Desktop Editor as the complete native breakpoint view. Editors are peer front ends for common MATLAB workflows. Prefer native editor capabilities, standard LSP and DAP, and established MATLAB interfaces.
- Keep native MATLAB state and semantics. Detaching an editor or shutting down the language server or debug adapter should leave persistent MATLAB state intact.
- Keep the existing MVM, Faye/WebSocket transport, debugger, and session lifecycle stable.
- Add a proxy, background service, or extra MATLAB connection only when there is a demonstrated need beyond adapting to a single editor.
- Preserve existing VS Code and Cursor behavior. Reuse mature implementations and consolidate only when it solves a concrete problem.

## Completed

| Milestone | Delivered |
| --- | --- |
| Session Infrastructure | Attach to registered local MATLAB sessions through the existing transport. Support persistent Desktop and headless sessions alongside editor-managed sessions, and deploy the versioned Session Launcher per user. |
| UX-1 | Read-only session discovery and inspection. |
| UX-2 | Rename sessions and clean up stale registrations. |
| UX-3 | Add guarded graceful quit and separately confirmed force termination, with process identity checks. |
| UX-4 — Unified Session Management | **Implementation Complete / Automated Tests Passed / VS Code & Cursor Acceptance Passed.** The Session Quick Pick supports user-level Independent Session creation and shared connect, switch, and disconnect actions. All 31 targeted Windows tests passed, and the maintainer accepted the workflow in both editors. [Session Launcher](session-launcher.md) |
| Cursor Compatibility | Support the Extension in Cursor and VS Code with the same VSIX and shared per-user Session Launcher deployment. |
| ZED-1 | Establish the standard stdio LSP entry point for Zed. |
| ZED-2 | Reuse registered persistent MATLAB sessions through the LS external-session connection path. |
| ZED-3 | Provide a portable launcher that resolves a verified session by UUID or unique name and passes stdio through to the LS. |
| ZED-4A | Add opt-in LSP Run Selection using a validated editor snapshot. |
| ZED-4B | Add opt-in LSP Run Section using MATLAB's native section evaluation for sectioned files. |
| ZED-4C | Add opt-in LSP Run File with saved-file and MATLAB target validation before submission. |
| ZED-4D | Zed runtime validation passed for execution feedback, explicit interrupt, and opt-in MATLAB session output. |
| Developer Workflow Automation | Script dependency setup, component builds, targeted test entry points, verified VSIX packaging, and local installation for either editor. |

See the [Session Launcher](session-launcher.md), [session transport](session-transport.md), [portable LS launcher](portable-language-server.md), and [developer workflow](development.md) guides.

## Completed · ZED-4D — Execution Feedback, Interrupt & Session Output

Zed runtime validation passed for all three parts of ZED-4D using the existing MATLAB connection.

- **ZED-4D1 — Execution Status & Error Feedback. Zed runtime validation passed.** Verified progress and cleanup for all three Run actions, input-wait status, structured errors, and one actionable notification when Run File refuses an unsaved buffer. A cached action ran three times from the same selection with independent progress. The menu remained accessible during execution, and another submission was refused. Native Run Section returned an empty `feval` result for tested R2026b runtime errors. A settled response does not establish successful execution.
- **ZED-4D2 — Explicit Interrupt. Zed runtime validation passed.** Interrupt Session is tied to a single submitted Run and its connection generation. A detail-free error reply for that same Run is merged into the interrupt acknowledgment, and structured errors remain visible. The acknowledgment confirms that the LS requested a session interrupt without confirming that MATLAB stopped. Zed can reuse a cached Code Action menu, so click back into the editor or change the selection to refresh the actions during a Run. This discovery limitation is accepted for the first version.
- **ZED-4D3 — General MATLAB Output. Zed runtime validation passed.** Opt-in `enableSessionOutputLogging` forwards connection-visible text to Server Logs through `window/logMessage` with stdout and stderr labels. Output is session-scoped and has no Run attribution. Batches are rate-limited to one send per 250 ms and capped at 4,096 UTF-16 code units and 16 stream blocks. The LS reports omitted or discarded output. See the [standalone LS acceptance steps](portable-language-server.md#validate-session-output-in-zed).

## Next

1. **ZED-5 — Debugger Integration.** Connect Zed's debugger workflow through DAP, reusing the existing MATLAB debugger and session lifecycle. Verify breakpoint handling, stepping, and disconnect behavior.
2. **Stable Release.** Update the README and publish the supported editor, platform, and MATLAB version matrix. Define release versioning, tags, changelogs, and artifact distribution. Run full Extension and LS regression, verify the same release VSIX in isolated VS Code and Cursor profiles, and check the documented Zed workflow with a dedicated MATLAB session. Record build provenance and any unverified combinations.
3. **Execution Service Unification (long term).** Evaluate shared execution logic for the Extension and standard-protocol clients where it can reduce duplication. Preserve each client's execution semantics and the existing MATLAB transport, debugger, and lifecycle behavior.

**ZED-5A–5C / BP-1–BP-4 checkpoint.** The Zed 1.32.0 probe verified standard loopback TCP DAP. The opt-in standalone LS endpoint shares the existing MATLAB session. TCP DAP merges editor breakpoints on Attach and applies changes to mapped native breakpoints while MATLAB is idle or paused. Repeated unchanged requests preserve MATLAB-side edits, and Detach and shutdown preserve native breakpoint state. Manual testing confirmed basic Zed-to-MATLAB breakpoint synchronization, including adding an executable breakpoint before an existing one. Full ZED-5 acceptance remains open.

**BP-4 Continue — Upstream Blocked.** Zed 1.32.0 can lose the new pause in its UI when Continue quickly reaches the next breakpoint, even after the LS sends the Continue response before `stopped`. Mock C reproduced the issue twice without MATLAB, MVM, or LS. Mock A and B reached the second pause in the recorded runs. Keep the LS response ordering and the diagnostic probes. The 500 ms delay belongs only to Mock B. [Zed issue #65410](https://github.com/zed-industries/zed/issues/65410)

**BP-4 manual acceptance.** A (normal lifecycle and repeated Run File), B (paused and busy Terminate and fresh Attach), C (paused Detach and reattach with control transfer), D1 (controlled DAP socket loss during an owned run), and D2 (explicit takeover without prior DAP ownership) passed with real MATLAB and Zed. Continue remains Upstream Blocked and full ZED-5 acceptance remains open. See the [test matrix and evidence](../experiments/zed-5a/STATUS.md#bp-4--continue-and-lifecycle).

**ZED-5D1 discovery and paused restart.** On Windows, real MATLAB and Zed 1.32.0 passed automatic Attach to the workspace's existing LS, rediscovery after LS restart, and D3 recovery of a MATLAB pause that predates the new LS. Users select the MATLAB session once through the LSP launcher. Automatic Attach defaults to pause takeover unless explicitly disabled. Multi-instance conflict handling subsequently passed in 5D3. [Probe notes](../experiments/zed-5a/STATUS.md#zed-5d1--automatic-endpoint-discovery)

**ZED-5D2 formal debugger extension · installed-environment acceptance passed.** The maintainer verified MATLAB Debugger 0.1.0 with the versioned Windows Launcher revision 2. MATLAB Attach discovers the workspace LS and takes over a paused execution by default. Following an LS restart, start a fresh Attach so Zed resolves the replacement endpoint. Continue remains Upstream Blocked. [Installation and acceptance](../zed/matlab-debugger/README.md)

**ZED-5D3 · cross-editor regression passed.** The maintainer used the same candidate LS for Zed, VS Code and Cursor. Zed passed the lifecycle and multi-instance checks. VS Code and Cursor passed the Inline Debugger checks including Continue. LSP, MATLAB session connection and code execution passed in all three editors. Zed Continue remains Upstream Blocked. [Acceptance record](../experiments/zed-5a/STATUS.md#zed-5d3--cross-editor-regression)

**ZED-5D4 · Implementation Complete / Cross-editor Regression Passed / Upstream Limitation Remains.** Independent source review cleared the candidate. The integrated builds use the accepted LS pinned by the Extension's `server` gitlink. The Windows Launcher payload remains at revision 2. The integrated VSIX and Zed debugger artifacts are ready for maintainer acceptance. Zed Continue remains Upstream Blocked. [Build and acceptance record](../experiments/zed-5a/STATUS.md#zed-5d4--final-integration) · [Zed issue #65410](https://github.com/zed-industries/zed/issues/65410)

## Known limits and deferred work

- On Windows with MATLAB R2026b Update 3, Project startup and shutdown output appears in MATLAB's native Command Window or process log. The existing MVM connection receives the Project state changes and surrounding command output, but receives no text events for the lifecycle scripts. This affects direct Terminal calls and Extension Project commands on managed Desktop and Headless sessions. A fix depends on MATLAB routing lifecycle output through the existing MVM text events while preserving native prompts and execution.

- UX-4 sequences session switches using the LS disconnection notification. The Extension does not independently verify when the managed MATLAB process exits. The maintainer accepted this boundary in VS Code and Cursor.

- The documented persistent-session launcher and portable Zed setup are Windows-based. Broader platform and MATLAB-version coverage awaits release validation.
- Zed execution Code Actions are opt-in and require a connected, ready MATLAB session. Run File requires the editor buffer to match the saved file. A hard stop of the Windows launcher can leave the LS running while another process holds stdin open.
- Zed debugger integration remains in ZED-5. Cross-editor execution-service consolidation is deferred until there is a concrete need.
- Zed can pause at a MATLAB breakpoint absent from its breakpoint list. Use MATLAB Desktop Editor to inspect the complete native list. Ignore Breakpoints affects the entries mapped by the current editor session. An interrupted synchronization can leave breakpoints present or absent in MATLAB, and editors can display different lists. If a relocated write leaves the native snapshot unchanged, the adapter may be unable to confirm its landing line. If Run to Position fails, use an explicit breakpoint. Full bidirectional synchronization remains a long-term goal.
