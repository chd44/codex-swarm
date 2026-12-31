---
name: codex-swarm
description: Codex Swarm 3.5.9。本机原生工蜂协作、独立验收、蜂后复核与任务回放。支持 Windows 原生和 Linux 的独立工作树和隔离验收，宿主接入后可在侧栏展示。用户可通过 $codex-swarm 调用。无关任务不自动派工。
---

# 蜂巢 3.5.9 · 对话侧栏

新任务使用本机原生协作。只在用户已授权的项目内使用，写入先在独立工作树进行。命令入口是本目录 scripts/swarm.py。要求 Python 3.11+、Node 22、Git 和支持原生子代理及本机会话记录的 Codex。只在可信项目执行。不读取或上传未授权材料，不启动 Chrome、系统浏览器、外部服务、常驻执行器。用户未授权派工时只解释或使用单人流程。

## 平台和能力

- Windows 原生、Linux 与 macOS 都先核对实际环境。收到写入要求时在原工作区执行本技能 scripts/swarm.py --check-isolation，检查返回的 available 和 backend。自检用临时文件，不读取项目源代码。自检没有通过时说明 reason，停止写入派工和验收。不得以普通 Python、Shell 或成员自测结果代替。只读协作仍可用。
- 只在用户已经授权、工作区有干净 Git 基线时为新计划加 --write。一个作者和一个独立审查员可用 --strategy independent，多个作者用默认分工。文件路径使用正斜杠。checks 中的 python3 -IB checks/test.py 是固定检查的声明格式，Windows 也用此格式，由本机受限解释器执行。必须使用已提交的检查脚本。合回前要求用户确认过的原 revision，过期则停止并重新验收。
- Linux 使用 Landlock 和 seccomp，支持已知路径和普通项目导入。含 .git 的目录不能整体枚举。可保留已核实的相对软链，软链改动须单独处理。Windows 使用无额外能力的受限应用容器与进程限制，运行在临时只读副本。准备副本可能需要数十秒。Windows 11 ARM64 优先使用原生 CPython。若 x64 启动进程需要原生验收，可由用户用 SWARM_ARM64_PYTHON 指定同版本可信 ARM64 python.exe 的绝对路径，不能自行选择项目内程序。离线验收不代表真实桌面已接入。仅在临时副本中处理与主程序一致的重复清单，策略禁止加载该副本时保留只读流程。Windows 与 Linux 的代码检查只保证运行时所支持的 Python 标准库范围，第三方库、任意 Shell、访问网络和子进程不在支持范围内。验收限制不代替宿主对各个聊天线程的权限管理。
- macOS 与 Linux 以 python3 -IB 启动。Windows 用已核实的 Python 3.11+ 解释器，按安装情况用 python -IB 或 py -3 -IB。PowerShell 中用 & 加带引号的绝对路径启动解释器。工蜂优先沿用派工消息里 python 与 cli 两个绝对路径。不要用项目里的同名程序。
- Windows 使用本地 NTFS 普通账户。路径加引号。向工作区内的子文件夹打开看板时使用正斜杠相对路径。当前版本 PowerShell 优先用 UTF-8 管道和 --command-stdin 传一个操作，登记和交付无需创建或删除临时文件。每次先设置 `$OutputEncoding=[System.Text.UTF8Encoding]::new($false)`，再用 `$operation | ConvertTo-Json -Depth 20 -Compress | & $python -IB $cli --run $run --command-stdin`。$operation 是 PowerShell 对象，如已是单行 JSON 字符串则直接传入管道。把只读检查与派工命令分开执行。审查员登记和交付请用派工消息给出的绝对路径和单引号括起的单行 JSON 原文。日志核对不会解析变量、执行其他管道或读取命令文件。--command-stdin、--command-file 和 --command 三选一。旧任务沿用派工消息指明的版本和参数。计划可含 UTF-8 BOM。
- 宿主缺少插件时继续使用聊天内状态和已结束任务的 --replay。不要把 panel 为 sidebar 当成已显示。旧式内置浏览器脚本使用 Unix Shell，Windows 无需调用它。

## 新旧任务的入口

