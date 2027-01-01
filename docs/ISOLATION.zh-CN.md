# 3.5.9 · 验收运行环境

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
| Windows 原生 | 使用非管理员普通账户、本地固定 NTFS 盘和标准 CPython 安装。代码要求 Windows 10 1709 或更新的 API，能否实际运行仍取决于系统策略和自检。为每次验收创建一次性低权限应用容器，复制 Python 与只读快照，省略 Git 元数据。核验子进程限制、读写权限及本机网络拒绝，限制时间、输出和内存。历史版本 3.5.0 已在 Windows 10 企业版 22H2 x64、Windows 11 企业版 26H2 x64 虚拟机、Windows 11 企业版 ARM64 和 Windows Server 2025 x64 普通账户验证离线写入。 |
| macOS | 保留原有 macOS 系统限制。外层运行环境可能禁止创建嵌套沙箱。若当前环境受阻，请保留只读流程。 |

Windows 10 企业版 22H2 x64（19045）和 [Windows 11 企业版 26H2 x64（26300.9457）](https://github.com/chd44/codex-swarm/actions/runs/52642060057/job/162906042967) 分别在临时 x86-64 虚拟机中使用微软评估版实测。只有正常激活期间临时联网。宿主断开虚拟链路，客机关闭网卡、确认无默认路由和许可有效后，使用普通账户验收。测试结束后清理磁盘和安装介质。常规回归不会自动安装或激活评估版。

Windows 11 x64 客机启用 UEFI 安全启动和虚拟 TPM 2.0。系统为工作站，使用原生 x64 Node.js 22.24.0、CPython 3.11.9 和 3.14.11，受限进程也为 x64。检查涵盖网络隔离、固定脚本、反例、独立复核、拒绝过期结果与确认合回。Windows 11 ARM64 使用 GitHub 的 ARM64 桌面运行器另行测试。这些离线结果不涵盖 Windows 11 x64 实体机或真实 Codex 桌面会话。

3.5.9 在 Windows 上单独接收解释器启动阶段的错误消息。执行项目代码前，标准错误切换到脚本自己的管道。标准输出和标准错误各允许 65,536 字节，脚本自己写出的警告也计入。启动失败仍会阻止验收。

副本准备上限为 24 秒，解释器启动和自检可使用剩余准备时间。受信任的启动程序第一次发出就绪信号后，脚本或反例最多执行 8 秒。固定检查和反例的准备、启动和执行合计不超过 32 秒，重复信号不会重置计时。只有不加载项目或反例的空白探针允许总计 90 秒，用于 Windows 新账户首次启动。就绪后的 8 秒限制和进程 CPU 上限保持不变。自检失败会阻止写入，不自动重跑。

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

Linux 在标准库子目录允许按包查找文件，系统和解释器库目录仅按实际共享库文件授予只读权限。保留原来可核实的相对链接，对软链的新增、变更和删除在交付前提示单独处理。Windows 检查的标准输出与标准错误分别最多 64 KiB。反例最终结果仍为单个不超过 4 KiB 的 JSON 值。

## 反例的执行边界

审查员提交的 `<case>` 由 `case_worker.py` 按 Python 抽象语法树（AST）解释。解释器只处理开放的语法和对象。项目模块（例如 `app.py`）仍在同一受系统限制的 Python 进程中执行真实代码。独立接收端只汇总事件。这一设计约束审查员可以使用的能力，不能保护诊断免受恶意项目本身的破坏。

反例以 Python 语法提交。受限进程读取语法树，逐项处理普通数据、运算、赋值、条件、for 循环、推导式、断言、按类型捕获异常、快照内公开函数和一部分标准库接口。常用例子包括 json.dumps、math.sqrt 和 ssl.OPENSSL_VERSION。模块字典仅提供允许的导出副本。open 只提供快照目录内普通文件的相对路径只读访问，不接受数字文件描述符或自定义打开函数。异常对象、解释器栈、私有属性、任意导入、动态执行和系统通道不开放。不支持的写法会明确失败。需要完整 Python 语义的检查应预先固定在 Git 基线并作为 checks 运行。

受限进程只发出调用、项目异常和结束事件。macOS 与 Linux 在工作进程退出后用独立的隔离模式 Python 接收事件，Windows 使用原有外部管理进程。接收端不载入项目或反例，按最多 240 KiB 的调用清单和 256 KiB 的通道上限核对。调用记录不以 128 项截断。项目异常即使被捕获也不能改为可替换的构造错误。只有正常结束、输出有效且退出码为零才会比较结果。

项目及其依赖仍须事先受信任。它们在系统隔离内执行真实 Python，可能有自己的副作用和原生扩展。系统隔离限制主机访问，无法证明恶意项目自报行为的真实性。此功能只给受信项目使用。


### 语法与属性

生成器创建时立即取得第一个迭代器，消费时才读取筛选条件、内层循环和结果表达式中的外部变量。对列表、字典、集合、Counter、defaultdict 和 deque 的局部变量使用增强赋值时，其他引用也能看到原地更新。下标写入仍使用普通赋值。

- 支持标量、列表、元组、集合、字典、算术与布尔表达式、比较、切片、普通赋值与解包、普通容器下标赋值、变量增量赋值、if、for/else、break、continue、推导式和生成器表达式。可传位置参数、*args、具名参数。支持带可选消息的 assert、显式抛出异常的 raise、try/except/else 和 `except (KeyError, ValueError):`。不支持异常对象绑定、finally、定义函数或类、任意执行或任意导入。
- 断言仅在失败时计算消息。请显式写出异常，例如 `raise ValueError("数量无效")`。执行前统一拒绝无参数的裸 `raise`、裸 `except:` 和赋值目标中的星号解包，包括未运行的分支。调用中的 `fn(*args)` 仍可用。
- `operator.itemgetter(1)` 可选单键，多键可用 `sorted(rows, key=operator.itemgetter("group", "id"))`。私有和反射属性仍不可用。
- `open` 仅按相对路径只读打开快照普通文件。文本模式 r、rt 返回文本行，rb 返回字节行。`for line in f:` 与 read、readline、readlines 共用读取位置。使用后调用 `f.close()`。不提供底层文件对象、fileno 或 buffer。
- 通过子类或实例读取公开类常量时，按继承顺序查找首个定义。只有项目类定义的纯数据常量可读，每次读取返回独立副本。
- 可读项目实例公开字段、property、继承方法、staticmethod、classmethod、namedtuple 字段、SimpleNamespace 字段和枚举成员的 name、value。支持同一快照内重导出的类及 lru_cache 函数。普通模块容器常量提供独立副本，改副本不会修改原模块。仅导入 dataclass 时解释器求值注解不会记为项目调用。
- 日期时间、正则匹配和模式、计数器、默认字典、双端队列、十进制、分数、摘要对象和网址解析结果只开放列明的成员。可用 `date(2026,5,1).year`、`Counter("aab").most_common(1)`、`Fraction(3,4).numerator`。具体属性逐项见 [VALUE_API 和 CLASS_API](../skills/codex-swarm/scripts/case_worker.py)。下划线属性、栈帧、回溯、代码对象、类继承表和字符串 format、format_map 不开放。f 字符串仅支持基本标量直接插值。vars 仅复制允许的模块导出。
- 导入按下表选择接口，实际可用性还取决于本机标准库构建。ssl 和 sqlite3 只提供信息，不建立连接。urllib 只开放 parse。

| 模块 | 可导入的成员 |
|---|---|
| `json` | `dumps loads` |
| `hashlib` | `sha224 sha256 sha384 sha512 sha3_256 sha3_512 blake2b blake2s` |
| `urllib.parse` | `quote unquote quote_plus unquote_plus urlencode parse_qs parse_qsl urlparse urlsplit urljoin urlunparse urlunsplit` |
| `dataclasses` | `asdict` |
| `sqlite3` | `sqlite_version sqlite_version_info` |
| `ssl` | `OPENSSL_VERSION OPENSSL_VERSION_INFO OPENSSL_VERSION_NUMBER HAS_TLSv1_3` |
| `math` | 公开成员 / Public members |
| `cmath` | 公开成员 / Public members |
| `statistics` | `mean median mode fmean multimode stdev variance quantiles` |
| `itertools` | `accumulate chain combinations permutations product repeat islice pairwise` |
| `collections` | `Counter defaultdict deque` |
| `decimal` | `Decimal` |
| `fractions` | `Fraction` |
| `datetime` | `date datetime time timedelta timezone` |
| `re` | `match fullmatch search findall split sub escape compile IGNORECASE MULTILINE` |
| `string` | `ascii_letters ascii_lowercase ascii_uppercase digits punctuation whitespace` |
| `functools` | `reduce` |
| `operator` | `add sub mul truediv itemgetter` |
