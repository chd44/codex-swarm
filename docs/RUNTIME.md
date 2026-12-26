# Runtime isolation / 本机运行隔离 · v2.3.3

Keep the original installation and project history when upgrading. A release ZIP and a Git checkout use different runtime channels. An entry in history is not a guarantee that a different version can resume it. [Installation](../README.md#quick-start) · [中断恢复](DEMOS.md#restart)

开发目录默认使用 development。只有显式以 scripts/package_release.py 的 --release-channel 选项构建的发布包标记为 release。CODEX_SWARM_TEST=1 将任一入口限制到 test。三者的运行目录和聊天绑定分别位于项目 work/codex-swarm 下的同名隐藏子目录。旧根目录可查历史，不自动重绑或迁移。

启动器按通道及源码摘要选择 CODEX_HOME/codex-swarm 下的专用服务目录。首次启动在专用锁下生成 runtime 快照。已发布到本机的快照不原地更新。面板、执行线程各自计算版本和摘要，执行前比对保存记录。直接启动 server.mjs 供受控诊断使用，不负责创建快照，目录变化后拒绝唤醒。网页静态资源随快照复制，核心摘要覆盖 package.json 和顶层 Python、JavaScript 脚本。

显式 begin 或 followup 遇到同通道版本变化时，只查本用户私有服务目录的对应快照，重算身份一致才交给原启动器。找不到、记录缺字段或仍被不匹配的服务管理时，不发送新任务。普通查看不会隐式执行旧代码。不要删除正在使用的目录、替换服务或重发未经确认的消息。已有旧进程不被热更新，旧安装切换须另行安排。

每条执行连接在初始化时声明 experimentalApi。初始化失败或明确不支持时阻断。成功初始化且模型可用才可提交动态工具，岗位工具列表和实际调用鉴权仍由 WorkerTools 负责。此处处理可信本机程序的版本漂移，不提供针对本机同一用户恶意篡改的代码签名或独立系统账号隔离。
