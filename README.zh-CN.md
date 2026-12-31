# Codex Swarm 3.5.3 · 蜂巢

[English](README.md) · [**下载完整 ZIP**](https://github.com/chd44/codex-swarm/releases/download/v3.5.3/codex-swarm-v3.5.3-desktop.zip) · [SHA-256](https://github.com/chd44/codex-swarm/releases/download/v3.5.3/SHA256SUMS.txt) · [版本说明](https://github.com/chd44/codex-swarm/releases/tag/v3.5.3) · [安装步骤](#解压和准备)

在 Codex 聊天中分工，让一名成员在独立 Git 工作树里修改代码，另一名成员检查同一份改动。蜂巢在系统隔离环境中运行指定脚本和反例。审核通过后，只有你确认的版本才能合回。**Windows 可直接在 PowerShell 或 CMD 中使用，无需 WSL。**

宿主支持侧栏时，可以在右侧的像素看板查看进度、交接、留言和用量。没有侧栏也能在聊天里协作，任务结束后可以打开本机 HTML 回放。

## 代码写入与独立验收

**3.5.3 更新**　宿主展开内置侧栏后，看板会并行加载进度和图像，首帧实际绘制后立即发送回执。Windows 工蜂优先通过 UTF-8 管道登记和交付，省去临时命令文件。Codex 的审批规则保持不变。

| 系统 | 已通过离线写入和隔离验收的环境 |
| --- | --- |
| Windows 10 | [企业版 22H2 x64](https://github.com/chd44/codex-swarm/actions/runs/52539023451/job/162551678719)，微软评估版虚拟机 |
| Windows 11 | [企业版 26H2 原生 x64](https://github.com/chd44/codex-swarm/actions/runs/52642060057/job/162906042967)，微软评估版虚拟机。另测 [ARM64 原生](https://github.com/chd44/codex-swarm/actions/runs/52647875812) 和 [ARM64 系统运行 x64 Python](https://github.com/chd44/codex-swarm/actions/runs/52647875812/job/162925593295) |
| Windows Server | [2025 x64](https://github.com/chd44/codex-swarm/actions/runs/52647875812) |
| Linux | Ubuntu 24.04 [x86-64](https://github.com/chd44/codex-swarm/actions/runs/52647875812) 和 ARM64 |
| macOS | Apple 芯片 Mac，本机系统沙箱 |

上表列出 3.5.0 的测试环境。本次改动在 Windows 11 x64 的一次前台实测中，首帧回执用时 823 毫秒，两名工蜂均完成了中文交付。后台对话仍可能要切回后才显示看板。

准备 **Python 3.11 以上版本、Node.js 22、Git** 和支持原生子代理及本机会话记录的 Codex。开始写入前还需满足以下条件。

- **Windows** 使用普通账户、本地固定 NTFS 磁盘、标准 CPython 和 Git for Windows。系统需要支持低权限应用容器与作业对象。x64 系统已实测 CPython 3.11 和 3.14，原生 x64 无需另装 ARM64 解释器。
- **Linux** 需要内核开放 Landlock ABI 3 或更高版本，并提供 `libseccomp.so.2` 和 `/proc`。
- **macOS** 需要允许使用系统沙箱执行检查。

合回只更新本地文件，不会替你提交或推送。

**先做自检。** 在解压后的完整包目录执行下面的命令。Linux 和 Mac 用 python3 替换 python。

~~~sh
python -IB scripts/swarm.py --check-isolation
python -IB tests/check.py --require-write
~~~

第一条会用临时文件检查读写边界、网络和子进程限制。看到 available 为 true 才表示这台机器的隔离自检通过。第二条在临时 Git 项目中执行完整流程，包含故意的失败情形，不调用真实模型。自检失败时仍可用只读协作、历史与回放。不要关闭系统保护来强行验收。

Windows 11 ARM64 推荐使用原生 ARM64 的 Python 和 Node.js。[x64 调用端配合 ARM64 隔离检查](https://github.com/chd44/codex-swarm/actions/runs/52647875812/job/162925593295)也已验证。若需要从 x64 Python 启动，请另外准备相同主、次版本的可信 ARM64 CPython。例如 x64 Python 3.14 搭配 ARM64 Python 3.14。在 PowerShell 中把下方路径换成实际的 ARM64 解释器路径，再运行上方自检。只需为本次终端设置，原生环境无须设置。

```powershell
$env:SWARM_ARM64_PYTHON = 'C:\Python314-arm64\python.exe'
```

Windows 会在临时副本中调整与 Python 主程序完全相同的重复应用清单，原安装不变。调整后的临时库不再拥有有效的原始签名。若本机只允许运行已签名的库，请保留只读模式，不要关闭系统保护。

**使用示例**

> 用 $codex-swarm 在这个干净的 Git 项目中修复 parser.py 的重复计数。允许一名作者在独立工作树修改，一名新审查员独立复核。用仓库已提交的 checks/events.py 做固定检查，再核对一个边界输入。先展示差异和证据，等我确认后再合回。

按项目实际文件替换示例路径。最多允许 5 个预先提交的 Python 脚本，不执行任意 Shell 命令。应使用已有授权的可信项目，成员实际权限仍由宿主决定。隔离只覆盖验收子进程。具体运行限制见[系统验收说明](docs/ISOLATION.zh-CN.md)。

## 解压和准备

三个系统共用 [codex-swarm-v3.5.3-desktop.zip](https://github.com/chd44/codex-swarm/releases/download/v3.5.3/codex-swarm-v3.5.3-desktop.zip)，下载后对照 [SHA256SUMS.txt](https://github.com/chd44/codex-swarm/releases/download/v3.5.3/SHA256SUMS.txt) 核对文件。PowerShell 可用 `Get-FileHash .\codex-swarm-v3.5.3-desktop.zip`，Linux 可用 `sha256sum codex-swarm-v3.5.3-desktop.zip`，Mac 可用 `shasum -a 256 codex-swarm-v3.5.3-desktop.zip`。

先把 ZIP 解压到自己有权限、可以长期保留的目录。以下命令在解压出的 `codex-swarm-v3.5.3` 内运行。首次安装在下面两种方式中选一种，两者共用同一个技能位置。

### 方式一 · 只装技能

不需要本地插件。安装器把 `~/.agents/skills/codex-swarm` 指向解压目录里的技能。已有其他安装时会停下，不会替换用户文件。安装后请保留解压目录。

**Windows PowerShell 或 CMD**

用普通账户和本地 NTFS 磁盘。不要使用网络盘、同步占位文件或管理员终端。路径过长时推荐解压到较短的目录。若安装的是 Windows Python 启动器，可把下面的 `python` 换成 `py -3`。

```powershell
python --version
node --version
python -IB tests/check.py
python -IB install.py codex
python -IB scripts/swarm.py --version
```

只想验证一台 Windows 10 电脑时，在完整包中运行 `python -IB tests/check.py --windows-client 10`。在 Windows 11 上把末尾改成 `11`。它会先核对桌面系统类型和构建号，再做隔离写入和合回测试。系统不符、隔离不可用或只能只读时都报错退出。无需安装技能。

**Ubuntu、其他 Linux 或 macOS**

```sh
python3 --version
node --version
python3 -IB tests/check.py
python3 -IB install.py codex
python3 -IB scripts/swarm.py --version
```

离线测试使用临时目录和模拟记录，不会在真实聊天派工。确认测试成功后再安装。版本查询应显示 `codex-swarm 3.5.3`。另有只含技能的 [codex-swarm-v3.5.3.zip](https://github.com/chd44/codex-swarm/releases/download/v3.5.3/codex-swarm-v3.5.3.zip)，适合手动管理技能时使用。它不含侧栏安装器。

### 方式二 · 同时安装技能和侧栏

从 3.1.3、3.5.0、3.5.1 或 3.5.2 侧栏版升级时，保留原安装和任务目录，在新解压的 3.5.3 目录运行下方安装器。首次安装前，先在支持本机插件与 MCP Apps 文件查看器的 Codex 里完成首次启动。Windows 和 Linux 需要把环境变量 `SWARM_CODEX_CLI` 指向配套的命令行程序绝对路径。必须支持本地插件登记，Windows 须为实际的 .exe 文件。下面的路径仅为示例，先换成本机路径。Mac 会自动查找默认位置。

```powershell
$env:SWARM_CODEX_CLI = 'C:\实际目录\codex.exe'
python -IB scripts/sidebar_install.py install
python -IB scripts/sidebar_install.py check
```

CMD 用 `set "SWARM_CODEX_CLI=C:\实际目录\codex.exe"` 设置变量，随后执行上面两条 Python 命令。

```sh
# Linux 需要这一行，Mac 使用默认位置时跳过
export SWARM_CODEX_CLI="/实际目录/codex"
python3 -IB scripts/sidebar_install.py install
python3 -IB scripts/sidebar_install.py check
```

安装器会登记本地插件并管理版本目录。保留首次安装和后续版本的文件。旧聊天可能要等桌面重新建立连接才能看到看板。缺少插件能力时可在未占用技能位置的情况下使用方式一，不要强制重载插件或覆盖旧安装。

## 使用与回看

安装后，在已授权的项目中新开聊天。下面的示例会实际使用一个子代理和对应的额度。

> 用 $codex-swarm 派一名只读工蜂，统计 README.md 的二级标题，列出对应行号。不要修改项目文件。

- 宿主接入后，看板会在当前聊天的侧栏展开。后台聊天可能要切回后才显示首帧。关闭后可在原聊天说「重新打开这次蜂巢」。指定旧任务时带运行编号，打开旧任务不会改变最新任务指针。
- 没有侧栏时，待任务结束后在原聊天说「给我离线回放」。已结束且没有最终画面回执时，默认优先给离线链接。回放包含展示过的任务、评论、结果和用量，任何能读文件的人都能看到，请留在本地。
- 只查状态可用 `--history`、`--status 运行目录` 或原聊天的 `--chat-status`。在原聊天用 `--run 运行目录 --board-link` 获取链接，`--run 运行目录 --replay` 明确导出。未结束、使用 `--no-panel` 或旧浏览器入口的任务不导出。
- PowerShell 可先设置 `$OutputEncoding = [System.Text.UTF8Encoding]::new($false)`，再将单个 JSON 对象传给 `--command-stdin`。例如 `$operation | ConvertTo-Json -Compress -Depth 20 | & $python -IB $cli --run $run --command-stdin`，其中 `$operation` 是操作对象。输入上限为 1 MiB，含换行和可选的 UTF-8 BOM。`--command`、`--command-file` 和 `--command-stdin` 三选一。旧任务使用原版本支持的参数。旧浏览器控制脚本只适用于 Unix Shell。

## 停用和回退

- 只装技能时，先确认技能位置是指向本次解压目录的链接。停用时只移除这个目录链接，保留源目录和项目记录。遇到实体目录或指向其他版本的链接，停止操作。
- 通过安装器装侧栏时，在当前发行目录 `~/.local/share/codex-swarm/releases/v3.5.3` 下运行 `python3 -IB switch.py rollback` 切回上一个已验证的版本。首次安装没有旧版时，用 `python3 -IB switch.py uninstall` 停用。Windows 把 python3 换成 python，继续保留原来的 SWARM_CODEX_CLI 设置。
- 保留项目下 `work/codex-swarm` 及原版安装目录。旧任务用创建它的版本继续。隔离检查失败时不得改用普通命令放行。

更多细节见[技能说明](skills/codex-swarm/SKILL.md)、[验证流程](docs/VERIFY.md)及[素材来源](docs/ASSETS.md)。