- 安装版使用 ~/.agents/skills/codex-swarm/scripts/swarm.py。新计划用本机启用版本，已有任务用原运行目录。安装器登记过的 3.1.3、3.2.0、3.2.1、3.3.0、3.4.0、3.5.0、3.5.1、3.5.2、3.5.3、3.5.4、3.5.5、3.5.6、3.5.7 和 3.5.8 任务会交回原执行版本。禁止重建任务来刷新界面。
- 已接入 3.2 的侧栏在下次打开时跟随本机设置，已展开的面板可继续查看。旧聊天若仍连着 3.1.x，界面可能要等宿主重建连接。没有实际绘制记录时不可宣称打开成功。不要主动重载全部插件、终止进程或重启应用。

- 在指定项目先使用本平台解释器执行 -IB 本技能的scripts/swarm.py --workspace 项目绝对路径 --chat-status。仅查询不授权新派工。已有绑定时核对标题和版本，续看不得重建计划。
- --history 列出已有任务。--status 运行目录 只读核对。历史不迁移、不复用凭据、不跨版本接管。3.1.2 任务用 ~/.local/share/codex-swarm/releases/v3.1.2/entry/codex-swarm/scripts/swarm.py 继续。3.1.1 任务用 ~/.local/share/codex-swarm/releases/v3.1.1/entry/codex-swarm/scripts/swarm.py 继续。3.1.0 至 3.1.2 的已有任务可在侧栏只读查看。3.1.0 继续操作使用 ~/.local/share/codex-swarm/releases/v3.1.0/entry/codex-swarm/scripts/swarm.py。3.0 RC3 的旧任务用 ~/.local/share/codex-swarm/releases/v3.0.0-rc.3/entry/codex-swarm/scripts/swarm.py 及原技能说明继续。更早的 3.0 使用 ~/.local/share/codex-swarm/releases/v3.0.0-cases.2-handoff/entry/codex-swarm/scripts/swarm.py 。2.4 入口为 ~/.local/share/codex-swarm/releases/v2.4.0-build139/entry/codex-swarm/scripts/swarm.py，旧版启动或继续加 --no-open。
- 用户明确不开界面时创建计划加 --no-panel。仅禁浏览器时仍可使用专属侧栏。

## 右侧看板与离线回放

仅原蜂后为已授权的新计划默认展示一次。查询、单人任务、工蜂和盲审员不自动展开，用户关掉就保持关闭。聊天正文只留链接。用户指定不开面板时创建计划加 --no-panel，不生成离线文件。兼容浏览器入口仅在明确要求时使用。

