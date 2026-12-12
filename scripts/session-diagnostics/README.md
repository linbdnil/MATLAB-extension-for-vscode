# MATLAB 会话对照实验

## Section 执行与调试维护记录

`blankCopy` 是默认模式，每次执行创建独立的随机脚本副本。VS Code 在源文本与执行快照一致时映射回原文件，MATLAB Desktop Editor 显示实际执行的临时文件。

运行 Section 时，`mfilename` 和 `mfilename('fullpath')` 可能指向 MATLAB helper 或临时脚本副本。MATLAB Desktop 原生 Run Section 在已保存和未保存的缓冲区中也观察到了这一行为。若代码基于该路径写入文件，输出可能落在临时目录。

`evaluateCode` 为可选模式。在已验证的 R2026b 场景中，其异常断点行为与 MATLAB Desktop 原生 Run Section 一致。执行器可能捕获并打印异常，`dbstop if error` 因此可能跳过实际出错位置。`blankCopy` 保留按脚本名执行时的 `dbstop if error` 行为。

blank-copy 在执行结束并退出调试后，关闭 MATLAB Editor 中与本次副本路径匹配且无未保存修改的文档，再清理 runner 自有脚本和空目录。已保存的副本修改、额外文件和子目录都会保留。断连、仍在调试或无法确认 Editor 已关闭时，保留副本。

blank-copy 通过 MATLAB 同步断点。若尚无 VS Code 调试会话，`MATLAB.startDebuggerAutomatically` 决定是否在 MATLAB 实际暂停后自动接管。关闭该设置时仍可在 MATLAB 中暂停，并可手动启动 VS Code 调试器。测试前可检查是否已有 VS Code 调试会话，以便区分复用和自动启动。

安全关闭临时文档及按需启动调试器已通过 33 项定向测试、Extension 编译，以及维护者的 VS Code 和 Cursor 实机验收。

## 会话对照实验设置

用同一个 VSIX、同一个 VS Code 或 Cursor、同一 MATLAB release 和同一工作区。使用临时会话，避免串口、仪器、用户脚本和其他 IDE 同时附着。各组使用相同的运行节设置和窗口布局。建议关闭图形预热，避免托管组额外执行一条 MATLAB 命令。

```jsonc
{
  "MATLAB.matlabConnectionTiming": "onDemand",
  "MATLAB.prewarmGraphics": false,
  "matlabConciseOpen.sections.debugging": true,
  "matlabConciseOpen.sections.executionMode": "blankCopy",
  "matlabConciseOpen.sessionDiagnostics.enabled": true,
  "matlabConciseOpen.sessionDiagnostics.managedDesktop": false,
  "matlabConciseOpen.sessionDiagnostics.transport": "default",
  "matlabConciseOpen.sessionDiagnostics.handshake": "default"
}
```

独立 Desktop 默认由官方 Faye 客户端自动协商 transport，并显式等待握手。`long-polling` 只在诊断开启并显式选择时才会限制协商。终端提示符由 MATLAB 的真实事件驱动。

更换组别后重载 IDE 窗口。托管组选择 `New MATLAB Session`。独立组用 `scripts/LaunchMATLAB.ps1` 启动临时 Desktop，连接时选择该 PID。改 transport 或握手策略时，尽量在同一独立 PID 上断开再重连，保持 MATLAB 初始化环境一致。

开始前在「输出 → MATLAB Language Server」确认最后一个 LS 进程的 `[Session Diagnostics]` 显示 `source: "cli"` 和 `enabled: true`。连接后执行一次普通命令及一次带断点的节。看到 `faye.prompt.receive`、带 `wireSeq` 的 `terminal.prompt.apply`，以及同一条 `dbstatus` 的 `ipcId → wireId`、发布确认和响应后，再开始重复试验。

## 最小复现

1. 打开 `SectionSessionProbe.m`，在标注的赋值行放一个断点。MATLAB 命令行出现 `>>` 后执行第一节。命中断点后用 Continue，确认 `SECTION_DEBUG_DONE 42`。
2. 执行第二节，确认 `SECTION_PROMPT_DONE`。如果 `>>` 缺失，先保留现场和日志，再按回车。记录是否按过回车以及 Desktop 当时显示的提示符。
3. 交替执行两节，直到复现或完成十轮。若出现断点查询超时，保存提示和日志，然后直接重试一次。记录重试是否成功。
4. 同一组可再做一次启动窗口对照。一轮在 IDE 刚可运行节时启动，另一轮先等提示符事件订阅确认及首个 `READY`。此项保留真实订阅机制，只改变触发时机。

## 对照组

| 组 | 所有权和 Desktop | Transport 设置 | 握手设置 | 对照用途 |
| --- | --- | --- | --- | --- |
| A | 托管，无 Desktop | `long-polling` | `explicit` | 同 B 比较 Desktop |
| B | 托管，有 Desktop，设置 `managedDesktop: true` | `long-polling` | `explicit` | 同 C 比较托管启动路径和独立启动路径 |
| C | 独立，有 Desktop | `long-polling` | `explicit` | 长轮询对照 |
| D | 与 C 同一独立 PID | `auto` | `explicit` | 同 C 比较实际 transport |
| E | 与 C 同一独立 PID | `long-polling` | `lazy` | 同 C 比较握手时序 |
| F | 独立，有 Desktop，用 `-Initializer official` 启动 | `long-polling` | `explicit` | 同 C 比较 MATLAB 初始化，或与 B 比较托管启动和独立启动 |

