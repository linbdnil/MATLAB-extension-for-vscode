# MATLAB 独立会话诊断与收敛记录

## 2026-12-09 实机结果

- HTTPS 长轮询实测捕获到 `BASE_PROMPT` 未在 Faye 客户端探针出现、已发布的 `dbstatus` 未返回，以及真实 `READY` 已到终端但上一次运行节的 `eval` 仍未结算。也观察到晚到的 `READY`，因此清理完成时没有提示符不能直接算丢失。长轮询下正常请求仍可继续完成。
- 自动协商实际选用了 WebSocket。在 00:21:22–00:27:38 的实机样本中，38 条 `eval` 全部结算，159 条 Extension `feval` 全部匹配，其中 13 条为 `dbstatus`，37 次 Section 完成执行和清理。用户随后报告过夜使用期间三类故障均未再复现。
- Transport 与故障表现有明显的实测关联，因果关系尚未严格证明，三类故障是否共享根因仍未知。短延时实验只用于定位时序，发布实现由真实 MATLAB 事件驱动提示符。

## 相对 upstream 的会话相关改动

对照 VS Code 扩展 `59eeb55` 和 LS `b2f8149`。扩展还包含既有 Concise 功能，本记录仅覆盖会话相关差异。

- 扩展负责发现和选择会话，向 LS 传递连接参数。LS 用官方 bundle 的同一个本地客户端构造器连接托管和独立 MATLAB，沿用 Faye、TLS、认证、订阅、消息分发及默认 Transport 协商。独立路径显式等待握手，断开时只关闭连接，保留 Desktop 进程。
- `MatlabCommunicationManager.js` 的修改集中在构造入口、独立会话参数、可选诊断 transport 和消息探针。独立版本的 npm Faye 客户端、调试频道别名及频道过滤补丁已移除。官方仓库原有的 npm Faye 依赖清单保持一致。
- `MVM.js` 的修改用于诊断序号关联和 detach 时结算 pending Promise。请求错误沿原接口传递，Extension 删除已完成的 pending 记录。运行节辅助请求仍有 10 秒上限，用户脚本执行没有固定时限。Stop 由原调试适配器处理，运行节只等响应并清理。
- 诊断是显式选项，关闭时跳过热路径的元数据构造和日志。HTTPS 长轮询仍可用于对照。`managedDesktop` 只影响托管进程的 Desktop 启动参数。
