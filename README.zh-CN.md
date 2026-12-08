# codex-swarm

[English](README.md)

在 Codex 或 Antigravity 聊天里发起任务，在本机面板里看工蜂分工、互相点名，再决定是否把某个成员的代码合回自己的工作区。

![工蜂通过消息完成签到口令核对的真实回放](docs/media/swarm-replay.gif)

*动图由面板的“导出 GIF”生成。签到口令来自专门的本地集成测试。*

## 30 秒开始

准备 macOS、Linux 或 WSL，安装 Node.js 18+、Python 3.10+，并确保终端能找到已登录且支持 `codex app-server` 的 Codex CLI。独立工作树还需 Git。克隆仓库后，在仓库根目录运行下列命令，无需安装 npm 或 pip 依赖。

**只读体验。** 两只工蜂分别查看启动器和测试，再由第三只汇总。

```sh
python3 scripts/swarm.py --workspace . --goal '安排一名成员说明启动器，一名成员检查测试，第三名成员汇总两方的结论。'
```

**审阅一次文件改动。** 在已有 HEAD 提交的本仓库运行。进入实现成员的详情，打开“查看改动 / Diff”。确认补丁后，点“合回已审阅的改动”，主工作区才会收到文件。

```sh
python3 scripts/swarm.py --workspace . --write --goal '给实现成员分配独立 Git 工作树，创建 swarm-example.txt 并写一行问候；请另一名只读成员根据实现成员的报告复核文案。'
```

![真实工作树审阅弹窗，显示新增文件的补丁和确认合回按钮](docs/media/worktree-diff.png)

“总览”看进度，“留言板”看收发，“成员”管理分工，“关系图”可以回放和导出。命令行会打印运行目录并打开管理界面。没有图形浏览器的 shell 可加 `--panel` 获取本机链接。一次性管理链接仅供本人打开。

## 三种入口

| 入口 | 安装或启动 | 使用方式 |
| --- | --- | --- |
| Codex Skill | `python3 install.py codex` | 在聊天中输入 `$codex-swarm` 加目标，宿主支持时在右侧打开面板。 |
| Google Antigravity Skill | `python3 install.py antigravity` | 输入 `/codex-swarm` 加目标，与原生 `/swarm` 可同时使用。 |
| 独立 CLI | `python3 scripts/swarm.py --help` | 复制上面的只读或可写命令即可发起任务。 |

安装器把技能目录链接到当前克隆，请保留克隆位置。若目标位置已有安装，安装器会保留并提示检查。要只在单个项目启用，可在目标项目内用安装器的完整路径执行，并加 `--skills-dir .agents/skills`。三种入口都通过本机 Codex CLI 执行模型任务。宿主如何发现技能见 [Codex 官方说明](https://developers.openai.com/codex/skills/) 和 [Antigravity 官方说明](https://antigravity.google/docs/skills/)。

## 功能对照

| 需要解决的问题 | 使用的功能 | 实际效果 |
| --- | --- | --- |
| 本机部署 | Python 启动器和 Node 内置模块 | 运行时零 npm、零 pip 依赖，模型请求使用已登录的 Codex 账号。 |
| 上下游协作 | 无环任务依赖图和具名 `@成员` 投递 | 前置任务完成后按空闲槽位调度。最终回复中的点名会排队投递给对方；相关通信链处理完的答复进入下游提示词。 |
| 多人同时写代码 | 独立 Git 工作树 | 每个实现成员可从当前提交建立独立副本，审阅已跟踪改动和未忽略的新文件后，再合回指定版本。 |
| 核对结论从何而来 | 时间线、关系图和 GIF 导出 | 逐步查看派工、交接、回信，或把动画用于评审。 |

### 怎么管理一次运行

- 可用短 ID 添加成员，也可按多行子目标或数量批量派发。每个计划最多 20 个工作成员，任务和回信共用 3 个并发槽位。
- 规划器读取本机可用模型。`--default-model ID` 优先于环境变量 `CODEX_SWARM_DEFAULT_MODEL`。偏好的型号不可用时，依次取服务标记的默认型号和列表首项。任务完成后可单独切换后续回信模型。
- 如果验收成员必须读取实现成员写出的**文件**，请在验收启动前暂停调度，审阅合回后再继续。任务依赖会自动传递上游的文字交付。确认副本里剩余的文件都可删除后，再点“丢弃工作树”。
- `python3 scripts/swarm.py --status 运行目录` 可查看保存的状态，`--resume 运行目录` 可重开。关闭服务会保留运行记录和工作树。默认连续 180 秒无活动会提醒，新运行可用 `--stall-seconds` 调整。

## 本机数据与权限

面板只监听 `127.0.0.1` 的临时端口，检查 Host 及请求中提供的 Origin。管理入口使用一次性票据；独立的观看链接能读取运行内容，包括提示词和交付结果。两种链接都应保密。代理默认以只读项目权限启动，`--write` 开启项目编辑。两种模式下，启动器都会在所选工作区的 `work/codex-swarm/` 保存运行数据。

内置合回操作会检查 SHA-256 审阅版本、涉及文件的冲突，并先运行 `git apply --check`。通过后写入主工作区，提交和推送留给用户。授权工蜂以可写权限执行 shell 命令前，请确认分工范围。

## 开发与测试

```sh
node --test
python3 scripts/swarm.py --help
```

单测使用临时 Git 仓库和模拟 Codex 事件。CI 配置覆盖 macOS、Ubuntu、Node 18/22 和 Python 3.10。项目采用 [MIT 许可证](LICENSE)，素材制作及实录来源见[素材说明](docs/ASSETS.md)。

## 后续方向

候选方向包括 `thread/fork` 上下文分叉、可选公开留言板与 `@all` 广播、停滞后的可选自动恢复，以及带截图的分组时间线。欢迎用 Issue 或 PR 描述使用场景、复现步骤或测试用例。