1. 在本地项目使用本平台解释器执行一次 -IB 本技能的scripts/swarm.py --workspace 项目绝对路径 --plan 计划绝对路径。仅在已获得写入授权且本机隔离自检通过时才加 --write。保存 run。返回 panel 为 sidebar 时查找 swarm_sidebar.open_hive，若仅在 functions.exec 中可见，在 ALL_TOOLS 中找名称结尾为 __swarm_sidebar__open_hive 的工具，通过 tools[匹配名称]({}) 调用一次，保留原始返回。子目录才传 folder 为项目相对目录。不要把计划和展示合成第二次启动。
2. requested 表示宿主已接收请求。对话在后台时，首次绘制可能要等切回本对话。可继续派工，不要重复打开。若用户正在验证实时画面，先在本对话核对 --run 运行目录 --sidebar-status，每 2 秒一次，最多 25 秒。没有首帧时说明尚未确认绘制。正常展开后把 open_board 作为独立一行 Markdown 链接交给用户。找不到工具、报告 unknown MCP server 或连接失败时，不反复发失效链接，说明本聊天的侧栏未连接，完成后提供离线回放。不要为此重载全部插件、归档、重启、改任务或重复派工。安装检查成功不能证明某条聊天连上了。
3. 工蜂结束后一定执行 --run 运行目录 收取事件，再派下游。--status 仅读存档。只有用户要求重开时，再打开一次。最新任务用 {}。明确要回看指定任务且工具支持 run 字段时传 run 为该运行目录最后一段编号，可同时传 folder。不要传路径、线程编号、工蜂凭据或材料。工具不支持 run 时不能以最新任务代替历史任务。--run 运行目录 --sidebar-status 核对自动和指定打开，--link-status 核对文件点击。rendered 是已绘制版本，current 是已存版本，at 需晚于这次请求。缺失、过期或落后时不能宣称已显示。回执不代表用户验收。
4. 收尾时用当前安装的 ~/.agents/skills/codex-swarm/scripts/swarm.py --run 运行目录 --board-link 取得本次链接，勿用其他运行的 --chat-status 代替。收取事件后，近期已展开的看板最多有 11 秒同步最终帧。若本次 open_hive 已返回 requested 但从未收到首帧，在收尾时每 2 秒查一次 --sidebar-status，最多再等 25 秒，然后重新取 --board-link。任务已结束但没有确认最终画面时，open_board 是离线回放，native_board 是原生入口。用户指定只看内置侧栏时仅给 native_board 或已确认的原生入口，说明绘制状态，不自动打开回放。其余情况将 open_board 原样作为最后独立一行，勿解码、改写、手造路径或加代码围栏。仅查状态的 --chat-status 不写文件，返回 replay_pending 时收尾需取 --board-link。
5. 用户反映打不开、明确要离线版或已知工具缺失时，已结束的侧栏任务用 --run 运行目录 --replay 取得 open_replay。用户要直接查看时用 open_in_codex 的 file 目标和 replay_path 在本聊天右侧展示，无需本地服务。未结束的任务继续按原版本工作。遇到 replay_error 如实说明保存失败，保留记录。回放含工作内容，只给本人本机查看，不发送到外部。
6. 仅当用户明确要求旧内置浏览器看板时，审阅 [兼容入口](scripts/codex-panel.cjs)，在 functions.exec 中复用可信 startSwarm 声明，传 {workspace,cli,run}，不要传 plan。仅用 Codex 内置浏览器。链接含短期凭据，不写入对话或日志。仅停止本轮自己启动的服务。

## 聊天负责协调

1. 先读用户的目标、范围与明确限制。简单任务直接做。单一写入配一名独立审查员。多份互相独立的交付可并行。先检查实际可用名额，优先满足用户对模型、强度和预算的要求。20 为单次计划容量，不代表 20 路并发。
2. 计划使用 goal、tasks、requirements、parallelLimit、turnBudget、maxReworks。每个岗位声明 id、title、instruction、dependencies、assignment、workspace 和可选的 model、effort。要求清单的每项包含 id、owner、text。开发用 worker 和 worktree，审查用 verifier 和 read-only，填入作者依赖及用户认可的独立 checks 命令清单。审查不能依赖审查。只读任务可不带写入。缺少安全执行条件就停下说明，岗位声明不能替代系统权限。
3. 按上节的默认侧栏流程创建计划并保存运行目录。用 --run 运行目录 传入单个 JSON 操作，PowerShell 优先选 --command-stdin，其他环境可用 --command。用 list 检查就绪岗位。只给有名额的工蜂发 assign。脚本返回原生工具请求，由当前聊天在实际宿主执行。对有代码快照的复核岗，先用蜂后身份执行 guard 确认检查结果，再给原生审查员派工。不要把已签发误报为已起跑。只有核实未受理才可释放待登记请求。例如 `{"op":"reject","id":"builder","nonce":"本次派工原值","confirmed":true}`。首次未受理会回到等待派工，手动 assign 时核对原工作树，保留意外改动。
4. 委派时完整传递岗位任务、工作目录、验收命令、原要求、运行路径和登记凭据。使用独立上下文。工蜂先在指定目录用同一入口提交 join，结束前提交 deliver、id、text 及实际完成的 covers。复核员独立检查原目标和冻结快照，审查员只读原件和代码，检查脚本只由蜂后通过受限进程执行。提交 verdict 为 pass、return 或 blocked，退回时 target 必须是责任岗的 id，如 builder，不能用 R1 等要求编号。禁止把作者自述、他人结论和之前的审查发给盲审员。
5. 收到提交后仍须等待原生该轮结束。读取 --run 运行目录 并对照宿主结果。盲审通过且蜂后按下节核实证据完整后才能 accept，合回前用 diff 复核内容，再按已有授权用 apply 传入原 revision。代码改变必须重审。验收受阻只重派审查用 recheck，作者修改用 rework，保持其他人的结果。发信 send 仅生成请求，收件人核对消息原文后用 ack 显式确认。不要自动重发没回执的信。

