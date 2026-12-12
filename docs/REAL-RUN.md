# v1.3.1 · 15 workers review codex-swarm / 15 蜂真实协作

[Open the offline replay / 下载离线回放](https://github.com/chd44/codex-swarm/releases/download/v1.3.1/codex-swarm-real.html) · [Full panel GIF / 面板完整导出](https://github.com/chd44/codex-swarm/releases/download/v1.3.1/real-15-full.gif) · [All five GIFs / 5 段 GIF](https://github.com/chd44/codex-swarm/releases/download/v1.3.1/codex-swarm-real-gifs.zip)

## The assignment / 任务

We asked 15 Codex workers to review a read-only copy of [codex-swarm at 62b4058](https://github.com/chd44/codex-swarm/tree/62b405820a50586225f3ff4376783a3e6e289aa3). Each column covers a feature. The top row checked the documentation, the middle row read the implementation and the bottom row inspected test assertions. We specified the team size and who should cross-check each finding. The findings, messages and responses came from the run.

这次指定 15 名工蜂，只读验收公开的 codex-swarm 源码。每列负责一个主题，从左到右依次是提前派工、用量限制、消息投递、GIF 导出、后台静默启动。三排工蜂先独立取证，再按预先指定的配对关系交换发现。实际结论和回复由工蜂根据项目内容产生。

![All five groups exchanging evidence in the recorded run / 五组工蜂交换证据](media/swarm-live.gif)

[15.5 s team video / 全景视频](https://github.com/chd44/codex-swarm/releases/download/v1.3.1/swarm-live.mp4)

## Follow the GIF review / 跟着工蜂查 GIF 导出

1. **04 → 09** · The docs say long replays are sampled. What happens at exactly 100 steps? 文档工蜂请实现工蜂核对 100 步的边界。
2. **09 → 14** · The implementation keeps every other step for a 200-step replay, then adds the last step. Is there a test? 实现工蜂请测试工蜂查找对应断言。
3. **14 → 09** · The tests check playback and GIF structure but miss this count. 测试工蜂查到现有用例没有断言这组输入实际保留的步数。
4. **09 → 04** · The README is consistent with the implementation. Sampling starts above 100 steps. A 200-step input keeps 101 steps. 实现工蜂把结论回传给文档工蜂。100 是抽样阈值。200 步取奇数步，再补第 200 步。

![Worker 09 investigates GIF sampling with workers 04 and 14 / 09 号与 04、14 号核对抽样规则](media/real-15.gif)

[Watch the 15-second close-up / 交接特写视频](https://github.com/chd44/codex-swarm/releases/download/v1.3.1/real-15.mp4) · [Export code / 导出代码](https://github.com/chd44/codex-swarm/blob/62b405820a50586225f3ff4376783a3e6e289aa3/scripts/hive.js#L651-L660) · [Browser checks / 浏览器测试](https://github.com/chd44/codex-swarm/blob/62b405820a50586225f3ff4376783a3e6e289aa3/tests/fixtures/browser-check.mjs#L129-L160)

**Separate verification / 独立核验** · After the static review we exercised the exporter in a browser with three controlled inputs. Given 100, 101 and 200 replay steps, it kept 100, 51 and 101 respectively, including the last step each time. These are replay steps. Each step can contain multiple animation frames.

工蜂做的是静态检查。验收结束后，另用三组独立输入调用浏览器中的导出功能，核对保留步数和末步。这些测试数据没有进入协作回放。一个回放步骤可以包含多帧动画。

**Follow-up in v1.3.5 / 后续修复** · [Regression tests](../tests/gif-export.test.mjs) now cover 99, 100, 101, 199, 200 and 201 steps. The [browser check](../tests/fixtures/browser-check.mjs) decodes a 4× export with 101 steps and 303 frames. See the [separate v1.3.5 handoff test](HANDOFFS.md).

这次验收发现的 GIF 抽样边界已补上自动化测试。浏览器检查还会解码 4 倍速导出的 GIF，确认 200 步输入保留 101 步、生成 303 帧。新版 10 封信的回执数据来自[另一次实测](HANDOFFS.md)。

## Run evidence / 实跑记录

![Recorded message directions across all five groups / 五组工蜂的具名投递关系](media/real-messages.gif)

| Observed locally / 本机观测 | Result / 结果 |
| --- | ---: |
| Initial reviews completed / 首轮验收完成 | 15 / 15 |
| First and last worker starts / 首只和末只启动 | 11.43 s · 18.18 s |
| All first turns in flight together / 全体首轮同时在运行 | 4.94 s |
| Initial reviews finished / 首轮全部完成 | 35.30 s |
| Messages handled / 消息处理完成 | 18 / 18 |
| Final reply completed / 末次回信完成 | 88.39 s |

Timing starts at the queen’s first turn. Overlap comes from local Codex turn start and completion events. It does not measure simultaneous server-side generation. The run used 15 initial worker turns and 18 response turns. Ten initial requests led to eight additional addressed responses. The run-specific budget went from 30 to 33 to clear the final three messages. Elapsed time includes that wait.

从蜂后开始规划计时。重叠指本机记录的执行轮次，无法据此判断服务端硬件并行度。10 条首轮请求带来 8 条后续点名回传，每条都查到了发送、接收和处理结果。15 次初始任务加 18 次回信共 33 轮，另计蜂后规划。为收完最后 3 条消息，本次运行的轮次上限由 30 调到 33。总耗时包括这段等待。

The offline player keeps all 148 events in order, with timestamps shifted together, private identifiers removed and task labels shortened. The 2× panel export contains 59 playback steps. The overview starts once all workers are active and compresses gaps. Its counters follow the original mailbox events. The close-up selects six moments and adds bilingual summaries.

离线 HTML 打开即用，无需登录。点「09 号」看单蜂回放，点「点名」看消息路线。148 条事件保留原始顺序，统一平移时间、移除私有标识，并简化了任务标签。面板按事件整理成 59 步，完整 GIF 以 2× 导出。全景剪辑从 15 只都在运行时开始，压缩了等待。特写选取六个时刻，字幕为中英摘要。

[Other recordings and illustrative examples / 其他实录与示例](DEMOS.md)
