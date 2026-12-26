# Asset provenance

| Paths | Source and preparation |
| --- | --- |
| `docs/media/v233-{handoff,evidence,recovery}-{en,zh}.gif` and `docs/demos/codex-swarm-v2.3.3.html` | Illustrated scenarios with this repository’s meadow and role sprites, wing animation from `flight.js`, and new captions and paths. The six 960 × 500 GIFs use timed frames from the bilingual offline demo. The timing and choices are illustrative. The HTML embeds its artwork and runs locally. The adjacent `codex-swarm-v2.3.3-demo.zip` contains exactly this HTML file. |
| `docs/media/v233-overview.png` and `docs/media/v233-review.png` | The v2.3.3 panel rendered against the [simulated warehouse plan](demos/warehouse.mjs), using local placeholder paths and fixed labels. No customer task, account, live service or private transcript was used. |
| `docs/media/v194-*` and `codex-swarm-1.9.4.html` | Local 1.9.4 panel, sanitized [pagination exercise](DEMOS.md#pagination), continuous GIFs and offline canvas animation with localized captions and adjusted flight paths. |
| `skills/codex-swarm/scripts/art/{queen,scout,builder,verifier,scribe,worker}.png` | Six roles from an image atlas generated for this project with OpenAI image generation. The atlas was split into cells, color-quantized, and centered on transparent canvases. |
| `skills/codex-swarm/scripts/art/meadow.png` | A separate woodland apiary background generated for this project with OpenAI image generation, then resized and quantized. |
| `skills/codex-swarm/scripts/art/flight.json` | A curated community-garden activity example. The public fixture uses illustrative timestamps, a generic model label, and newly written sample messages. |
| `docs/media/review-en.gif`, `docs/media/review-zh.gif` and the v1.4.0 Release GIFs | English and Chinese exports from the same recorded two-team [review exercise](REVIEW.md#eight-bees). The landscape exports run for 30 seconds and the portrait exports run for 15 seconds. Captions summarize events and the examples include deliberately seeded errors. |
| v1.4.0 Release file `codex-swarm-review.html` | Offline player using the project’s pixel art, flight renderer and GIF encoder. It groups 133 events into 30 steps, preserves their relative timing in the chart and uses short role labels. It omits workspace paths, prompts, raw transcripts, service URLs and session identifiers. The message codes are derived from the two fixture files. |
| `docs/media/swarm-replay.gif`, `docs/media/follow-08.gif` | v1.3.1 panel exports at 1× from an illustrative 15-worker app review. The second export follows the cart builder. |
| `docs/media/click-to-follow.gif` | Screen capture of selection and playback in the offline v1.3.1 demo with a pointer highlight. |
| `docs/media/dispatch-15.gif` | v1.3.1 export at 2× from a recorded run of 15 independent read-only tasks. No worker messages were part of this test. |
| `docs/media/garden.gif`, `docs/media/garden-flow.gif`, `docs/media/garden-mentions.gif` | v1.3.1 panel exports at 2× using the event order of the earlier community garden run. The views show bee activity, task routing and named messages. |
| `docs/media/panel-overview.png`, `docs/media/worktree-diff.png` | Screenshots of the v1.3.1 panel with synthetic session-refresh data and an illustrative patch. |
| `docs/media/swarm-replay.mp4` | Compact bilingual cut made with the v1.3.1 hive renderer, sample handoffs and a separate chart of recorded local turn intervals. |
| Release files `codex-swarm-demo.html`, `codex-swarm-15.mp4` | Standalone view-only player with embedded art, the panel renderer and three scenes, plus the full-resolution bilingual video. |
| `docs/media/swarm-live.gif`, `docs/media/real-15.gif` | A real read-only review of codex-swarm at 62b4058. The overview shows all 18 sends and their processing results, with compressed timing. The second GIF follows the sampling review with bilingual captions. |
| `docs/media/real-messages.gif` | The v1.3.1 panel’s named-message view from that review, exported at 2×. |
| Release downloads `codex-swarm-real.html`, `swarm-live.mp4`, `real-15.mp4`, `real-15-full.gif`, `codex-swarm-real-gifs.zip` | Offline player, two captioned video cuts, full 2× panel export, and five GIFs including worker 09 in focus. See the [run evidence](REAL-RUN.md). The offline player removes private identifiers and simplifies task labels. |

The earlier sorting and community garden replays use shifted timestamps and shortened display text. They omit account, session and workspace details. Playback advances by event. The chart in the video uses elapsed times from the recorded run. See the [demo gallery](DEMOS.md) for the method and sample labels.

These assets are distributed with the project under its [MIT license](../LICENSE), to the extent of the contributors’ rights. The source art was generated for this interface. The redistribution includes no icons or screenshots taken from the Antigravity application. For the provider’s treatment of generated output, see [OpenAI’s terms](https://openai.com/policies/terms-of-use/#content).