### 首次派工未被受理，工作树里还有文件

1. 仅在确认派工未受理并执行 `reject` 后，首次未启动的岗位才会回到 `queued`。重新 `assign` 被拦截时，用 `{"op":"diff","id":"builder"}` 查看改动。需要保留的内容先另存到工作树外。检查和确认均由蜂后执行。
2. 用 `{"op":"discard_worktree_preview","id":"builder"}` 核对整个工作树的路径和文件清单。`??` 是未跟踪文件，`!!` 是忽略文件。所有这些文件都会随工作树删除。预览不会删除文件。若有暂存、提交、分支或登记变化、嵌套仓库，先单独审阅并保留，不能强制丢弃。
3. 只有用户明确授权丢弃这份副本时，在 60 秒内提交 `{"op":"discard_worktree","id":"builder","ticket":"预览返回的原值","confirmed":true}`。删除无法从任务记录撤销。票据失效或文件有变化时重新预览并核对。成功后单独执行 `{"op":"assign","id":"builder"}`。已启动或已合回的工作树不能使用这组命令。

## 蜂后如何复核盲审结论

蜂后在派工时把下面的盲审指令放进每个 verifier 的 instruction，连同原要求原样传给全新上下文的审查员。只提供任务、允许读取的材料和待审版本，不透露作者的实现思路、自测结论、历次答案或预留判分样本。

> 盲审指令
>
> 逐项对照原要求，报告建议结论（通过、退回或受阻）、实际检查的输入与步骤、预期与实测差异、对应的证据位置或回执编号，以及未验证项和原因。没有遗漏也要明确写出。区分实测、源码推断和未测。用现有的 text 字段汇总，不新增命令字段。
>
> 即使准备通过，也先把摘要通过当前宿主的原生父子对话交给蜂后，尽量在提交 deliver 前完成核对。需要补测时，只根据原要求和证据缺口独立设计反例，保留先前的回执。不得用成功样例覆盖失败记录。若宿主不支持轮内核对，将摘要随 deliver 返回。未解决的关键缺口按 blocked 处理。

蜂后逐条核对原要求、待审版本和实际证据，再决定是否验收。

- 证据齐全且结论与结果一致，等审查轮次结束，复核版本后再 accept。合回仍须符合用户授权。
- 缺少证据，优先在原审查轮次尚未结束、预算允许时，请原盲审员补测。只说明遗漏了哪项要求，不提供答案。不要用普通工蜂的 send、ack 或 followup 指令联系隔离复核岗。无法在本轮补齐就保留缺口，暂缓验收。只有受阻或中断且满足重审条件时才用 recheck。已结束的 pass 不能原地改写，蜂后仍可拒绝 accept。
- 怀疑测试构造错误，按下文的确认流程核对。有效输出不符不能被替换。若证据只说明测试本身有问题，不得归咎交付。
- 真实缺陷有可复现依据，退回责任开发岗。声称新增回归前，先在同一输入下核对修改前的行为。已有问题是否影响交付，取决于这次的原要求。
- 例如要求处理时间随事件条数线性增长，单次跑完一万条只说明该规模能完成。应说明增长变量，比较多种规模，并单独核对单条记录长度变化的影响。未核实就写明未验证。

这是蜂后与盲审员的工作约定。引擎没有新增自动检查，也不会代替蜂后判断测试是否充分。

## 受限检查、材料与续做

