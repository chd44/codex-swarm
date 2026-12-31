# 3.5.3 · 验收运行环境

## 手边这台电脑能不能写入

在完整包目录打开普通终端，先运行下列两条命令。Windows 用 `python` 或 `py -3`，Linux 和 macOS 使用 `python3`。

```sh
python -IB scripts/swarm.py --check-isolation
python -IB tests/check.py --require-write
```

第一条只启动内置探针，使用一次性目录。检查结果看 JSON 中的 `available`。即使检查程序正常退出，`false` 也表示没有通过。第二条需要 Git、Python 3.11+ 和 Node 22，要求原生写入测试成功，适合验收目标机器。省略 `--require-write` 时，系统缺少所需隔离会标记为只读，不能视为写入通过。宿主能否启动真实子代理或展示侧栏需要另外验证。

## 任务的四个步骤

1. **准备。** 项目需要干净的 Git 基线。把获准运行的 Python 检查提前提交，使用相对路径。写入必须显式获得授权。自检通过后可以使用 `--plan 计划文件 --write`。只有一名作者和一名审查员时可以加 `--strategy independent`。
2. **开发。** 作者使用分配的 Git 工作树。用户原来的工作目录保留原文件。后台会创建任务记录、Git 工作树登记及必要的 Git 对象。不要把工作树当成系统权限隔离，聊天内运行的其他操作仍取决于宿主。
3. **验收。** 将改动组合成冻结快照。每位代码审查员最多可指定五项检查。声明统一写成 `python3 -IB checks/events.py`，即使 Windows 上的解释器名是 python.exe。路径段限英文字母、数字、下划线与短横线。启动器按绝对路径调用受限解释器，不将该声明交给 Shell。反例先登记预期值，再由主聊天执行受限检查。脚本输出不是新的指令。
4. **合回。** 审查员通过、验收记录与回合和快照一致后，主聊天先核对差异。确认时绑定所审版本。用户未授权合回时到此停止。用户确认的版本、脚本或工作树后来变化，或者目标文件出现冲突时，需要重新核对，不能强制覆盖。已合回文件保留为工作区改动，不自动提交、推送或发布。

### 最小分工示例

下面是假设项目已有 `checks/events.py` 的计划。实际执行前请核对目标、文件和权限。

```json
{
  "goal": "修复解析器的重复计数",
  "tasks": [
    {"id":"writer","title":"开发","instruction":"修复重复计数","workspace":"worktree","dependencies":[]},
    {"id":"qa","title":"复核","instruction":"单独核对行为和边界输入","assignment":"verifier","dependencies":["writer"],"checks":["python3 -IB checks/events.py"],"counterexamples":true}
  ]
}
```

## 平台差异

| 平台 | 本版本的执行路径与限制 |
| --- | --- |
| Linux | 仅 64 位 x86 或 ARM。需要 Landlock ABI 3 以上、libseccomp.so.2、可读的 /proc 及单线程解释器。每个检查在进入项目代码之前按快照逐项授权读取，过滤系统调用，限制运行时间和地址空间。不能枚举包含 .git 的快照根目录，已知文件路径和普通项目模块导入可用。需要额外系统共享库、第三方扩展或整个目录递归扫描的检查可能失败。 |
| Windows 原生 | 使用非管理员普通账户、本地固定 NTFS 盘和标准 CPython 安装。代码要求 Windows 10 1709 或更新的 API，能否实际运行仍取决于系统策略和自检。为每次验收创建一次性低权限应用容器，复制 Python 与只读快照，省略 Git 元数据。核验子进程限制、读写权限及本机网络拒绝，限制时间、输出和内存。已在 Windows 10 企业版 22H2 x64、Windows 11 企业版 26H2 x64 虚拟机、Windows 11 企业版 ARM64 和 Windows Server 2025 x64 普通账户验证离线写入。 |
| macOS | 保留原有 macOS 系统限制。外层运行环境可能禁止创建嵌套沙箱。若当前环境受阻，请保留只读流程。 |

