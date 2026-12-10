use std::net::Ipv4Addr;
use zed::serde_json::{self, Value};
use zed::StartDebuggingRequestArgumentsRequest as RequestKind;
use zed_extension_api as zed;

struct MatlabDapProbe;

fn discover_endpoint(worktree: &zed::Worktree) -> Result<Value, String> {
    let script = concat!(
        include_str!("../../../../scripts/ResolveMATLABDapEndpoint.cjs"),
        "\nresolveEndpoint(process.argv[1]).then(value => process.stdout.write(JSON.stringify(value)), error => {",
        "process.stderr.write(error.message); process.exitCode = 1; });"
    );
    let output = zed::process::Command::new("node")
        .args(["-e".to_string(), script.to_string(), worktree.root_path()])
        .output()
        .map_err(|error| {
            if error.contains("was not listed in the extension manifest") {
                "The installed MATLAB DAP Probe manifest does not allow the discovery helper. Rebuild the dev extension."
            } else if error.contains("not granted by the extension host") {
                "This Zed profile does not grant the MATLAB DAP Probe permission to run Node.js."
            } else {
                "Zed could not start Node.js for MATLAB DAP discovery. Check that node is in the Zed process PATH."
            }
            .to_string()
        })?;
    if output.status != Some(0) {
        return Err(String::from_utf8_lossy(&output.stderr).into_owned());
    }
    serde_json::from_slice(&output.stdout)
        .map_err(|_| "MATLAB DAP returned an invalid endpoint.".to_string())
}

impl zed::Extension for MatlabDapProbe {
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
        let mut payload: Value = serde_json::from_str(&config.config)
            .map_err(|_| "Invalid MATLAB Attach configuration.")?;
        let request = self.dap_request_kind(adapter_name, payload.clone())?;
        let loopback = Ipv4Addr::LOCALHOST.to_bits();
        let (port, timeout) = if let Some(tcp) = config.tcp_connection {
            if tcp.host.is_some_and(|host| host != loopback) {
                return Err("The MATLAB probe only accepts IPv4 loopback (127.0.0.1).".into());
            }
            (
                tcp.port
                    .filter(|port| *port != 0)
                    .ok_or("Set tcp_connection.port to the listening mock or LS port.")?,
                tcp.timeout,
            )
        } else {
            let endpoint = discover_endpoint(worktree)?;
            let port = endpoint["port"]
                .as_u64()
                .and_then(|port| u16::try_from(port).ok())
                .filter(|port| *port != 0)
                .ok_or("MATLAB DAP discovery returned an invalid port.")?;
            let token = endpoint["token"]
                .as_str()
                .ok_or("MATLAB DAP discovery returned no token.")?;
            payload["token"] = Value::String(token.to_owned());
            if payload.get("resumePausedExecution").is_none() {
                payload["resumePausedExecution"] = Value::Bool(true);
            }
            (port, None)
        };

        Ok(zed::DebugAdapterBinary {
            command: None,
            arguments: vec![],
            envs: vec![],
            cwd: None,
            connection: Some(zed::TcpArguments {
                host: loopback,
                port,
                timeout,
            }),
            request_args: zed::StartDebuggingRequestArguments {
                configuration: payload.to_string(),
                request,
            },
        })
    }

    fn dap_request_kind(
        &mut self,
        adapter_name: String,
        config: zed::serde_json::Value,
    ) -> Result<RequestKind, String> {
        match (adapter_name.as_str(), config["request"].as_str()) {
            ("MATLAB", Some("attach")) => Ok(RequestKind::Attach),
            _ => Err("The MATLAB probe requires adapter MATLAB and request attach.".into()),
        }
    }
}

zed::register_extension!(MatlabDapProbe);