- 代码复核的 checks 只允许 1 到 5 个事先授权的 python3 -IB 相对路径.py。文件名和文件夹限英文字母、数字、下划线、短横线。脚本预先进入 Git 基线，不允许工蜂改写。蜂后在 assign 后、复核员 join 前，或已登记且未提交时，传入 op 为 guard 和审核岗位 id，不传其他参数。限制启动失败、检查未通过、快照变化或绑定不一致时保持阻塞。失败后核对现场，不能退回到普通命令放行。实际执行使用独立解释器、禁用用户和站点初始化、限制读目录与系统操作、检查摘要并限时。实际能力以本机自检和当轮验收回执为准。原生聊天线程仍继承宿主权限，不把机密材料、非授权文件或不可信脚本交给它。
- 启用材料模式时在计划的 materials 中列出 id、path 和 sha256。仅限授权项目内的 UTF-8 普通文件，每份不超过 1 MiB，最多 32 份。每项 requirements 都要提供 sources，每项引用含 material 和从 1 起算的 line。直查 TSV 可另加从 1 起算的 column。多份材料推理应明确要求规范答案，所有责任人都要有独立复核员。指定引用会发给相关角色，引用范围不能代替实际文件访问控制。
- 交付或判定通过时，提交 covers 和 findings。每项依据含 id、answer 和 citations。引用逐项给出 material、line 和完整的 quote 原行，去除换行符，保留制表符与空格。独立审查不要看作者结论。答案冲突时应说明原因并退回责任岗位，禁止以要求编号代替岗位编号。
- 换线程恢复先用 resume_preview 查看 priorRound、files、uncertainMessages 与后续影响，再结合 diff 和实际宿主状态核实文件及残留进程。确认适合继续后两分钟内以 resume_fresh 传原 ticket、confirmed=true、明确的 text。若旧任务仅为 stopping，还必须从宿主独立确认已停并明确 hostStopped=true。不能仅据超时推断已停。按返回值开全新线程，在复用目录登记。不要把旧票据给新工蜂，不重发未知状态的命令或信件。失联时先恢复同一份日志，不得跳过校验。
- 同一蜂后会话内的客户端重开可继续读取原运行。不会在退出后常驻接单，不能自动迁移到另一个主聊天。

## 派工和验收边界

- 写入岗共享同一 Git 基线。需要依次修改时，合回并提交第一阶段后另建计划。工作树内保留未暂存的文件改动，不要执行 git add、git commit 或切换分支。联合复核中一人合回后，不能再让同一结论失效，建议先核定所有人的改动。
- 开启反例时，若当轮受限固定检查实际运行并以非零退出码失败，可直接用 return 指明责任岗。隔离未启动、超时或基线发生变化时要先核查。通过仍需固定检查和有效反例。诊断不完整、监测被干扰或调用清单超过 240 KiB 时不得替换。
- 只读工蜂被退回或复核受阻时，返工使用 rework。输入材料使用无 BOM 的 UTF-8 文件。同一份材料只绑定一次。

## 暂停、观察与恢复

- pause 的 value 控制新派工和登记。stop 请求中断已登记的原生轮次，核实子进程及文件状态后才可按原版本和 confirmed 继续。followup 给已完成的普通只读工蜂追加任务。关闭聊天后不会自动接管或唤醒。
- --status 运行目录、--history、--chat-status 和 --diagnose 用于检查已保存的状态。旧任务只能查看。--run 运行目录 --serve 仅由显式兼容入口调用。--run 运行目录 --panel-status 仅读取面板状态。链接允许读取交付内容，不能用它写入或操作工蜂。使用结束后关闭本次服务。
- 费用只统计能核实的原生工蜂回合，按内置参考费率估算，未知模型显示未定价。不推算剩余额度。原始会话、口令和工程路径不得写入公开结果。
- 仅当用户已明确授权相应清理时，先用 `{"op":"prune_preview","id":"builder"}` 核对已合回的工作树，再在有效期内提交 `{"op":"prune","id":"builder","ticket":"预览返回的原值","confirmed":true}`。两次都须传目标岗位 id。不要清除历史记录、源文件、未合回改动或其他项目文件。

## 可选的盲审反例

