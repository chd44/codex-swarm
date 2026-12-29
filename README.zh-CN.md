# Codex Swarm 3.1.3 · 蜂巢

[English](README.md) · [**下载 macOS 侧栏版**](https://github.com/chd44/codex-swarm/releases/download/v3.1.3/codex-swarm-v3.1.3-macos.zip) · [版本说明](https://github.com/chd44/codex-swarm/releases/tag/v3.1.3) · [SHA-256](https://github.com/chd44/codex-swarm/releases/download/v3.1.3/SHA256SUMS.txt)

用 Codex 原生子代理分工，在右侧的像素蜂巢查看进度、留言、交接回放和用量。启动新计划时看板自动展开。关闭后，消息里只留「打开蜂巢看板」链接。任务结束后，在原聊天点击同一条链接就能回看。

## 安装与回退

准备一台 Mac，安装 Git、Python 3.11 以上版本和 **Node.js 22**。Codex 桌面应用需要支持本机插件、MCP Apps 文件查看器、原生子代理和本地会话记录。先打开一次 Codex。安装器通过桌面应用自带的命令行工具登记本地插件，并在 `~/.agents/skills/codex-swarm` 创建技能链接。首次安装无需旧版。

1. 把 **macOS 侧栏版 ZIP** 和 **SHA256SUMS.txt** 下载到同一个空目录，在该目录执行第一条校验命令。确认显示 `OK` 再继续。
2. 等现有任务结束。若已安装旧版，请先把旧技能目录或软链接完整移出技能扫描范围，保留旧版本和各项目的历史记录。安装器遇到同名入口会停止。
3. 解压并安装。如果访达已经解压，请跳过 unzip 这一行。

```sh
grep '  codex-swarm-v3.1.3-macos.zip$' SHA256SUMS.txt | shasum -a 256 -c -
```

```sh
unzip codex-swarm-v3.1.3-macos.zip
cd codex-swarm-v3.1.3
python3 -IB scripts/sidebar_install.py install
python3 -IB scripts/sidebar_install.py check
```

安装后**新开本地项目聊天**。在有 README.md 的项目里可以这样试用。

> 用 `$codex-swarm` 派一名只读工蜂，统计 README.md 里有多少个二级标题。请核对结果，不要修改项目。

首次选择查看器时选「Swarm · 蜂巢」。如果桌面命令行工具位于自定义位置，用 `SWARM_CODEX_CLI` 指定其绝对路径。请保持 Node 22 可用。显示失败时可以继续在聊天中协作，无需重新建计划。可用 `--no-panel` 关闭自动展示。旧版浏览器看板仍可按需启用。

## 选择安装包

- macOS ZIP 和版本化源码 tar.gz 均包含侧栏安装器、技能、完整源码和测试。较小的[纯技能 ZIP](https://github.com/chd44/codex-swarm/releases/download/v3.1.3/codex-swarm-v3.1.3.zip) 和 `install.py codex` 只安装技能，需另行登记插件才能显示侧栏。
- 停用本次公开安装时执行 `python3 -IB ~/.local/share/codex-swarm/releases/v3.1.3/switch.py uninstall`。此命令撤销技能链接和插件登记，保留版本文件及任务数据。之后可放回旧版入口，或把同一命令末尾换成 `install` 重新启用。
- 旧任务沿用原版本继续。链接绑定原聊天的对应任务，请保留项目中的 `work/codex-swarm` 目录。积分是估算值，以实际账单为准。
- 仓库 `main` 保留 [2.3.3 版](https://github.com/chd44/codex-swarm/releases/tag/v2.3.3) 原有命令行工作流。3.1.3 源码位于 `v3.1.3` 标签下。

## 试一次独立验收

> $codex-swarm 在这个干净的 Git 项目里修复 parser.py 重复计数的问题。允许派一名开发工蜂和一名全新上下文的盲审工蜂。使用已提交的 `python3 -IB checks/events.py` 做固定检查，让盲审员再设计一个边界用例，列出未测要求。先给我看证据和差异，等我确认后再合回。

文件名请换成自己项目里的实际路径。蜂后在当前聊天协调，只把原要求和冻结的代码交给盲审员，不传作者的自测结论。如果测试本身写错，需要蜂后核实原始证据，确认后可保留原件并登记修正版。真实输出不符不能被替换。最终复核靠蜂后按工作指令执行，关键决策仍建议人工查看。

## 适用范围

- 只用于不含机密的可信项目。工蜂继承宿主权限，系统限制只覆盖受限进程里执行的检查。
- 代码验收支持 1 到 5 个预先提交的 Python 检查。macOS 受限环境启动失败时，验收保持阻塞。本版不支持任意 Shell 回归命令或 Linux、Windows 上的受限代码验收。
- 实际并发由宿主和可用名额决定。暂停会阻止新派工，退出聊天后不会常驻接单。需要在看板里直接操作工蜂，或继续使用原 CLI 工作流，建议保留 2.3.3。
- 详见[技能指令](skills/codex-swarm/SKILL.md)、[验证步骤](docs/VERIFY.md)和[素材来源](docs/ASSETS.md)。
