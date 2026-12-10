# ZED-5A · MATLAB TCP DAP 验证

面向 Zed **1.32.0**。开发扩展 ID 为 `matlab-dap-probe`，注册的调试适配器 ID 为 `MATLAB`。扩展用 `zed_extension_api` 0.7.0 为 `attach` 提供本机 TCP 参数，`command` 返回空值。项目自带 MATLAB 源码显示用的 fixture 与局部设置，运行实验 workspace 时关闭 LSP。

## 开始

从仓库根目录在 PowerShell 运行以下命令。若依赖已安装，可跳过 `npm.cmd ci`。

```powershell
Set-Location experiments/zed-5a
npm.cmd ci
npm.cmd start
```

1. 在 Zed 执行 **zed: install dev extension**，选择本目录下的 `adapter`。确认扩展列表同时存在 **MATLAB DAP Probe** 和原来的 **MATLAB**。Zed 会为 dev extension 构建 WASM。
2. 单独打开本目录下的 `workspace` 文件夹。打开 `fixture.m`，在第 **4** 和 **9** 行加断点。确认语言模式仍是 MATLAB。
3. 从调试面板启动 **MATLAB mock · with breakpoint IDs**。终端出现 `[session 1] ready` 后即可操作。Mock 会在启动时打印 PID、地址和 trace 文件名。

## 实机验收

| 操作 | 观察 |
|---|---|
| 首次 Attach | trace 记录 `initialize`、`attach`、`initialized`、`setBreakpoints`、`configurationDone` 的真实顺序。连接应到启动时显示的 Mock PID 和端口。Zed adapter 配置只有 TCP 地址，期望无额外 Adapter 子进程。 |
| 断点 ID 对照 | 观察第 4 行（`verified:false`）和第 9 行（`verified:true`）。结束后选择 **without breakpoint IDs** 重新 Attach，同样两行的响应只应相差 `id` 字段。记录断点面板和 gutter 有无差异。 |
| 停住、查看栈和变量 | 在 Mock 终端输入 `run`。期望停在第 9 行，`threads` 返回 `0`，`stackTrace` 返回 `worker` 和 `fixture`。在调试面板展开 Locals 或选择不同帧，期望出现 `scopes` 和 `variables`，两个帧的 `localValue` 分别为 22 和 11。如线程 0 UI 异常，重启 Mock 时加 `--thread=1` 对照。 |
| 同一 DAP Session 运行两次 | 在 Zed 点 **Continue**，观察 `continue` 和 `continued`，然后在 Mock 输入 `finish`。再次输入 `run`，确认停住并能查看变量，`mockExecution` 变为 2，trace 的 `session` 保持一致。若 GUI 无法继续，可输入 `resume` 单独验证由服务端发出的 `continued`。 |
| 单独观察 `exited` 和自然结束 | 第二次继续后输入 `exited`。观察 UI、连接，必要时再输入 `run` 看能否再次显示停住。随后输入 `terminated`，记录 Zed 追加哪个关闭请求和参数。1.32.0 源码预期是 `disconnect` 和 `terminateDebuggee:false`。 |
| 用户主动结束 | 重新 Attach，输入 `run` 后点 **Stop**。默认能力预期触发 `terminate`。结束 Mock 并用 `npm.cmd start -- --stop=disconnect` 再试一次，预期同一个按钮发 `disconnect`，且 `terminateDebuggee:true`。 |

每次启动生成一个 `dap-trace-*.jsonl`。每条 DAP 记录含时间、方向、`session`、`execution` 和完整消息，序号在 `message.seq`，响应还带 `message.request_seq`。`mock closing socket` 和 `peer sent EOF` 可区分主动关闭方。Ctrl+C 结束 Mock。

`finish` 只结束一次模拟执行并发输出事件。`exited` 单独发退出事件。`terminated` 结束 DAP Session，保持连接等待客户端的关闭请求。Mock 收到 `terminate` 或 `disconnect` 并回复后关闭该连接，继续监听下一次 Attach。MATLAB Process 和 MVM Connection 在本阶段没有实例，无法由这组实验验证。

## 定向检查

从本目录执行。

```powershell
npm.cmd test
cargo fmt --check --manifest-path adapter/Cargo.toml
cargo build --locked --target wasm32-wasip2 --manifest-path adapter/Cargo.toml
```

Node 测试使用真实 loopback socket 和标准 DAP 库，覆盖握手、断点响应、线程和栈帧、两次执行及断开。Zed 的实际注册、调试 UI、子进程与回包仍按上表实机验收。
