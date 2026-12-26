# Codex Swarm · v2.3.3 demos / 新版演示

[English](../README.md) · [简体中文](../README.zh-CN.md) · [Dashboard / 看板](PANEL.md#screenshots) · [Earlier recordings / 历史实录](#pagination)

<a id="offline"></a>

## Try it offline / 离线体验

**[Bilingual demo ZIP / 下载双语演示 ZIP](https://github.com/chd44/codex-swarm/raw/refs/heads/main/docs/demos/codex-swarm-v2.3.3-demo.zip)** · [View source / 查看源码](demos/codex-swarm-v2.3.3.html)

Extract the demo ZIP and open the single HTML file in a browser. This ZIP contains only the player. The [skill installer](../README.md#quick-start) is separate. Select a scene, scrub the timeline, or pick an answer to pause on the corresponding frame. Switch languages without losing your place. No network, account or model calls are required.

解压演示 ZIP，用浏览器打开里面唯一的 HTML 文件。要安装蜂巢，请另行下载[技能包](../README.zh-CN.md#快速安装)。选一个场景，拖动时间条，或者直接选答案跳到判断结果。中英文切换会保留当前位置。全程离线，无需登录或消耗模型额度。

| 12-second scenes / 每段 12 秒 | English | 中文 |
| --- | --- | --- |
| [Group handoff / 跨组交接](#handoff) | [GIF](media/v233-handoff-en.gif) | [动图](media/v233-handoff-zh.gif) |
| [Evidence / 逐题复核](#evidence) | [GIF](media/v233-evidence-en.gif) | [动图](media/v233-evidence-zh.gif) |
| [Restart / 中断恢复](#restart) | [GIF](media/v233-recovery-en.gif) | [动图](media/v233-recovery-zh.gif) |

The animations use sample data and condensed timing. The first two illustrate the [offline warehouse example](demos/warehouse.mjs). The third compares independent recovery cases. For real dashboard layouts with the same sample data, see the [panel screenshots](PANEL.md#screenshots).

三段动画均使用虚构数据，时间经过压缩。前两段对应[离线库存示例](demos/warehouse.mjs)，第三段比较三种独立的恢复情况。[看板截图](PANEL.md#screenshots)使用当前版本的界面和同一组示例数据。

<a id="handoff"></a>

## 01 · Two reports, one total / 两份报告，一次汇总

![East reports 59 and West reports 38. A worker combines them into 97 and two reviewers check the reports.](media/v233-handoff-en.gif)

**Five roles share two slots.** East and West start first. The total depends on both workers. Swarm includes the two results in the downstream assignment. No separate message is needed. The plan gives each group a reviewer.

**5 个岗位共用 2 个名额。** 两仓先盘点。西组的汇总岗依赖两仓的报告，系统会自动把报告带入它的任务。无需额外发信。每组各有一名复核员。

| Group / 组 | Worker / 执行 | Review / 复核 |
| --- | --- | --- |
| East / 东仓 | `east` reports capacity **84** and stock **59** / 报告库容和现货 | `east-check` checks both fields / 逐项确认 |
| West / 西仓 | `west` reports **38**. `total` adds **59 + 38 = 97** / 盘点并跨组汇总 | `west-check` checks the West count and combined total / 检查西仓和总数 |

The queen icon represents the fixed plan. It does not consume one of the five execution and review turns. [Scheduling rules](GROUPS.md)

蜂后图标表示固定计划。示例的 5 轮执行与复核不另计规划轮次。[分组规则](GROUPS.md)

<a id="evidence"></a>

## 02 · Which line proves stock? / 哪一行能证明现货数？

![An authentic quote from the wrong line fails. The complete stock field on line three matches.](media/v233-evidence-en.gif)

The reviewer registers the questions before reading the report. East returned these three lines, including an empty second line.

复核员先登记问题，再看东仓原答。两道题的回答顺序颠倒，中间还有一个空行。

```text
cap=84

stock=59
```

| Evidence for stock / 现货引文 | Outcome / 结果 |
| --- | --- |
| `cap=84` · line 1 | Wrong field. A true statement about capacity cannot prove stock. / 库容答对了，题目却对错了。 |
| `stock=59` · line 1 | Wrong line. The quote occurs on line 3. / 第 1 行没有这段原文。 |
| `stock=5` · line 3 | Truncated value. / 少引了一位数字。 |
| `stock=59` · line 3 | Correct field and complete quote. The reviewer still has to check the value. / 引文定位通过，数值仍需独立复算。 |

<a id="restart"></a>

## 03 · Did the request finish? / 断电后，请求完成了吗？

![The local record determines whether to requeue, hold, or continue verification.](media/v233-recovery-en.gif)

For a workspace-restricted read-only worker, inspect the local record before retrying. The three cases below are alternatives. A completed request never has to pass through all three.

对限定工作区的只读执行岗，重跑前先检查本机记录。下表是三种不同情形，重启后按已有证据判断。

| Local record / 本机记录 | Action / 处理 |
| --- | --- |
| Confirmed unsent / 确认从未发送 | An eligible unused reservation may return to the queue. / 符合条件的未使用预留可归队。 |
| Sent with no final receipt / 已提交但无结束回执 | Hold the request and its dependants. Check the original service before retrying. / 请求与依赖它的任务等待核对。先查原服务，再决定是否重跑。 |
| Verified final receipt and answer / 完整回执与答复均可核验 | Validate the original turn, task and permission scope, then resume eligible checks. / 核实原轮次、任务和权限范围，再继续符合条件的验收。 |

A missing usage report cannot tell you whether a request was billed. Tool effects, writes and review decisions need separate confirmation. [Recovery details](GROUPS.md)

没有用量回执时，仍然可能已计费。工具操作、写入和复核裁决需要单独核验。[恢复边界](GROUPS.md)

<a id="reproduce-v233"></a>

## Reproduce the checks / 离线复现

Use Node.js 18+ from the current `main` checkout. The walkthrough was added after the v2.3.3 tag. The original release archives do not include the new demo files. No Codex login is required.

使用 Node.js 18+，在当前 `main` 仓库根目录执行。演示在 v2.3.3 发布后补充，原安装包未包含新版演示文件。无需登录 Codex。

```sh
node docs/demos/warehouse.mjs
node --test tests/grouped-roster.test.mjs tests/core-v2.test.mjs tests/reconcile.test.mjs tests/dispatch-journal.test.mjs
```

Expected warehouse output / 库存示例预期输出

```text
correct passed
swapped blocked
wrong-line blocked
partial blocked
```

The demo checks dispatch order, handoff content, review outcomes and the final ledger with predefined replies. The tests exercise recovery with simulated requests. Neither result measures live model quality, latency or provider charges.

示例用预设回复核验派工顺序、交接内容、复核结果与最终记录。测试用模拟请求验证中断恢复。两者都不能用于估计真实模型的质量、响应时间或扣费。

---

# Earlier versions / 历史版本

The recordings below keep their original versions, methods and limitations. / 下方保留各版实录的原始版本号、制作方法与限制。

<a id="pagination"></a>

## v1.9.4 · One writer, two checks / 一人开发，两次验收

[Offline walkthrough / 双语离线演示](https://github.com/chd44/codex-swarm/releases/download/v1.9.4/codex-swarm-1.9.4.html) · [English GIF](media/v194-en.gif) · [中文 GIF](media/v194-zh.gif)

![Pagination review / 分页验收](media/v194-zh.gif)

The 18-second animation follows the recorded assignments, snapshot transfers and review decisions in order. It uses the v1.9.4 hive renderer with localized labels and adjusted flight paths. Timing is compressed. Blue folders carry code and green checks carry approvals. Open the offline HTML to pause, scrub or switch languages.

这段 18 秒动画按实测顺序重放派工、两次代码交接和验收回传。画面使用 v1.9.4 蜂巢动画引擎，调整了飞行路线和双语标注，压缩了等待时间。蓝色文件夹传递代码，绿色对勾带回验收结果。下载离线 HTML 可以暂停、拖动进度条或切换语言。

### Reproduce / 复现

In a **new empty folder** with Git identity configured, run the following setup. The first check intentionally fails on 0, 10 and 20. / 在已配置 Git 身份的空目录执行。第一次测试会在 0、10、20 条时失败。

```sh
git init
echo 'work/' > .gitignore
echo 'module.exports = (n, size) => Math.floor(n / size) + 1;' > pages.js
cat > check.js <<'EOF'
const pages = require('./pages')
const rows = [[0,0],[1,1],[9,1],[10,1],[11,2],[19,2],[20,2],[21,3]]
const count = rows.filter(([n,want])=>pages(n,10)===want).length
console.log(count+'/8')
process.exitCode = count===8 ? 0 : 1
EOF
git add pages.js check.js .gitignore
git commit -m 'Pagination exercise'
node check.js
```

After installing the ZIP, run this in the same folder. This uses live Codex turns. / 安装 ZIP 后在同一目录运行，会消耗 Codex 额度。

```sh
python3 ~/.agents/skills/codex-swarm/scripts/swarm.py --workspace . --strategy auto --write --needs-review --regression 'node check.js' --max-reworks 1 --turn-budget 6 --goal '修复 pages.js 的总页数函数，输入为非负安全整数总条数和正安全整数每页大小。零条返回零，整页不多算，余数另起一页。只修改 pages.js，保持接口。用中文简短报告。'
```

The recorded patch used `Math.ceil(n / size)` and passed 8/8 in the reviewed copy. The original keeps reporting 5/8 until you apply the patch. / 这次修复用向上取整，验收副本通过 8/8，未合回前原目录仍为 5/8。

---

## v1.4.0 · Two teams compare notes and recheck fixes / 两组返工与跨组回信

**[Download the bilingual offline player / 下载双语离线回放](https://github.com/chd44/codex-swarm/releases/download/v1.4.0/codex-swarm-review.html)** · [Evidence / 逐项数据](REVIEW.md#eight-bees)

![Six reviewers check fresh snapshots from the two builders / 六只复核蜂检查两份修正版](media/review-en.gif)

| Format / 形式 | English | 中文 |
| --- | --- | --- |
| Landscape / 横版 · 790 × 487 · 30 s | [GIF](https://github.com/chd44/codex-swarm/releases/download/v1.4.0/review-en.gif) | [GIF](https://github.com/chd44/codex-swarm/releases/download/v1.4.0/review-zh.gif) |
| Portrait / 竖版 · 420 × 761 · 15 s | [GIF](https://github.com/chd44/codex-swarm/releases/download/v1.4.0/review-mobile-en.gif) | [GIF](https://github.com/chd44/codex-swarm/releases/download/v1.4.0/review-mobile-zh.gif) |

Download the HTML and open it locally. Choose **Returns** to see the four boundary failures, **Replies** for the two cross-group answers and **Recheck** to watch six reviewers test the revised snapshots. Select a bee or a bar in the timeline, then **Save GIF**. Playback and export use no model credits.

下载 HTML 后在本机打开。点「退回」看四处边界问题，点「回信」看两位实现蜂如何核对同一笔订单，点「复验」看六只复核蜂接收新快照。选择一只工蜂或时间条，再点「下载 GIF」。离线播放和导出都不消耗模型额度。

The same 133 recorded events appear in 30 steps with localized captions and shortened waits. Both groups used intentionally flawed candidates in an isolated project. The full run took 88.01 seconds, including a manual budget adjustment. The main checkout remained unchanged.

两种语言都按同一次实跑的 133 条事件制作，合并为 30 步，精简了等待并配上字幕。示例项目首版预置了错误，测试与返工均实际执行。全程 88.01 秒，含人工调整轮次上限的时间，未修改示例主目录。

## Earlier recordings / 历史实测

[v1.3.5 handoff timings and receipts / v1.3.5 交接耗时与回执](HANDOFFS.md)

**[15 workers review codex-swarm / 15 只工蜂真实验收](REAL-RUN.md)**

The v1.3.1 review includes all 18 recorded messages. The seven earlier GIFs below include labeled sample scenes and separate runs.

v1.3.1 验收回放保留了 18 条真实消息。下方是此前的 7 段 GIF，分别标明示例数据和独立实跑。

## v1.3.1 · Earlier gallery / 此前的演示

[English README](../README.md) · [中文说明](../README.zh-CN.md) · [Offline demo / 离线试玩](https://github.com/chd44/codex-swarm/releases/download/v1.3.1/codex-swarm-demo.html) · [Video / 双语视频](https://github.com/chd44/codex-swarm/releases/download/v1.3.1/codex-swarm-15.mp4)

Download the HTML and open it in a browser. Choose a scene, click a bee, press play, then select **下载 GIF** to save the replay. The file works offline and uses no Codex credits. The recorded scenes preserve event order with shifted timestamps and shorter labels. GIFs play by event, so their duration differs from elapsed time.

下载 HTML 后直接用浏览器打开。切换场景，点一只工蜂，按播放，再点「下载 GIF」。离线回放不消耗 Codex 额度。真实记录保留了事件顺序，整体平移了时钟时间并精简了文字。GIF 按事件播放，耗时请看实测表。

<a id="measured"></a>

## 1 · 15 independent tasks / 15 个独立任务

**Recorded in v1.3.1 · 真实运行**

The queen received 15 lists of eight integers each. Each task required sorting one list and computing its sum. We specified no worker count or concurrency cap. No tools, writes or messages were allowed. Both runs returned 15 correct answers.

给蜂后 15 组整数，每组 8 个，分别排序并求和。没有指定工蜂数量或并发上限。任务禁止调用工具、写入和互发消息。两版均自行派出 15 只工蜂，答案全部正确。

![Queen assigns 15 sorting tasks. Each worker finishes independently. / 蜂后分派 15 组只读任务，工蜂分别完成](media/dispatch-15.gif)

| Local turn events / 本机轮次事件 | v1.3.0 local / 本地版 | v1.3.1 |
| --- | ---: | ---: |
| First worker started / 首只启动 | 54.785 s | 7.977 s |
| Last worker started / 末只启动 | 54.815 s | 8.256 s |
| Planning finished / 规划结束 | 54.128 s | 8.313 s |
| All 15 active together / 15 只同时运行的时长 | 7.209 s | 7.715 s |
| Last worker finished / 全部完成 | 64.347 s | 20.675 s |

One run per version, timed from the queen’s `turn/started` to the last worker’s `turn/completed`. Overlap measures active turns observed locally. Server-side execution was not measured. The shorter shared plan accounted for most of the improvement in this example. Timing and team size depend on the workload and service.

每版各测一次，从蜂后开始规划计时，到末只工蜂结束。重叠时长按本机收到的轮次起止事件计算，无法据此判断服务端硬件并行度。本例主要节省了重复输出相同任务要求的时间。实际耗时和派工数量随任务及服务情况变化。

## 2 · A team of 15 / 15 只工蜂互相交接

**Illustrative data · 示例数据**

Follow the center column. Scout 03 passes a cart issue to builder 08, who asks reviewer 13 to check the change. The panel draws each message and reply.

看中间一列。03 号调查购物车问题，交给 08 号处理，08 号再请 13 号复核。信封沿实际的示例消息路线飞行。

![Three rows of workers exchange messages across five features / 五组功能并行交接](media/swarm-replay.gif)

## 3 · Click to follow / 点击追踪

**Screen capture of the sample · 示例操作录屏**

Select 08, press play, then select 08 again to restore the full view. The ring shows the pointer.

点击 08 号，按播放，再点一次 08 号恢复全景。圆圈标出了点击位置。

![Selecting a bee and playing back its exchanges / 点选工蜂并回放](media/click-to-follow.gif)

## 4 · Export one worker / 导出单蜂回放

**Illustrative data · 示例数据**

The exported GIF keeps the selected worker, view and speed. Check task names and message excerpts before sharing your own files.

保持选中 08 号再导出，GIF 会保留追踪对象、视图和倍速。分享自己的回放前，请检查任务名和消息片段。

![Only messages involving 08 are highlighted / 只看 08 号相关的收发](media/follow-08.gif)

## 5 · A real handoff / 真实任务交接

**Recorded garden run replayed in v1.3.1 · 历史实跑，v1.3.1 回放**

Three workers checked a garden schedule, wrote a card in an isolated worktree and reviewed the text. Both named messages received replies. A person reviewed and applied the patch.

三只工蜂先后查开放时间、在独立工作树写开放卡、核对文字。两条点名消息都收到了回信，改动经人工审阅后合回。

![Recorded garden task with a reviewer reply / 社区花园任务交接和回信](media/garden.gif)

<a id="graphs"></a>

## 6 · Who handed off work? / 任务从谁交给谁？

**Same recorded garden run · 同一次社区花园实跑**

The handoff view includes assignments from the queen and the delivery of upstream results.

交接图显示蜂后派工和上游成果的交付关系。

![Queen assignments and task handoffs / 蜂后派工与任务交接图](media/garden-flow.gif)

## 7 · Who contacted whom? / 谁点名联系了谁？

**Same recorded garden run · 同一次社区花园实跑**

Switch to **@提及** to isolate messages addressed to a teammate. The scout contacted the builder, then the builder contacted the reviewer.

切到「@提及」，单看被点名的收件人。调研工蜂联系了制作工蜂，制作工蜂又联系了审校工蜂。

![Named messages between three workers / 三只工蜂间的点名消息](media/garden-mentions.gif)

[Asset sources / 素材说明](ASSETS.md)