Windows 10 企业版 22H2 x64（19045）和 [Windows 11 企业版 26H2 x64（26300.9457）](https://github.com/chd44/codex-swarm/actions/runs/52642060057/job/162906042967) 分别在临时 x86-64 虚拟机中使用微软评估版实测。只有正常激活期间临时联网。宿主断开虚拟链路，客机关闭网卡、确认无默认路由和许可有效后，使用普通账户验收。测试结束后清理磁盘和安装介质。常规回归不会自动安装或激活评估版。

Windows 11 x64 客机启用 UEFI 安全启动和虚拟 TPM 2.0。系统为工作站，使用原生 x64 Node.js 22.24.0、CPython 3.11.9 和 3.14.11，受限进程也为 x64。检查涵盖网络隔离、固定脚本、反例、独立复核、拒绝过期结果与确认合回。Windows 11 ARM64 使用 GitHub 的 ARM64 桌面运行器另行测试。这些离线结果不涵盖 Windows 11 x64 实体机或真实 Codex 桌面会话。

自建干净账户时，需要核对 SystemRoot 和系统目录。若普通账户无法建立本机回环连接，无法证明容器拦截了该连接，验收应停止。离线测试仍需本机回环通信。

在 Windows 11 ARM64 上，x64 版 CPython 可能在隔离进程初始化时返回 0xc0000017。空白探针增加内存后仍然失败。应优先改用原生 ARM64 环境。若必须保留 x64 启动程序，可在可信终端中把 SWARM_ARM64_PYTHON 设为独立安装的同版本 ARM64 python.exe 绝对路径。不得使用项目自带或下载来源不明的解释器。系统先核实运行环境，再把指定安装中的文件复制到一次性目录，核对解释器与核心库的处理器架构。原生环境忽略这个变量。不会从当前目录、用户注册表或 PATH 里猜测另一套解释器。原有的内存、时限、进程和权限检查保持不变。

Windows 每次启动前都核对受限应用容器的身份、实际授权、零额外能力、无本机网络豁免、任务对象及禁止子进程的策略。用系统的 [AccessCheck](https://learn.microsoft.com/en-us/windows/win32/api/securitybaseapi/nf-securitybaseapi-accesscheck) 区分普通容器和更受限的容器。对照测试要求普通容器在恢复执行前被拒绝。

标准 CPython 的主程序、核心库和部分扩展包含相同的 Windows 应用清单。受限进程重复加载清单可能在启动时报告访问被拒绝。只在新建的运行时副本中，对与主程序清单逐字节相同、只有一种语言且未使用目标编号的重复清单，按[系统的清单资源规则](https://learn.microsoft.com/en-us/windows/win32/sbscs/using-side-by-side-assemblies-as-a-resource)改用编号 3，保留原文，由主程序清单负责静态加载。修改后的库副本不再具有有效的原始数字签名。不会改写本机 Python、用户项目、系统策略或安装目录。严格签名策略可能阻止启动，此时维持只读。

宿主先在本机创建监听端口并验证可达，检查[本机回环豁免列表](https://learn.microsoft.com/en-us/windows/win32/api/networkisolation/nf-networkisolation-networkisolationgetappcontainerconfig)，不访问公网。若网络组件能初始化，受限进程必须在连接时收到访问被拒绝。若 Windows 的网络组件在初始化时返回 10107，还必须确认宿主能读取而受限进程无权读取系统网络协议目录。单凭初始化错误不算通过。两种结果分别记录，宿主还会检查监听端口没有新的连接。

Windows 版本按单次快照 512 MiB、20,000 个条目设置复制上限，运行时副本 128 MiB、16,000 个条目。受限进程内存上限为 256 MiB。检查进程有 8 秒的执行限制，复制与启动另计。拒绝符号链接、目录联接、硬链接输入、路径别名和 Git 子模块。启动器会清理本轮副本与应用容器配置，若宿主强制终止，可能留下本轮临时目录或应用容器配置。重复测试前先核对归属，不要批量清理其他用户或其他运行的目录。

Linux 与 macOS 的外层检查设有 12 秒超时，另有处理器时间限制。Linux 的地址空间上限为 512 MiB。Linux 和 Windows 的保守检查不支持依赖外部 Git 内容过滤器的项目。含换行转换规则的项目建议把规则随仓库写进 `.gitattributes`。不要依赖全局配置改变验收内容。

系统自检只证明列出的操作在当时的环境符合预期。它不证明所有系统资源都不可见，也不保证任意项目代码都能安全运行。只在已授权的可信项目使用。不得在失败后换用未隔离的普通命令生成通过记录。

## 平台机制参考

Linux 文件访问限制和系统调用过滤分别参考 [Landlock 内核文档](https://docs.kernel.org/userspace-api/landlock.html)与[系统调用过滤文档](https://docs.kernel.org/userspace-api/seccomp_filter.html)。Windows 的进程隔离与资源约束参考 [AppContainer](https://learn.microsoft.com/en-us/windows/win32/secauthz/appcontainer-isolation)、[进程属性](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-updateprocthreadattribute)及[任务对象](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects)。实际支持范围以运行结果为准。