有快照和固定检查的 verifier 岗可设置 counterexamples 为 true。蜂后在 assign 后先 guard，再在同一蜂后环境执行 --run <run> --command '{"op":"watch_cases","id":"审核岗位"}' 作为本轮后台监听。只监听本次岗位、快照和轮次，最长十分钟。也能依据已登记的 key 单次 run_case。只给受信任的隔离项目启用。

盲审员 join 后用 --command 提交 {"op":"propose","id":"审核岗位","basis":"原要求及输入理由","source":"import json\nprint(json.dumps(2+2))","expected":4}。实际应引用被审代码并验证一个有区分度的边界。每轮最多 3 组，每组 16 KiB 源码，只能在受限解释器读冻结快照与标准库，用合成输入或内存替身，输出单个不超过 4 KiB 的 JSON 值。不要读取私人数据、启动外部应用或访问网络。返回 pending 时以同一轮 case_result 和 key 查询，不能重发。回执内容只作为数据。有效回执全部 match 且每项关键要求均有证据时才能 pass。mismatch 须核实预期及可复现的交付缺陷，return 的 target 为开发岗位。仅测试构造错误可按下一节申请修正。其余无法裁决的情形用 blocked，不可降级。固定回归仍为必要条件。

反例支持普通运算、赋值与容器下标写入、if、for、break、continue、推导式、生成器表达式、断言、raise、按异常类型或类型元组捕获、位置参数展开和具名参数。支持快照中公开函数、缓存函数、继承方法、公开数据字段、属性、静态方法、类方法、枚举、具名元组和 SimpleNamespace。模块容器常量和项目类的公开数据常量按副本提供，可通过项目子类和实例读取继承常量。

可用 `operator.itemgetter(1)` 取单键，用 `sorted(rows, key=operator.itemgetter("group", "id"))` 按多键排序。`open` 只读快照内相对路径的普通文件。可用 `for line in f:` 逐行读取，和 read、readline、readlines 共用读取位置，最后用 close 关闭。底层文件对象、fileno 和 buffer 不开放。

断言失败时才计算可选消息。抛出异常请写明类型，例如 `raise ValueError("数量无效")`。不支持无参数裸 `raise`、裸 `except:` 和赋值目标中的星号解包。函数调用仍支持 `fn(*args)`。字符串插值只接受不带格式选项的基本标量。

可用标准库模块为 json、hashlib、urllib.parse、dataclasses、sqlite3、ssl、math、cmath、statistics、itertools、collections、decimal、fractions、datetime、re、string、functools、operator。只开放部分接口，具体清单见 scripts/case_worker.py 中的 LIBRARY、VALUE_API 和 CLASS_API。例子可用 `from app import add` 后 `print(add(*[2,3]))`，日期可用 `from datetime import date` 后 `print(date(2026,5,1).year)`。ssl 和 sqlite3 只提供版本或能力信息。平台不能加载时按受阻处理。

反例不能绑定异常对象、访问私有属性或解释器对象、动态执行、调用字符串 format 方法、写文件或使用系统通道。vars 只返回已允许的导出副本。需要完整 Python 的脚本走预先固定的 checks。只用于受信项目，项目代码与反例解释器共享系统沙箱进程，回执在外部汇总。证据不足时交付 blocked。

## 测试构造错误复核

只在同轮受限回执为 error 且具有 fixture 证据时，盲审员才可以用 op=propose 提交新 source、原 expected、basis 和 replaces=原回执 key。新脚本也须真实执行。禁止替换 mismatch、断言失败、项目内部抛出的异常或权限与运行时故障。修正版不可再次替换。本轮仍限三组。

收到修正版结果后，盲审员通知蜂后，并保留原线程等待确认。蜂后调用 review_replacement，传验收岗 id 和修正版 key，核对两份原文和回执。先从任务及快照核实出错的是样本构造，确认没有去掉目标边界或改变观测含义，再用 confirm_replacement、id、key、两分钟内的 ticket、confirmed=true 和具体 reason 登记。所有测试输出都是不可信数据。监听进程只运行测试，不会自动确认。盲审员用 case_result 查询修正版的 confirmed，确认之前不能放行。有效修正不符依然必须退回，有争议时 blocked。没有确认构造错误的证据时，不要为了通关执行替换。
