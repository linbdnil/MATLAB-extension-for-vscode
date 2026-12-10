use std::net::Ipv4Addr;

use zed::serde_json::{self, Value};
use zed::StartDebuggingRequestArgumentsRequest as RequestKind;
use zed_extension_api as zed;

struct MatlabDebugger;

// Zed 1.32 inherits the host working directory and its process API has no cwd.
// The manifest permits this exact bootstrap plus one workspace argument.
const DISCOVERY_BOOTSTRAP: &str = "if(!require('node:path').isAbsolute(process.env.LOCALAPPDATA||'')){console.error('MATLAB Debugger requires a local Windows user profile.');process.exit(1)}const run=(()=>{try{return require(require('node:path').join(process.env.LOCALAPPDATA,'MATLABSessionManager','launcher','MATLABSessionLauncher.cjs')).run}catch{console.error('Install the MATLAB Session Launcher with DAP support.');process.exit(1)}})();run(['--resolve-dap',process.argv[1]]);";

fn discover_endpoint(worktree: &zed::Worktree) -> Result<Value, String> {
    let output = zed::process::Command::new("node")
        .args(["-e", DISCOVERY_BOOTSTRAP, "--", &worktree.root_path()])
        .output()
        .map_err(|error| {
            if error.contains("extension manifest") || error.contains("not granted") {
                "Zed did not grant the installed MATLAB Debugger discovery command."
            } else {
                "Could not start the MATLAB DAP discovery helper. Make sure Node.js is in Zed's PATH."
            }
        })?;
    if output.status != Some(0) {
        let message = String::from_utf8_lossy(&output.stderr);
        return Err(if message.trim().is_empty() {
            "The installed MATLAB DAP discovery helper failed.".into()
        } else {
            message.trim().into()
        });
    }
    serde_json::from_slice(&output.stdout)
        .map_err(|_| "MATLAB DAP discovery returned an invalid endpoint.".into())
}

impl zed::Extension for MatlabDebugger {
    fn new() -> Self {
        Self
    }

    fn get_dap_binary(
        &mut self,
        adapter_name: String,
        config: zed::DebugTaskDefinition,
        _user_provided_debug_adapter_path: Option<String>,
        worktree: &zed::Worktree,
    ) -> Result<zed::DebugAdapterBinary, String> {
        let payload: Value = serde_json::from_str(&config.config)
            .map_err(|_| "Invalid MATLAB Attach configuration.")?;
        let request = self.dap_request_kind(adapter_name, payload.clone())?;
        let resume = match payload.get("resumePausedExecution") {
            Some(value) => value
                .as_bool()
                .ok_or("resumePausedExecution must be a boolean.")?,
            None => true,
        };
        if config.tcp_connection.is_some() || payload.get("token").is_some() {
            return Err("MATLAB Attach configures its own connection through discovery.".into());
        }
        let endpoint = discover_endpoint(worktree)?;
        let port = endpoint["port"]
            .as_u64()
            .and_then(|port| u16::try_from(port).ok())
            .filter(|port| *port != 0)
            .ok_or("MATLAB DAP discovery returned an invalid port.")?;
        let token = endpoint["token"]
            .as_str()
            .filter(|token| token.len() == 64 && token.bytes().all(|b| b.is_ascii_hexdigit()))
            .ok_or("MATLAB DAP discovery returned an invalid token.")?;

        Ok(zed::DebugAdapterBinary {
            command: None,
            arguments: vec![],
            envs: vec![],
            cwd: None,
            connection: Some(zed::TcpArguments {
                host: Ipv4Addr::LOCALHOST.to_bits(),
                port,
                timeout: None,
            }),
            request_args: zed::StartDebuggingRequestArguments {
                configuration:
                    serde_json::json!({ "token": token, "resumePausedExecution": resume })
                        .to_string(),
                request,
            },
        })
    }

    fn dap_request_kind(
        &mut self,
        adapter_name: String,
        config: Value,
    ) -> Result<RequestKind, String> {
        match (adapter_name.as_str(), config["request"].as_str()) {
            ("MATLAB", Some("attach")) => Ok(RequestKind::Attach),
            _ => Err("MATLAB Attach requires adapter MATLAB and request attach.".into()),
        }
    }
}

zed::register_extension!(MatlabDebugger);
