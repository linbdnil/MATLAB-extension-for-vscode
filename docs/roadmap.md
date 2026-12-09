# MATLAB Extension and Language Server Roadmap

The two forks extend the MATLAB editor workflow with reusable MATLAB sessions and native execution in VS Code, Cursor, and standard-protocol clients such as Zed. The Extension owns its editor UI and pins the Language Server (LS) through the `server` submodule. The LS also builds independently.

## Architecture principles

- Keep editor UI separate from MATLAB communication and execution where their responsibilities differ.
- Prefer native MATLAB capabilities and standard LSP and DAP interfaces.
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
| Cursor Compatibility | Support the Extension in Cursor and VS Code with the same VSIX and shared per-user Session Launcher deployment. |
| ZED-1 | Establish the standard stdio LSP entry point for Zed. |
| ZED-2 | Reuse registered persistent MATLAB sessions through the LS external-session connection path. |
| ZED-3 | Provide a portable launcher that resolves a verified session by UUID or unique name and passes stdio through to the LS. |
| ZED-4A | Add opt-in LSP Run Selection using a validated editor snapshot. |
| ZED-4B | Add opt-in LSP Run Section using MATLAB's native section evaluation for sectioned files. |
| ZED-4C | Add opt-in LSP Run File with saved-file and MATLAB target validation before submission. |
| Developer Workflow Automation | Script dependency setup, component builds, targeted test entry points, verified VSIX packaging, and local installation for either editor. |

See the [Session Launcher](session-launcher.md), [session transport](session-transport.md), [portable LS launcher](portable-language-server.md), and [developer workflow](development.md) guides.

## Current · ZED-4D — Execution Feedback & Interrupt

Provide editor-visible execution feedback and a way to interrupt a running MATLAB command through the existing connection. Define how the client reports submission, completion, interruption, and loss of confirmation. Account for the distinction between cancelling an LSP request and interrupting MATLAB after submission, and verify behavior during disconnects and concurrent MATLAB activity.

- **ZED-4D1 — Execution Status & Error Feedback. Zed runtime validation passed.** Verified progress and cleanup for all three Run actions, input-wait status, structured errors, and one actionable notification when Run File refuses an unsaved buffer. A cached action ran three times from the same selection with independent progress. The menu remained accessible during execution, and another submission was refused. Native Run Section returned an empty `feval` result for tested R2026b runtime errors. A settled response does not establish successful execution.
- **ZED-4D2 — Explicit Interrupt. Notification fix pending Zed retest.** Zed testing confirmed that clicking back into the editor refreshed the cached Code Action menu and exposed Interrupt Session. This discovery limitation is accepted for the first version. The action remains tied to a single submitted Run and its connection generation. The LS now merges a detail-free error reply for that same Run into the existing interrupt acknowledgment. Structured errors remain visible. The acknowledgment confirms that the LS requested a session interrupt without confirming that MATLAB stopped.
- **ZED-4D3 — General MATLAB Output. Planned.** Evaluate opt-in session logs and document their attribution limits.

## Next

1. **ZED-5 — Debugger Integration.** Connect Zed's debugger workflow through DAP, reusing the existing MATLAB debugger and session lifecycle. Verify breakpoint handling, stepping, and disconnect behavior.
2. **Stable Release.** Update the README and publish the supported editor, platform, and MATLAB version matrix. Define release versioning, tags, changelogs, and artifact distribution. Run full Extension and LS regression, verify the same release VSIX in isolated VS Code and Cursor profiles, and check the documented Zed workflow with a dedicated MATLAB session. Record build provenance and any unverified combinations.
3. **Execution Service Unification (long term).** Evaluate shared execution logic for the Extension and standard-protocol clients where it can reduce duplication. Preserve each client's execution semantics and the existing MATLAB transport, debugger, and lifecycle behavior.

## Known limits and deferred work

- The documented persistent-session launcher and portable Zed setup are Windows-based. Broader platform and MATLAB-version coverage awaits release validation.
- Zed execution Code Actions are opt-in and require a connected, ready MATLAB session. Run File requires the editor buffer to match the saved file. A hard stop of the Windows launcher can leave the LS running while another process holds stdin open.
- Zed runtime validation, interrupt controls, and debugger integration remain in their respective milestones. Cross-editor execution-service consolidation is deferred until there is a concrete need.
