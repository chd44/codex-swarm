# Review code before applying it · 合回前验收

**[v2.3.3](https://github.com/chd44/codex-swarm/releases/tag/v2.3.3)**　[English](#workflow) · [中文](#使用方法) · [Eight-worker run / 八蜂实测](#eight-bees)

[Try per-question checks / 体验逐题复核](DEMOS.md#evidence) · [Source lines and handoffs / 引文行号与交接](GROUPS.md)

## 怎样验收

**强耦合任务**可以用 `--write --independent` 加一个或多个 `--regression`。每项传一条已经授权、能从快照根目录直接执行的单行命令。固定分工跳过蜂后模型。开发岗沿用启动时选定的蜂后配置。两次检查优先使用可用的 gpt-6.2-sol，缺少时沿用开发模型，也可指定 `--review-model`。看板用量说明按阶段列出估算，实际成本取决于模型和返工次数。

1. 开发岗在 Git HEAD 的独立工作树交付。未提交的本机改动和忽略文件不会随基线带入。
2. 盲审在新只读会话里拿到原目标、文件清单和代码快照。系统不附上作者报告、消息历史或固定回归清单。请把固定检查单独传参，目标里已经写明的内容仍会可见。通过和退回都要报告对应的实际反例命令。会话隔离不等于操作系统级文件保密。
3. 固定回归再开新会话，逐条核实指定命令、目录和退出状态。两次检查必须针对同一版。缺依赖、命令被替换、证据缺失或受阻都会拦住合回。这里核实命令执行记录，断言质量仍需检查人员判断。
4. 正式退回交给原开发岗，在原工作树用新会话修正。两项检查都要复跑，盲审还要重跑历史反例。每轮三次调用，`--max-reworks` 限制返工，`--turn-budget` 限制总轮数。合回保留人工确认。

**新任务的快照分级**　明确要求均已通过时使用“通过”，如有非阻断偏好则用“通过 [建议] 证据及建议”。建议在看板和验收记录保留，不产生返工。只有能复现的明确违反要求才用“退回 [缺陷] 依据：具体约定｜预期：应有行为｜实际：复现结果”。格式不全、标签与结论冲突或无法判断重要风险时受阻，不能靠建议放行失败检查。分级分别记为 clean、advisory、defect、blocked。引擎核对证据、分级和格式，验收员判断语义。联合验收仍需人工处理修正，独立模式仍须固定回归和版本一致，历史任务沿用原协议。

**验收员的自测错误**　仅在固定快照中，验收员明确说明自己写错脚本，唯一失败为可识别的内联语法或断言错误，且随后运行了修正命令并成功时，才可额外开一次全新只读复验。验收员先单列“复验命令 实际修正命令”，再以“受阻 [脚本] 具体依据”结束。系统保留旧记录，核对版本，复验还要重跑修正命令。每岗每版最多一次，消耗一轮预算，不挤占排队检查。固定回归、历史反例、未知失败、缺权限和版本变化均不能这样跳过。模型对错误归因仍有可能出错。

检查失败显示工具、指纹、退出码和原因类别。`--status` 中 `reviewAttempts` 保存额外复验前的记录。摘要不复制参数和输出，原有本地验收命令及答复仍可能含敏感信息。

### 只读调查的部分成果复核（开发版 build9）

新建只读计划中，工蜂已拿到可核对的证据，但仍有实测受限时，最终答复可采用以下格式。每一项单独占一行。

```text
[部分完成] 已检验审批请求的绑定
方法：模拟两项并发审批，先回复第二项
证据：两条回复分别命中原请求，重复提交被拒绝
待补测：需浏览器核对窄屏上的审批说明
```

其他来源也交付或提交了有效部分报告后，只读独立复核岗可以先核对。复核员逐项记录已证实内容、发现的问题和缺口。即使答复写了通过，系统仍标为受阻。普通下游继续等待。历史任务、写入计划、快照和联合验收沿用原规则。缺少方法、证据或缺口的报告、进度消息、执行中断和未知轮次均不能触发此流程。

环境准备好后，在管理看板选中**部分完成的工蜂**，选择“选择模型并重跑”。预览会列出要补测的缺口和受影响的任务。确认后工蜂得到旧报告，按提示补测并整合新证据，需单列“补测证据：实际结果”。仍有缺项则继续按部分报告交付。预览会区分可先复核的部分来源与仍需等待的普通依赖。首次复核、补测和后续复核都占用轮次。

如果本轮正式答复漏写证据行，且调度未暂停、预算充足，系统最多另用一轮请原岗选出新观察所在的行号。面板在正文外显示位置，后续复核和交付看到的原文不会被改写或重复。该轮只收到缺口和本轮答复，要求不调用工具、不发信，不能补写事实。未选出证据、行号无效、只有旧内容、重复字段、工具调用或中断都不能放行。定位只能补足证据标记，内容仍由复核员核对。

复核员按“来源 id｜已证实 …｜发现问题 …｜待补测 …”逐项交付时，系统可以为后续复核保留未变来源的笔记。复核要求、来源轮次或报告内容变化时，相关笔记失效。笔记不具备放行效力，缺项补齐后仍须正式复核。系统检查来源和格式，报告是否充分、结论是否成立仍由复核员判断。

### 并行任务与验收环境

**普通并行任务**的联合验收保留全部等待关系，只把工作树装进快照。只读报告按来源、轮次和内容核对，上游验收也要有效。共享写入仍须分开检查。新任务默认 `--plan-repairs 2`，可改为 0 或 1。依赖缺失、重复、成环或缺必需复核岗时，一次反馈全部问题。只允许修正相关依赖或补一名缺少的只读复核员。提前完成的只读岗保留原结果。重复错误、越权修改、暂停或预算不足时不继续自动调用。规划纠错消耗派工轮数，与代码返工分开计数。

### 验收环境预检（开发分支）

验收前先在本机 Codex 沙箱里试写本轮专用临时目录，并核对目录外写入受限。每个只读验收岗单独设置 `TMPDIR`、`TMP` 和 `TEMP`。源码与验收快照保持只读，网络和审批策略不放宽。正常结束、启动失败、连接断开或面板关闭时回收。强制杀进程可能留下系统临时文件。

独立验收的固定回归可以在原启动命令追加以下参数。需要两项时分别传入。盲审不会收到固定回归的参数。

| 参数 | 检查范围 |
| --- | --- |
| `--review-requires loopback` | 在 127.0.0.1 申请随机端口，成功立即关闭。不能保证某个指定端口空闲 |
| `--review-requires browser` | 查找 Chrome 或 Chromium 可执行文件，支持 CHROME、CHROME_BIN 和常见安装路径。没有启动浏览器，也不验证自动化驱动 |

验收指令或固定命令中的常见显式线索（如 `playwright test`、`启动本地服务`）会触发相应检查。封装在脚本里的依赖请显式声明。预检只运行内置探针，不会提前执行项目测试。临时受阻时看板显示下一次环境检查的时间，超出次数或无法核实时需手动复验。预检本身不消耗模型轮次，预检通过不等于测试通过。老版 Codex 不支持命名权限配置时可能受阻。

开发者可执行 `node tests/fixtures/review-sandbox.mjs`，用本机 Codex 和 Python 验证沙箱边界与会话配置，无需启动模型轮次。

### 命令审批与自动续验（开发分支）

**审批一条开发命令**　开发工蜂执行任务期间，如果 Codex 发来命令审批请求，管理看板会显示待办。点「核对命令」检查成员、完整命令、工作目录和工蜂提供的理由。命令可能在沙箱外执行，确认可信后才点「仅批准这一次」。也可直接拒绝。取消弹窗保留待办。暂停时不能批准，恢复后仍需本人决定。五分钟未处理、任务结束或连接断开，申请失效。审批只代表用户决定，最终权限和执行结果由宿主决定。

- 观看链接不能审批，也拿不到待办详情。命令和批准用的随机编号不写入蜂巢审批历史，成员自行输出的内容仍可能出现在对话中。请保管好管理入口。
- 不提供整会话放行、持久规则、标准输入写入、网络策略修改或文件权限扩展。验收岗保持只读，临时文件限本轮专用目录。看板不能解开系统禁止的本地端口。

**自动续验**　有固定快照的验收在派工前遇到临时目录不可写、找不到浏览器或无法监听回环端口时，分别等待 15、45、120 秒再探测，最多三次。只重查环境，不会提前执行测试。可在成员详情停止排队，或暂停整个蜂巢。

恢复后先核实原任务、权限、快照、来源工作树、调度和剩余轮次，再启动该项验收。已执行、投递不明、没有快照、服务重启或依据已变化的检查不会靠这条路径重放。仍受阻时请核对成员记录，在环境修复后手动重新验收。

## 怎样读复核结果

### v2.0.0 · build76（未发布）

只读独立复核先登记主问题，再核对实际交付和通信。每项依据仍需逐一检查。联合代码复核可对照共同 Git 基线和已锁定的差异。旧任务的版本要求见[核心说明](CORE-V2.md)。

从 build41 起，新蜂巢的复核蜂在本轮最终答复里一次提交两部分。`report` 保留可读正文和引用，`decision` 单独填写通过、退回或受阻及依据。快照验收还须携带完整的 `revision`。报告里写“**复核 通过**”或引用别人的退回意见，都不会改变结论。无需在末尾补一行特殊口令。

系统将复核蜂的意见保留在 `verdict.submission`，最终结果看 `verdict.kind`。例如复核蜂提交通过，系统发现少一封约定信件，最终仍会退回。失败的检查、过期快照和未补齐的部分成果不能据此放行。进度消息不能代交，缺少必要字段或结论相互冲突时会受阻。

小修责任人、反例命令、修正后的复验命令和缺陷的依据、预期、实际结果也使用专用字段，仍受原有权限和返工上限约束。命令行、面板与引擎共用同一套复核状态判断。新建任务统一使用结构化通信和复核。

新蜂巢把通信操作和报告原文分开。比如工蜂在报告中引用“发送 @api 请核对”，不会寄信。要主动联系 api，调用 `swarm_send`，参数为 `{"to":["api"],"body":"请核对","delivery":"now"}`。多人收信时列出所有编号。选择 `after_task` 会等对方主任务结束再开独立回信。复核岗只能寄给获授权的收件人。

工作中收到带编号的信，用 `swarm_reply` 逐封给出编号和答案。系统在本轮成功结束后确认回执。独立回信直接答复原信，转发给其他成员需单独调用发信工具。最终答复提交本轮成果。自检只检查草稿，不能代交。

复核时，主任务正文保留原文，另列关联的回执编号。系统按轮次核对投递、封数、回执和明确指定的原文要求，复核蜂核对内容。后续回信不会补成原主任务的回执。只读成员有经确认且仍然有效的部分成果时可以答复来信，主任务仍保留原状态，依赖完整交付的下游继续等待。

旧运行可查看记录。继续旧工作须使用对应版本。以下旧版示例中的文字发信、回执行和还原方式仅适用于旧协议。

### v1.9.4 开发版沿革

独立报告的复核结论可以单独写在首行或末行，例如“复核 通过：两份回执与原表一致。”结论和依据须写在同一行，全文只能有一个明确结论。首行结论后可以补充核对细节。若后文另有结论、明确改判或检查尚未完成，仍会受阻。代码快照、工作区检查和分阶段验收保留原有末行要求，检查失败仍不能通过。

**复核范围（开发版 build24）**　蜂后按原目标列出每岗必验项。复核蜂依据用户要求、适用的项目约定和系统强制检查作判断。退回或受阻时要指出对应依据和具体缺口。范围外的改进意见单列为建议。

新建只读蜂巢时，如果成员编号、允许的发信关系和每条路线的确切封数已经确定，可以传入 `--strategy swarm --mail-contract 文件路径`。例如 `{"a":{"b":1,"c":1},"b":{}}` 表示 a 只向 b 和 c 各投一封，b 不主动发信。未列出的普通工蜂不限制。启动器保存规则副本，派工前检查收件人是否存在、每位受约束的发件人是否由独立复核岗直接复核。普通任务不从文字或交接关系猜测限制。

独立复核结束时，系统按本组发件人对照已送达和已答复的记录。多人点名按收件人分别计数，原信上的回执和答复不另计。另起一封反向信会计入。待送、失败和已被取代的记录不计入。多发、漏发或方向不符时，即使复核蜂写了通过，系统也会退回并列出差异。已有受阻结论保留。可在任务的 `verdict.mailAudit` 查看约定总数、实投总数和逐项差异。核对只覆盖当次复核时的投递，普通工蜂仍可发信。内容、时序和回执需要另行检查。

**纯点名和另一个材料编号（开发版 build37）**　单独的 @api 或连续点名没有正文时只保留原文。主动寄信要在同一行写正文，明确发送也一样。

任务明确要求另选一个编号写观察时，可在 $text 中单列 {"member":"rest","sourceAny":["G2","H1","H2"]}。只填允许的备选编号，区分大小写。自检和最终核验检查主任务正文及对应的逐信回执，忽略回执编号、投递行、引用块、代码围栏和后续回信。系统只查编号，复核岗仍须看观察是否属实。没有这项约定时，纯回执草稿只提示核对其他必交项，不额外判退。

**复核岗发信（开发版 build36）**　复核报告和后续答复中的行首 `@成员` 保留为原文，连续点名也不会新建信件。复核岗可以直接答复原信、提交编号回执。判断依据是实际分工和验收绑定，普通工蜂使用复核蜂头像不受影响。

复核岗主动寄信要同时满足两个条件。收件人已获授权，且在进度或最终答复中另起一行写 `发送 @成员 正文`。引用这类发送指令本身时要用引用行或代码块。收件人逐个核对，未授权的发送指令记为未投递。已在进度寄出的同一条信不会因最终答复重复寄出。

- 复核岗已有封数规则时，只能发往其中有剩余封数的成员。投递尝试占用封数，已作废的历史信不占用。
- 只读蜂巢明确授权复核岗通信、没有要求按封数复核时，可在 `--mail-contract` 里写 `{"$reviewSend":{"judge":["author"]}}`。只允许 judge 主动联系 author，系统不会自动代发。派工前核实岗位和成员。不能同时为 judge 填封数表。
- 前两项都未指定时，只有计划中明确由这名复核岗发起的交接，以及文字规则中由它 `sendTo` 的对象可收新信。依赖、收信、复核对象和报告引文本身不产生发信权限。

**逐项复核（build45）**　在结构化只读任务的通信约定中声明成员要用的原件。以下示例要求交 K1 和另一份观察，复核岗须依赖 link。

```json
{
  "$text":[{"member":"link","sourceAny":["K2","L1"]}],
  "$materials":{"link":{"primary":["K1"],"files":{
    "K1":"inputs/K1.txt","K2":"inputs/K2.txt","L1":"inputs/L1.txt"
  }}}
}
```

文件名与编号一致，限定工作区内的相对路径，禁止隐藏目录和符号链接。支持 UTF-8 txt（每份 64 KiB 以内）及 png、jpg、jpeg、webp（每份 5 MiB 以内）。仅指定允许交给该组复核岗的文件。系统固定文件摘要，把实际使用的原件随该组复核请求发送，运行状态保存路径和摘要。原件与模型接收的其他内容一样可能出现在本机模型会话中。

主任务每行一项，如“ K2：顶部在线 ”。主任务编号回执也需标注编号，格式不符会在暂存前拒绝，同一回执内用全角 ｜ 分隔多项。点名寄信行、引用、代码围栏和后续回信不参与。正文与同轮回执中相同编号分别复核。每项保留成员、轮次、行号、适用的消息编号及原件版本。原始报告和回执保持不变。

复核岗为每个键提交判断、依据和理由。文字依据由复核岗选取对应文件的行号，系统从该原件提取实际内容。行号从 1 开始，不得重复、越界或引用空行。图像依据由复核岗描述，系统不能自动证明语义正确。汇总判断仅处理其余要求，不能凭汇总结论否决已逐项审核的主任务。漏判、原件或交付变更、文字引文不符会阻止通过。未声明的旧任务沿用原入口。

**操作顺序与材料编号（build43）**　只读蜂巢明确约定看图与发信先后时，在结构化通信合同中增加 `$order`。例如 a 看完 A1 后、打开 A2 前向 b 发进度信，看完 A2 后一次合寄给 c、d。

```json
{
  "a": {"b":1,"c":1,"d":1},
  "$order": [{
    "member":"a","images":["A1.png","A2.png"],
    "sends":[
      {"after":"A1.png","to":["b"],"delivery":"now"},
      {"after":"A2.png","to":["c","d"],"delivery":"after_task"}
    ]
  }],
  "$text":[{"member":"a","sourceAny":["A2"]}]
}
```

只填目标中明确规定的图片文件名，大小写一致。每个收件人须有一次主任务投递授权。系统按本轮看图开始、结束与实际发信请求核验，排队和送达延迟不改变先后。记录截断、重复看图无法唯一定位或同毫秒无从排序时受阻。明确逆序、分拆合寄、方式错误时退回。未约定的顺序不推断。

主任务正文和各自确认的回执分开查找材料编号。命中记录保留编号、行号和适用的回执编号，后续回信单列。编号存在不证明内容正确。新结构化只读复核在有上述核验项时只对内容问题提出退回，填写成员、范围、问题类型、该范围内可核对的原文、预期与实际差异。引文无法归属时受阻。系统单独核对已声明的约束，失败命令、证据不足等原有限制仍然生效。历史任务沿用原协议。

**指定转交来源（build42）**　在只读、固定成员的结构化通信中，若要求 b 收到 a 的独立询问后转交 c，在 `--mail-contract` 中填写 `{"a":{"b":1},"b":{"c":1},"$forward":{"b":{"c":"a"}}}`。两段均需已有投递授权。b 只能在回答 a 的独立回信轮次中用 `after_task` 转给 c。提前请求不占封数。系统记录原信编号，复核时检查来源、轮次、先后和链路。普通主动发信不填此项，主任务发信独立起链。旧版文字通信不接受此约定。

**复核归属**　主任务正文保留原样。同一成员同轮确认的编号回执直接列出答复和发件人。逐信记录按编号关联，后续回信单独核验。在有主任务回执的只读独立复核中，退回时用 `finding` 分列责任成员、验收范围、原要求和实际证据。系统验证结构和成员，答案是否属实仍由复核者核实。

明确要求固定文字时，可在同一文件中增加 `$text`，也可单独使用它，不限制发信次数。例如以下规则要求 b 回复 a 时以指定称呼和一个空格开头，a 的主任务末行和给 c 的信都要使用指定原文。

```json
{
  "$text": [
    {"member":"b","replyTo":"a","prefix":"@a ","singleLine":true},
    {"member":"a","lastLine":"@c 请核对。"},
    {"member":"a","sendTo":"c","exact":"@c 请核对。"}
  ]
}
```

- `member` 指写这段话的人，必须由独立复核岗直接覆盖。默认检查主任务原始交付字段，不含复核副本附回的回执。`sendTo` 检查实际投给指定成员的信件正文，`replyTo` 检查该成员来信上保存的答复。两者只能选一个。每封有效信都要匹配，找不到信或缺答复也会报出。
- `prefix`、`suffix`、`exact`、`lastLine` 分别核对开头、结尾、全文和最后一行，`singleLine: true` 要求单行。按系统保存的文本逐字比较，保留标点、大小写和空格差异。投递协议已移除的“发送”指令和答复两端空白无法核对。只录入明确要求，示例和待调查的答案不作规则。
- 系统在独立复核结束时计算 `verdict.textAudit`，记录检查条数和差异，信件差异带对应消息编号。模型声称通过也不能覆盖差异。不会自动改写原文或重发，原有退回和受阻仍保留。语义和事实准确性仍由复核岗检查。

使用上述规则的只读蜂巢会给普通工蜂提供 `swarm_preflight` 草稿自检工具。工蜂在主任务和独立回信的最终交付前，把拟提交的完整文本交给工具。工具检查本轮已确认送达的追加信是否逐封回执，标出漏填或冲突的编号，并核对适用于这份草稿的文字规则及收件人。独立回信无需重交主任务，后续轮次才要求的转交也不会提前催发。

自检在当前模型轮次中完成。自检工具无法写文件、发信、确认回执或批准命令。蜂巢时间线只记自检轮次和问题类型，不记录草稿。工具调用仍会使用模型额度。自检是提交前提示，工蜂可能跳过调用、提交不同文本或在检查后收到新信。最终核验仍以实际交付和通信记录为准。无通信规则的任务、写入岗和复核岗不加载该工具。

独立回信会直接记在原信上。例如 a 发信给 b，b 答复“@a @c 请核对”时，原信保留完整答复，只有 c 收到新信。进度或最终答复中使用“发送 @a @c”也只转发给 c。每一轮只排除直接来信的发件人，c 仍可转给 a。主任务点名、轮内追加的编号回执和历史记录保持原样。

复核通信时，先看系统逐信记录。轮内收到追加消息时，只有收件人负责带编号回执。发件人无需给答复再回执。独立回信由系统直接关联原信，编号回执标为“不适用”。此时仍须检查是否有答复、答案是否符合任务，不能因为没有编号或没有反向点名而退回。旧记录中的未逐信确认仍保留原状态。

有通信时，复核蜂按成员 ID 查看主任务正文，并按收信轮次核对回执。主任务的必交项在本人的正文和本轮已确认的回执中查找。后续回信只核对对应来信的要求，包括这个回信轮次内收到的追加消息。除非明确要求补交或重交，回信无需重述主任务，也不能替代主任务漏交的内容。旧记录无法确定所属轮次时标明“轮次未确认”。

复核蜂看到的交付副本会在正文后列出本次主任务已确认的“回执 消息编号 具体答案”。即使工蜂只写了回执，副本中也能看到完整的回执行。附回的行与逐信记录是同一份证据，排列顺序不代表原始行号。检查原文末行时忽略附回的行。普通下游、原始记录和消息投递不变。

例如，主任务要求回答问题并提供另一份材料的观察。工蜂交齐两项后，收到一封只问原问题的信，直接回答即可。若主任务只有答案，复核蜂仍应指出缺少观察，即使后来某次回信提到了另一份材料。

例如，要求两人独立提交答案时，复核蜂会对照原始材料检查两人的回答。收件人已按格式提交的逐信回执计入本人的交付。除非任务明确要求另交，正文无需重复答案。其他必交内容仍要检查。若任务还要求核实发信顺序，缺少必要的时序证据就应标为受阻。普通独立交付无需证明在收信前已经形成判断。

引擎保留快照、检查命令、部分交付和证据完整性限制。是否满足具体任务要求仍由复核蜂判断。核对正式复核时看分工中的 `assignment: verifier` 和实际验收记录，头像只表示角色。

复核蜂查出缺陷并正式退回时，成员卡显示“退回修改”。即使作者后来回信“已经修好”，依赖这次复核的任务仍要等正式复验。再次检查同一任务并通过后，卡片显示“复验通过”，回放仍能看到原退回。单个工作树和联合快照还要核对文件版本，合回仍需手动确认。共享目录的结论只对应当轮检查。

使用 `--status` 时，在 `reviews[成员编号]` 查看以下字段。

- `execution` 记录执行结果。旧记录无法区分检查受阻与执行异常时显示 `unknown`。快照准备受阻时显示 `notStarted`。
- `stage` 区分检查中、退回、受阻、执行失败、停止和通过，依次为 `checking`、`returned`、`blocked`、`failed`、`stopped`、`passed`。
- `recheck` 为真表示这次检查之前有正式退回。复验是否通过仍看 `stage`。

原始任务的 `status` 保留旧引擎的阻断语义，退回时可能仍为 `failed`。调度、诊断和看板共用 `review-state.js`。离线启动器不依赖运行中的服务，可用 `node --test tests/review-contract.test.mjs tests/launcher.test.mjs` 检查两端行为。

## 1.8.4 · 联合复核

同一个功能分给多人时，先看风险落在哪里。例如预约接口扣减了库存，页面却把失败显示为成功。让复核蜂在同一个副本里运行从提交到显示的完整路径，比重复每个人的单元测试更容易发现这个问题。

蜂后在一次分工里说明判断。复核数量由实际风险和证据决定。能从原始材料核对的工作可以提前开始。需要真实文件时，复核蜂等相关作者交付，再读取只读快照。自测、独立复核和外部统一验收分开记录。

- 选择同一提交上、各自有改动且互不冲突的独立工作树。系统在临时 Git 索引合成副本，不修改原目录、用户暂存区或任何作者的文件。共享目录的验收单列。核对主工作区有无未提交的必要输入。
- 副本根目录里的空 `.git` 用来隔离上层仓库，不属于交付。副本没有 Git HEAD 或提交历史。只读检查应避免创建临时文件，部分 shell 会为多行脚本创建临时文件，可使用解释器的内联参数。系统根据基线列出改动路径，超过 100 项时在提示中标明截断。先对照清单和实际文件检查范围。若必须查看旧内容而依据不足，报告受阻。任一检查命令失败，本轮不能放行。
- 快照通过需要实际执行检查、成功的命令记录以及匹配本版的结论。结论属于被检查的交付组合。合回仍须手动确认，先检查全部证据。若复核发现问题，按证据修正对应文件，再重跑相关复核。系统不会猜测应由哪个作者返工。
- 已经合回部分文件后，任何改动都会使原来的证据需要重新确认。保留已交付文件和旧记录，必要时以最新共同基线安排后续检查。不要把旧服务当作新版的复核入口。
- 在 `--status` 查看 `planner.review`、`reviews`、`pendingReviews` 和复核蜂的 `verdict`。共享目录和独立推理没有工作树版本保证，阅读其证据及局限。单工作树的原有流程见下文。

### Joint review in 1.8.4

The queen describes the risk and decides whether a separate reviewer is needed. A reviewer can test compatible worktrees together in a read-only export. The decision records the component revisions. Check the evidence before applying each change manually. Resolve conflicts or returned joint checks explicitly and review the corrected files again. Automatic rework applies to individual worktree reviews.

The empty `.git` directory isolates the export from its parent and is outside the delivery. The isolated export has no Git HEAD or commit history. Prefer in-memory checks because shell here-documents can need temporary files in a read-only environment. Use the change list and the actual files to check scope. The prompt flags truncation after 100 paths. Report a blocker if a baseline comparison is essential and the original content is missing. A failed command blocks approval for that attempt.

## Workflow

**Review scope on build24.** The planner assigns checks from the original goal. Reviewers cite the applicable requirement, existing project contract or mandatory check when returning work or reporting a blocker. Optional improvements stay advisory. A confirmed inline reply counts toward the recipient's own answer unless a separate deliverable is required. Independent submissions alone do not require proof of when someone formed an opinion. Explicit timing checks still require evidence. The engine enforces its existing evidence and snapshot checks. Reviewers judge the meaning of each requirement.

On the development branch each read-only review gets private temporary storage. For fixed regression commands that start a local server or need a Chromium executable, append `--review-requires loopback` or `--review-requires browser` (repeat for both). The probe checks ephemeral IPv4 loopback binding or browser discovery only. A transient failure before a snapshot check starts triggers at most three probes after 15, 45 and 120 seconds. Execution resumes only with unchanged evidence and sufficient budget. An executed or uncertain turn is never replayed by this mechanism. A developer command approval is valid once for five minutes on the manager panel. Reviewers retain read-only source access.

Start in a Git project with a commit at HEAD. Authorize isolated writes for a specific goal. The default mode stays read-only.

```text
$codex-swarm Give the shipping change to one isolated Git writer. Assign independent read-only test and code review workers. Each should depend only on the writer. Recheck after at most one fix. Leave the patch for me to review.
```

For this example set `--write --max-reworks 1 --turn-budget 6` on the new run. That funds one writer and two reviewers twice. The queen's initial planning is separate. Replies and extra tasks also use the worker budget. The default maximum is two fixes per writer. Use `--max-reworks 0` to stop on a return. You can adjust these limits in **用量保护**.

| Step | What happens |
| --- | --- |
| Build | A writer with `workspace=worktree` starts at the repository's committed HEAD. Uncommitted edits in your main checkout stay separate. |
| Hand off | Give each `assignment=verifier`, `workspace=read-only` task just the writer's ID in `dependencies`. Each gets its own export of the project files from the same Git tree used for the Diff. Ordinary dependencies pass text. |
| Check | Open **代码验收** to see the revision, each reviewer and command exit codes. Review the reported evidence. A completed command alone cannot establish correctness. |
| Fix | When all checks finish, explicit returns for the same revision go together to a new turn of the same builder in the existing worktree. All reviewers then check fresh snapshots. A blocked or interrupted check pauses this path. |
| Decide | After all reviewers pass the same patch, inspect **查看改动 / Diff** and explicitly select **合回已审阅的改动**. Applying a patch changes local files but does not commit or push them. |

Checks show up as a blue folder, a red return, an amber hold or a green approval in **蜂巢与回放**. Track either endpoint and use **下载 GIF** to export the selected view and speed. Large exports sample the timeline and prioritize review milestones. Local run files and GIFs may contain project data.

### Limits and recovery

- Two writers with three checks each need 16 worker turns for one build, one repair and two rounds of checks. Two independent letters between writers raise the total to 18. If answers are waiting for budget, **用量保护** shows the shortfall. Select the suggested total and confirm to raise it. `mailBudget` in both status views lists pending replies, reserved checks, recipients, the shortfall and the minimum total at that point. It clears when the budget no longer blocks replies. A later letter can require another turn.
- The first manual apply only covers that revision. Any subsequent change needs another review. If the old group has already left, add a read-only verifier whose only dependency is this writer. Discarding the worktree invalidates the delivery. Its dependents stay on hold until you rerun the writer or change their dependencies. Pending messages tied to the discarded worktree keep their original text and a failure reason.
- If a repair fails or stops, inspect the preserved changes. On the writer, choose **保留改动并重新验收** and check the Diff before confirming. This resubmits the current files for a fresh group check and keeps the repair count. A new edit after the dialog opens invalidates that confirmation. Restoring a session alone cannot restart the failed write.

- When the scheduler starts an automatic repair, it sets aside one turn per reviewer. Check `reservedRechecks` for those members. Only dispatched attempts appear in `turnsUsed`. Other groups and independent replies share the remaining budget. Lowering the total can pause a reserved check. An unchanged, interrupted or failed repair releases its unused reservations.
- All reviewers in one round must receive the same revision. A changed tree or missing snapshot can also invalidate a pass while a downstream task is waiting. A main-checkout conflict leaves the reviewed patch separate for manual resolution.
- To pass, a reviewer must complete at least one observed check. Every reported command must succeed. A failed command still supports a return. Missing completion, inconsistent records or a reported directory outside the snapshot block approval. Keep checks focused. An exploratory command with a nonzero exit can require a fresh check.

- Exports contain tracked files and non-ignored additions from the writer, including binary files and deletions. They exclude repository history, untracked ignored files and files outside the selected project subdirectory. Budget disk space for a separate checkout per check and round. Dependencies such as ignored `node_modules` are not copied. Use a read-only check or report a blocker.
- Changes outside the project, unsafe links, submodules, missing Git history, a missing snapshot or a changed revision stop review. An unchanged repair also stops. Inspect the worktree and use **重新验收当前版本** for a fresh review before downstream consumers start. This costs turns and preserves the number of fixes already used.
- A reviewer finishes with a single plain line matching the prompt's 12-character revision and a concrete reason. The scheduler checks the primary turn, snapshot and command records. Read the evidence yourself before applying. Missing or conflicting decisions require attention. A later mail reply cannot replace a verdict.
- Run `python3 scripts/swarm.py --status RUN_DIRECTORY` in the checkout. Check `tasks[].acceptance.stage`, `snapshot.revision`, `verdict.kind`, `reworkCount` and the budget. A task status of `done` alone describes the model turn. Check `pendingReviews` for a review or repair still being processed, even between turns. A stage of `passed` still requires your decision. Discarding a worktree deletes all its unapplied files.

## 使用方法

在有 Git 提交的项目中，明确允许实现蜂在独立工作树改代码。默认模式仍然只读。

```text
$codex-swarm 允许一只实现蜂在独立工作树修改运费逻辑。另派测试蜂和代码复核蜂，均只读且只依赖实现蜂。最多自动返工一次，总共最多 6 轮，等我手动合回。
```

对应的新运行参数为 `--write --max-reworks 1 --turn-budget 6`。第一轮实现和两项检查共用 3 轮，一次修复和两项复验再用 3 轮。蜂后初次规划另算，独立回信和增援也会占用预算。每只实现蜂默认最多返工 2 次，设为 0 时收到退回意见后等待人工处理。可在「用量保护」调整。

1. **实现**　工作区选「独立 Git 工作树」。从当前 Git 提交开始，主目录尚未提交的改动不会进入副本。
2. **交接**　每只复核蜂选「只读分析」和「独立验证其他成员成果」，依赖只勾选这一只实现蜂。它们各自得到独立快照，内容与改动对比采用同一份 Git 文件树。普通依赖继续传递文字报告。
3. **验收**　「代码验收」显示版本、成员和命令退出码。复核蜂按提示在最终答复最后写一行，带 12 位版本号和实际证据。例如 `验收 a1b2c3d4e5f6 退回 满 100 应免运费，实际仍收费`。系统核对发言轮次、版本与命令记录。命令运行成功也需要结合检查内容判断。
4. **返工**　同一版的意见收齐后一起交给原实现蜂。它在原工作树中开启新一轮，修改后所有复核蜂重新检查。另一封信不能代替验收结论。缺少有效结论、检查中断或修改后内容没变时，暂停并提示人工处理。
5. **手动合回**　全部通过后，在「查看改动 / Diff」核对文件，确认「合回已审阅的改动」才会修改主目录。不会自动提交或推送。主目录同名文件冲突时会停止。

打开「蜂巢与回放」可以追踪任意一端。蓝色文件夹表示快照，红叉表示退回，黄色感叹号表示受阻，绿勾表示通过。可按当前视图和倍速下载 GIF。长记录会抽样，优先保留验收节点。分享前请检查内容。

### 限制与恢复

- 两只实现蜂各带三只复核蜂，首验、一次返工和复验共需 16 轮。如果实现蜂各发一封需要独立回信的留言，总计需要 18 轮。回信预算不足时，打开「用量保护」，可填入建议总数，点击确认才会生效。`--status` 和 `--chat-status` 都会给出 `mailBudget`，其中 `pending` 表示待回信数，`reserved` 表示复验预留，`recipients` 列出收件人，`needed` 是缺少的轮数，`minimum` 是此刻处理这些回信并保留复验所需的总上限。解除阻塞后该字段为空，后续新信另计。
- 合回只对当时验收的那一版有效。追问后有新改动就要复验。如果原验收成员已经移除，请新增只依赖此实现蜂的只读复核蜂。丢弃工作树会使原交付作废，即使移除复核蜂，下游仍需等实现蜂重跑或由你调整依赖。涉及该工作树的待投递留言保留原文和失败原因。
- 返工中断或失败时可先检查、补全工作树，再在实现蜂详情选择「保留改动并重新验收」。核对 Diff 并确认后，全组会对当前版本重新检查，返工次数保留。若确认前文件又有变化，请重新打开 Diff。重开面板不会自动重跑失败的写入。

- 自动返工启动时，为本组每只复核蜂各预留一轮。可在面板或状态中的 `reservedRechecks` 查看，只有已派出的轮次才计入 `turnsUsed`。其他组和独立回信共用剩余额度。手动降低总预算可以暂停复验。若返工失败、中断或代码未变化，未使用的预留会释放。
- 每组同一轮必须检查同一个版本。下游等待时如果代码被改动或快照丢失，启动前会撤销旧结论。合回时若主目录同名文件有冲突，保留已验收的工作树，等待人工处理。
- 判定通过至少要有一条完成的检查记录，且本轮记录的命令都要成功。命令失败仍可附证据退回。命令未结束、记录冲突或报告的工作目录超出快照时，验收会受阻。建议只执行必要的检查，探索性命令返回非零也可能需要重新验收。

- 快照包括已跟踪文件和未被忽略的新文件，保留删除、二进制内容和可执行位。每人每轮各有一份，需留出磁盘空间。没有原仓库提交历史和被忽略的依赖目录。检查需要写缓存、安装依赖或使用项目范围外文件时，应报告受阻。
- 越界改动、不安全的链接、子模块、快照丢失或版本变化会阻止验收或合回。在下游尚未使用旧结果时，可在实现蜂的详情里「重新验收当前版本」。复验消耗工蜂轮次，已用返工次数保留。
- 使用 `python3 scripts/swarm.py --status 运行目录` 检查实现蜂的 `acceptance.stage`、复核蜂的 `snapshot.revision` 和 `verdict.kind`，以及 `reworkCount` 和剩余预算。任务状态 `done` 表示这一轮已结束。两轮之间仍要检查 `pendingReviews` 是否为空。验收状态 `passed` 表示等待手动合回。丢弃工作树会删除尚未合回的文件。

<a id="eight-bees"></a>

## Two builds, two replies, one review cycle · 八蜂跨组实测

[Offline player / 双语离线回放](https://github.com/chd44/codex-swarm/releases/download/v1.4.0/codex-swarm-review.html) · [English GIF](media/review-en.gif) · [中文 GIF](media/review-zh.gif)

**What the recording shows.** We gave a real Codex team a disposable Git project with four known boundary errors. The exercise specified two builders, three read-only reviewers per builder, one repair per group and a message in each direction. Builders copied the two flawed candidates for the first round. The six reviewers ran separate tests on isolated snapshots, and their results determined the returns. Each original builder addressed both returns in one repair. All six reviewers tested the new revisions.

**实测设置。** 隔离项目的运费和仓储费各有两个预置错误。指定两只实现蜂各带三只只读复核蜂，每组最多返工一次，返工后双向发信。首版按要求直接交付候选文件。六只复核蜂实际运行测试，根据结果决定是否退回。原实现蜂收齐意见后各修改一次，再由原来的六只复核蜂复验。

| Group / 组别 | First snapshot / 首版 | Revised snapshot / 修正版 | Corrections / 实测值 → 正确值 |
| --- | --- | --- | --- |
| Shipping / 运费 | `5a83d5ed3dc0` · 7/9 | `6646957cd9ad` · 9/9 | Order 50 / 满 50 　8 → 4 · Order 100 / 满 100 　4 → 0 |
| Storage / 仓储 | `d6fd5313b75c` · 7/9 | `8abdac7805e8` · 9/9 | Day 7 / 第 7 天 　5 → 0 · Day 30 / 第 30 天 　10 → 5 |

**Why the team paused.** Of the initial 16 worker turns, 10 had been used and six were reserved for rechecks. The two messages needed independent replies. Swarm showed a shortfall of two, and the operator raised the limit to 18. Both replies completed before the six rechecks started. The queen’s initial planning turn was counted separately.

**为什么会暂停。** 初始预算 16 轮中已用 10 轮，剩余 6 轮均已留给复验。两封信都需要单独回信，系统提示还差 2 轮。人工将上限调整至 18 后，两只实现蜂先答复对方，再启动六只复核蜂。蜂后初次规划另计 1 轮。

| Direction / 发信方向 | Code / 核对码 | Sent / 发信 | Read / 收信 | Replied / 回信 | Read to reply / 回信用时 |
| --- | --- | ---: | ---: | ---: | ---: |
| Storage → shipping / 仓储 → 运费 | `W-f0ff882e` | 55.153 s | 74.152 s | 76.972 s | 2.820 s |
| Shipping → storage / 运费 → 仓储 | `S-d227706e` | 55.916 s | 74.152 s | 76.742 s | 2.590 s |

Each sender included the first eight hex characters of its revised file’s SHA-256. We matched each reply to its recipient, message ID, recorded final answer and code. Both builders confirmed **4 + 5 = 9 yuan**. These two replies are separate from the 12 verdicts. Repeating all 12 snapshot tests reproduced the decisions. A separate temporary copy with both fixes passed 18 tests and 2,002 integer comparisons. Neither patch was applied to the main checkout.

两封信都带有发送方修正文件 SHA-256 的前 8 位。逐封核对了收件人、消息编号、最终答复和核对码，两边都算出**运费 4 元 + 仓储 5 元 = 9 元**。这两条独立回信与 12 份验收结论分开计数。逐份重跑 12 次快照测试与记录一致。两份修正代码在另一个临时目录里通过 18 项测试和 2,002 次整数输入比对。示例主目录未合回任何改动。

Elapsed time from the queen’s first turn to the last approval was **88.01 s**, including **22.38 s** for planning and **18.17 s** from both messages being queued to the budget change request. Eight workers participated. All six reviewers’ turns overlapped for 7.36 s initially and 5.92 s on recheck. These times describe locally observed turns in one exercise. They cannot establish simultaneous token generation on the server.

从蜂后开始到两组验收通过共 **88.01 秒**，含规划 **22.38 秒**，以及两封信到齐后到请求增加轮次的 **18.17 秒**。共 8 只工蜂参与，峰值 6 只。首验和复验时六只复核蜂的运行区间分别重叠 7.36 秒和 5.92 秒。以上来自单次实跑的本机轮次记录，无法据此判断服务端是否同时输出内容。

## Earlier two-worker check · 早期双蜂验收记录

A local v1.4.0 run used a deliberately flawed shipping candidate, a single isolated builder and one read-only verifier. The verifier ran `node --test shipping.test.mjs` in each snapshot. Tests and decisions were real. The example was set up to exercise a known boundary case.

本次隔离练习预置了一个边界问题。首轮照原样交付候选文件，复核蜂在每份快照里实际执行一次测试。只允许一次返工，没有让模型预先指定结论。

| Snapshot / 快照 | Fee at 99 / 100 / 101 · 三档运费 | Passed / 通过 | Exit / 退出码 | Decision / 结论 |
| --- | --- | --- | --- | --- |
| `ba55e35f3562` | 8 / 8 / 0 | 2 of 3 | 1 | Returned / 退回 |
| `80a3d3cabcc3` | 8 / 0 / 0 | 3 of 3 | 0 | Passed / 待手动合回 |

The change was `subtotal > 100` to `subtotal >= 100`. The run took 87.89 seconds from the queen's start to the manual decision point, including one plan and four worker turns. The main checkout stayed clean. These timings are from one small exercise.

从蜂后启动到等待手动合回共 87.89 秒，含一次规划、两次实现和两次验收。两份快照的独立离线复跑结果一致，主目录没有改动。耗时仅代表本次小规模练习。

The second snapshot's start, revision and command directory were recorded, but its separate transfer event was missing. The replay uses the original start timestamp and labels that recovery. The event-order fix was verified offline with both notification orders.

第二次交接漏记了单独的飞行动作。回放依据复验启动记录中的版本号和原始时间呈现这次交接，检查命令的工作目录也与第二份快照一致。启动顺序的修复经过两种时序的离线测试，未追加模型轮次。

## Earlier eight-worker run without mail · 此前未发信的八蜂验收

Two isolated builders each had three read-only reviewers. Both groups returned two failing boundary cases together and ran all three checks again. Every check ran in a separate snapshot. One planning turn and exactly 16 worker turns produced 12 handoffs, 12 completed test commands and 12 matching decisions. The reviewers used the snapshot workflow without separate mail. The demo checkout stayed unchanged.

两组分别实现运费和仓储费。首版按练习要求原样复制预置候选文件，结论取自当轮实际测试。每组收齐三份结论后，将两条退回意见一次性交还原实现蜂。最初通过的常规测试同样参与复验。

| Group / 分组 | First review / 首验 | After one fix / 一次返工后 | Boundaries / 边界 |
| --- | --- | --- | --- |
| Shipping / 运费 | `3dd257e7e5fd` · 7/9 | `6faab125e0ef` · 9/9 | 50, 100 |
| Storage / 仓储费 | `2e8abfa2f3eb` · 7/9 | `f395d0e4a2ca` · 9/9 | 7, 30 |

The recorded run took 70.30 seconds from the queen's start through the second approval, including 23.07 seconds of planning. All six reviewer turns overlapped for 6.67 seconds on the first pass and 5.94 seconds on the second. These intervals use local start and finish notifications. They do not measure token generation. The replay counter and the status before the first check were corrected after this run and verified offline.

本轮蜂后规划 23.07 秒，总计 70.30 秒。按本机收到的轮次起止通知，六只复核蜂在首验和复验中分别同时运行了 6.67 秒和 5.94 秒。独立重跑 12 份快照的结果一致。另把两份修正版复制到临时目录，18 项测试和 0 至 1000 的 2,002 次整数比对全部通过。未合回主目录。实跑后修正了回放等待人数和首次验收前的状态提示，使用离线测试和原始记录复核。

## 2.0 开发版的任务入口

普通目标、代码开发和固定回归会在派工前自动锁定原文与权限。空面板在首次接收目标时锁定。只读多蜂指定独立复核或通信契约时，由主聊天同时提供 `--task-contract`。缺失时在创建运行目录前拒绝，规划员只能分配编号。不能靠删除复核选项绕过要求。历史记录仍可通过状态、诊断和历史查看命令读取。

## 2.0 开发版的独立范围核对

直接字段按锁定原件建立索引。目标摘录等于完整字段名时优先选完整名称，标签若指向另一字段则受阻。字段名有共同前缀时取最长匹配，重复键仍需澄清。分隔不明确时优先使用“完整字段名 = 完整值”并明确 label。空格后单个紧凑值可包含冒号或等号。

同一段原文中直接提到的其他原件字段也要说明用途。要求交付的独立值各列 question，纯背景或排除项用 condition 引用限定原文，分析或换算用 semantic 并说明依据。系统只提示未归类字段，不自动追加任务。别名或隐含要求仍需独立阅读。

复核岗有发信权限但未分配必发项时，结构化复核增加 routes。按收件人编号说明原文依据，scope 为 optional 表示仅许可，required 表示任务清单漏列，unclear 表示需确认。后两种情况以及缺少判断均不能放行。不会自动发信或授予权限。旧的逐项复核结果用于历史查看，继续执行时需要按现行规则复核。

### 离线错误注入

执行 `node --test tests/holdout.test.mjs` 可用公开开发样例运行 35 种对照及边界检查。评分器 tests/fixtures/obligation-trials.mjs 的 measure 函数接收与测试中 sample 同结构的合成材料数组。通过条件同时检查最终结论、下游能否使用和各要求对应的证据。未预期异常直接终止。报告时分开列正确对照、错误交付、单方漏项和双方同漏。留出数据在候选冻结前与源码隔离，首次评分后只能用于回归。模拟复核无法估计真实模型误判率。

### v2.2.1 的问题归属与复核异常

只读任务的主问题由独立复核覆盖的执行岗负责。普通条件可由复核岗遵守。给出部分名单时，未指定问题的候选人会按岗位和原件权限过滤。自由分工出现错误归属时，若计划未派发、尚有规划修正次数、预算足够、负责人未锁定且存在合格人选，蜂后只会收到需要修正的编号与人选。程序保留任务和依赖，重新核实完整分工，记录原归属与新选择。纠错消耗一轮。固定冲突、暂停、严格首测、无合格人选或预算不足时停止。

联合审查分开核对指定检查和自拟反例。执行补充反例前先核实输入和预期。只有本轮回执可核实且指定检查已完成，才会将随后单独的补充命令失败标为复核补充检查受阻。这只说明失败发生在哪一步，不能单独证明作者有错或测试脚本有错。保持原始失败，严格模式禁止重考。原有普通模式脚本复验仍受已有条件、权限和预算限制。

### v2.2.2 的独立实验与项目终审

需要合成实验时，先核对用户是否允许临时写入，使用 --private-scratch 与 --workspace-only、--needs-review 和原始任务清单。临时目录只供本岗测试，不能写原项目。程序检查实际返回的唯一可写目录，并用 scratchId 验证隔离。workspaceId 代表输入目录，多个岗位可以读取同一份原件。

若实验要求独立核实输入、输出和回读结果，先明确哪些非敏感材料允许交给审查者，按原任务提供 controls、workflow 和 traceCommands，绑定每岗可读原件与职责。只有获准的合成数据可进入共享实验步骤。仅开启临时目录时，审查者只能依赖状态回执和报告，不能凭执行次数认定实验成立。缺授权或缺凭据应报告受阻。原有失败记录不补写。

任务依赖由调度器传递。自动交接与主动发信分开核对。调度要求由程序举证，内容交付必须有责任岗位。项目阻断理由可从只读状态和诊断查看。

### build119 自由分工的独立登记

没有指定名单和材料归属、且有待规划主问题的多执行岗复核，先按原文登记段号和连续摘录。登记前不提供答案、计划题数、问题归属或执行报告。完成独立拆题后，由引擎对照锁定的原文和实际分工绑定责任岗。无法唯一绑定、遗漏、越组、重叠或把主问题填成背景时不能获得交付。已绑定的摘录不可删除或改写。复核者仍须自行核对每一项回答及原文是否相符。固定名单、按材料分配的任务和单执行岗保留既有登记方式。

提交给复核员的岗位信息将规划岗单独列出。配置与实际回执分开，未执行的规划岗没有可推断的实际强度。原文约束若涵盖规划岗，不能把其他成员的配置当作它的执行凭据。

### 规划岗的设置证据 · build120

独立登记后，规划岗记录包含本次启动的默认型号、所选型号默认强度、设置来源、所选值和实际请求。matchesDefaults 核对值，usesDefaults 同时核对来源。例如手动重试时明确指定与默认相同的强度，不算采用默认来源。若没有启动规划轮、历史记录缺字段或没有会话报告型号，不能据此声称符合默认配置。设置证据与轮次绑定，模型列表后续更新不会重写记录。启动参数不能证明服务端内部推理过程。

合成重启试验使用 benchmarks/restart_probe.py，先保存检查点并退出，再由新进程从相同私有目录读取。在封题前独立计算检查点和终态并用 validate 比对，不能仅检查最终数字。实验只验证指定模拟程序的恢复。
