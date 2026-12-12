# v1.3.5 · 15 workers, 10 receipts / 15 只工蜂与 10 条回执

[English](../README.md) · [简体中文](../README.zh-CN.md) · [Changes / 更新记录](../CHANGELOG.md)

We gave 10 read-only workers one message each to send and five reviewers two messages each to verify. Each sender made up a six-character code, sent it in a progress update and continued checking source code and tests. Each reviewer had to return the original message ID, sender and code in its own final answer. **All ten matched exactly once.** No additional reply turns were needed.

10 只发件蜂各自生成六位校验码，发信后继续只读检查源码与测试。5 只收件蜂各收两封信，在自己的最终答复中逐封返回原信编号、发件人和校验码。**10 封全部匹配，每封只回一次**，没有额外开启回信轮次。

## One run per version / 两个版本各跑一次

| Measurement / 指标 | v1.3.4 | v1.3.5 |
| --- | ---: | ---: |
| Plan length / 计划字符数 | 3,275 | 499 |
| Queen finished planning / 蜂后完成规划 | 46.95 s | 9.70 s |
| First worker started / 首只启动 | 18.06 s | 8.24 s |
| Last worker started / 末只启动 | 46.90 s | 9.25 s |
| Peak overlapping worker turns / 峰值重叠工蜂轮次 | 12 | 15 |
| Messages issued before planning ended / 定稿前发信 | 10 | 0 |
| Mean send to acceptance / 发出到收件线程接受的平均耗时 | 10.87 s | 2.5 ms |
| Matching numbered replies / 匹配的编号回执 | 10/10 | 10/10 |
| Last worker finished / 末只完成 | 67.51 s | 46.38 s |

Both runs used the same queen model and reasoning effort. We fixed the team size and routing. In v1.3.4 the prompt required all senders first and repeated receipt instructions for each reviewer. In v1.3.5 the queen chose the order and reused the rules in the original goal. Four reviewers also used lower reasoning effort. The differences include these changes and normal run-to-run variation. Neither the team size nor the times predict what an arbitrary goal or account will get.

两轮使用同一蜂后模型和推理强度，人数与收发关系固定。v1.3.4 的提示要求先列出全部发件蜂，并逐个写回执规则。v1.3.5 由蜂后决定顺序，复用原任务里的规则。另有 4 只收件蜂使用了较低的推理强度。结果同时受这些变化和单次运行波动影响，不能把差值全部归于代码，也不能保证其他账号达到同样的并发或速度。

## What the clocks measured / 怎样计时

Time starts at the queen’s first turn. Overlap measures local turn starts and completions. Server-side token generation was not measured. All reviewers had started by 9.25 seconds. The first message went out at 20.42 seconds. The 2.5 ms average measures local observation of a send through acceptance into a running turn. The actual numbered replies arrived **18.16 seconds after sending on average**. No messages were sent during planning in this particular v1.3.5 run. See the [streaming tests](../tests/stream-plan.test.mjs) for that case.

从蜂后启动计时。并发指本机记录的工蜂执行轮次重叠，无法据此判断服务端是否同步生成内容。所有收件蜂在第 9.25 秒前已启动，第一封信到第 20.42 秒才发出。平均 2.5 毫秒指本地观察到发信至收件轮次确认接受的耗时。**实际等到编号回执平均需要 18.16 秒。** 本次新版实跑没有在定稿前发信，该情形见[流式派工测试](../tests/stream-plan.test.mjs)。

## Per-message timings / 逐信耗时

The table omits private run identifiers. Times are relative to the queen’s start. Each reviewer returned two receipts in one final answer. / 表中省略运行标识。发信和回执时刻都从蜂后启动算起。每只收件蜂在同一份最终答复中返回两条独立回执。

| Route / 路线 | Sent / 发信 (s) | Accepted after / 接受耗时 (ms) | Reply / 回执 (s) |
| --- | ---: | ---: | ---: |
| s1 → r1 | 20.417 | 4 | 40.506 |
| s2 → r2 | 20.505 | 3 | 39.488 |
| s3 → r3 | 21.353 | 2 | 34.411 |
| s4 → r4 | 20.826 | 1 | 35.347 |
| s5 → r5 | 21.200 | 5 | 46.378 |
| s6 → r1 | 22.596 | 2 | 40.506 |
| s7 → r2 | 20.445 | 1 | 39.488 |
| s8 → r3 | 20.433 | 3 | 34.411 |
| s9 → r4 | 20.818 | 2 | 35.347 |
| s10 → r5 | 22.040 | 2 | 46.378 |

[The 18-message video is from an earlier v1.3.1 review. / 18 条消息的视频来自更早的 v1.3.1 验收。](REAL-RUN.md)
