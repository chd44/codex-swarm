# Codex Swarm · Replay gallery / 回放图集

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
