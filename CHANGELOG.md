# Changelog / 更新记录

## v1.3.5 · 2026-12-12

[English guide](README.md) · [中文说明](README.zh-CN.md) · [Run data / 实测数据](docs/HANDOFFS.md) · [Changes since v1.3.1](https://github.com/chd44/codex-swarm/compare/v1.3.1...v1.3.5)

This release includes the work tested locally in v1.3.2–v1.3.4. The previous public release was [v1.3.1](https://github.com/chd44/codex-swarm/releases/tag/v1.3.1).

- **Install a single folder.** The skill now contains its own launcher, version metadata, Node modules and artwork. ZIP extraction and copying the skill no longer require a link to the parent repo. The original checkout command `python3 scripts/swarm.py` still works. A new panel saves its loaded version before exposing the session.
- **Start collaborators together.** The queen can write shared rules once, refer to duties by their original IDs and group independent read-only senders with their recipients. Validated groups can start before the rest of the plan arrives. Writes and dependent tasks wait for full validation.
- **Track each message.** Progress messages are saved locally. Confirmed read-only peers can exchange progress during planning. A matching numbered reply is tracked separately from delivery to a running turn. Missing receipts stay visible.
- **Recover after interruptions.** Unsent messages keep their content and failure reasons. Uncertain deliveries require review. Replanning never silently forwards pending messages to a new roster. Repeated member reports are deduplicated while individual questions and replies are retained.
- **Export replays.** GIF export keeps the last step, applies worker focus before sampling and holds the selected speed throughout export. Tests cover the 100-step boundary and a decoded 200-step example.

本次合并了 v1.3.2 至 v1.3.4 的本地测试成果。上一公开版本为 [v1.3.1](https://github.com/chd44/codex-swarm/releases/tag/v1.3.1)。

- **单目录安装。** 启动器、版本信息、运行脚本和素材随技能一起分发。解压 ZIP 或只复制技能目录都能使用。原来的源码命令 `python3 scripts/swarm.py` 继续可用。面板开放连接前会先写入实际加载的版本号。
- **收发双方一起启动。** 蜂后只写一次共用指令，按原编号引用职责，为互相交接的只读工蜂安排启动顺序。独立只读分组通过校验即可派工。写入和依赖任务等完整计划校验通过。
- **逐封核对。** 进度消息先保存。已确认身份的独立只读工蜂可以在规划期间通信。面板区分送达和编号回执，缺少回执时保留提示。
- **中断后可查。** 未送达消息保留正文和原因。投递结果不明时留给用户核对。重新规划不会把待发消息自动转给新名单。相同成员报告去重，独立问题和答复保留。
- **GIF 回放。** 导出会先按选中工蜂筛选，再抽样、保留最后一步，并锁定开始导出时的速度。新增 100 步附近的边界测试和 200 步输入的实际解码检查。