看 `faye.connect.send` 确认实际 transport。若 D 仍选择 `long-polling`，该轮没有形成 WebSocket 对照。可补一轮托管、无 Desktop、`default` transport 和 `default` handshake，核对官方默认组合。

### 同一 PID 的 Transport 最小对照

1. 启动一个独立 Desktop，记住 PID。诊断打开，`handshake` 在两轮都用 `explicit`。先设置 `transport: "long-polling"`，重载窗口并连接该 PID。
2. 确认 `faye.connect.send` 显示 `long-polling`。在同一文件运行一次普通节和一次带断点节，随后重复容易触发问题的那一节。保持断点、代码和执行顺序一致。
3. 用状态栏断开 IDE 的 MATLAB 连接，保留 Desktop。把 `transport` 改为 `auto`，重载窗口并连接原 PID，仅重复同一套操作。只有日志实际显示 `websocket`，这两轮才是长轮询与 WebSocket 的对照。

托管 Desktop 仍可在单独一轮用 `managedDesktop: true` 并选择 `New MATLAB Session`，其所有权由 LS 管理。

B 和 C 使用各自的初始化入口，两组差异不能单独归因于进程所有权。F 仍由独立启动器启动，改用官方 `initmatlabls`，发布注册信息前同步清除官方退出计时器。用两个新进程比较 C 和 F，保持其他启动参数和 IDE 设置一致。F 中确认 Desktop 显示 `Session diagnostics: official MATLAB initialization`，如出现 `Initialization errored`，该轮作废。

```powershell
.\scripts\LaunchMATLAB.ps1 -Name 'Probe C' -Initializer register
.\scripts\LaunchMATLAB.ps1 -Name 'Probe F' -Initializer official
```

B 和 F 都使用官方初始化，比较时仍须记录进程所有权带来的必要差异，包括退出计时器的清理时机、启动环境和启动参数。每次只附着本轮测试的 PID。

## 读取日志

在「输出 → MATLAB Language Server」复制故障前后 `[Session Trace]` 和 `[Run Section]` 各约 20 行。保留 `ls.session`、`faye.connect.send`、`ls.mvm.state` 和最早的订阅确认。LS 文件日志使用启动时打印的 `Log Directory` 下的 `languageServerLog.txt`。该文件只含 LS 侧，完整链路看 IDE 输出。

- 提示符按 `wireSeq` 串联。`faye.prompt.receive` 中的 `seq` 是对应的 `wireSeq`。依次找 `mvm.prompt.dispatch`、`ls.prompt.notify`、`extension.prompt.receive`、`terminal.prompt.apply`。终端应用的均为真实 MATLAB 通知。
- `feval` 先找 `extension.feval.send` 的 `operation: "dbstatus"`。沿 `ipcId` 找 `ls.feval.request` 和 `faye.publish`，再沿后者的 `wireId` 找 `faye.publish.ack`、`faye.response.receive` 和 `mvm.response.match`。最后沿 `ipcId` 找 `ls.feval.reply`、`extension.feval.match`。发布确认只表示 Bayeux 接受了发布，函数是否返回看响应和匹配。
- 临时节脚本找 `extension.eval.send` 的 `origin: "section"`，终端手动命令对应 `origin: "terminal"`。沿 `ipcId → wireId → ipcId` 查同一套发布确认、`eval.response`、LS 匹配和 IPC 回包，最后看 `extension.eval.settle`。`READY` 可以独立到达，无权结算这个 Promise。
- `/meta/connect` 按 `metaId` 对齐 `faye.connect.send/reply/retry`。`faye.http.send/result` 通过 `httpId` 连起实际 HTTP 发包、响应头、解码结果和时长；`faye.transport.batch` 用 `httpId` 关联已解码的 HTTP 批次，用 `batchId` 和批内 `index` 关联逐条 `faye.*.receive`。下一轮 `faye.connect.send` 带 `previousMetaId` 和 `sinceReplyMs`。一个应用响应也可能在普通 POST 批次中到达，可通过其 `batchId` 核对。
- 日志不输出 API Key、认证头、URL、证书路径、命令参数、函数结果、原始报文或服务端错误详情。分享时可只贴上述日志行。

`faye.transport.batch` 位于 JSON 已解析、逐条分发之前。HTTPS 请求错误或解析失败会在更前面的 HTTP 日志里出现；WebSocket 解析失败记录为 `faye.transport.decode-error`。`faye.prompt.receive` 位于 Faye 客户端收到单条消息后、incoming 扩展和频道分发之前。若 incoming 扩展返回空值，记录 `faye.incoming.filtered`。探针无法观察 TLS 解码前的字节，或证明 MATLAB 已经发送某个缺失事件。

诊断默认关闭。验完后，把 `enabled` 设为 `false` 并重载。关闭后仍使用自动协商，并保留运行节辅助请求超时。

## Pending 请求修复

- Extension 收到 `feval` 或断点请求的响应后删除对应 pending 记录。重复响应无法再次匹配同一请求。
- LS detach 会拒绝已登记的 pending Promise，再由原有的响应和断联处理通知调用方。运行节的辅助超时仍只停止本地等待。

这两项是独立的请求清理修复。发布时的 Transport 实测与 upstream 差异记录见 [开发记录](../../docs/session-transport.md)。
