use std::net::Ipv4Addr;
use zed::StartDebuggingRequestArgumentsRequest as RequestKind;
use zed_extension_api as zed;

struct MatlabDapProbe;

impl zed::Extension for MatlabDapProbe {
    fn new() -> Self {
        Self
    }

    fn get_dap_binary(
        &mut self,
        adapter_name: String,
        config: zed::DebugTaskDefinition,
        _user_provided_debug_adapter_path: Option<String>,
        _worktree: &zed::Worktree,
    ) -> Result<zed::DebugAdapterBinary, String> {
        let payload = zed::serde_json::from_str(&config.config).map_err(|err| err.to_string())?;
        let request = self.dap_request_kind(adapter_name, payload)?;
        let tcp = config
            .tcp_connection
            .ok_or("Configure a tcp_connection for the MATLAB mock endpoint.")?;
        let port = tcp
            .port
            .filter(|port| *port != 0)
            .ok_or("Set tcp_connection.port to the listening mock port.")?;
        let loopback = Ipv4Addr::LOCALHOST.to_bits();
        if tcp.host.is_some_and(|host| host != loopback) {
            return Err("The MATLAB probe only accepts IPv4 loopback (127.0.0.1).".into());
        }

        Ok(zed::DebugAdapterBinary {
            command: None,
            arguments: vec![],
            envs: vec![],
            cwd: None,
            connection: Some(zed::TcpArguments {
                host: loopback,
                port,
                timeout: tcp.timeout,
            }),
            request_args: zed::StartDebuggingRequestArguments {
                configuration: config.config,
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
