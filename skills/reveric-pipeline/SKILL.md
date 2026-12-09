---
name: reveric-pipeline
description: >
  Use for writing data into the Reveric desktop app's sqlite databases
  (creation/charaters/scenes/clips/canvas/timeline). Covers the local
  Reveric-as-lathe layer for the 无影渡/典悔录 drama pipeline: how to
  seed workspaces, create screenplay scenes & elements, register
  production_clips, sync generated assets by sha256, set up reference
  canvases, and import video edit timelines. All writes follow strict
  gotchas (JSON columns, enums, epoch seconds) — read references/gotchas.md
  before any INSERT or UPDATE.
---

# reveric-pipeline · Reveric 落库技能

Reveric（`~/Library/Application Support/ai.reveric/`）是《无影渡》《典悔录》的**车床层**：
世界观、人物、地点、剧本 scenes/elements、production_clips、参考图画布、视频时间线、
generation_tasks 留痕，全部以 Reveric 为**系统记录（source of truth）**。
产线仓（`短剧产线/`）只是工具脚本与成品的载体；paperclip/bb-video 是治理层（不搬数据）。

## 数据位置

- **主库**：`~/Library/Application Support/ai.reveric/reveric.sqlite`
  （novels / assets / generation_tasks / app_states / plugin_* 等）
- **工作区**：`~/Library/Application Support/ai.reveric/novel_workspaces/<id>.sqlite`
  （character_profiles / documents / locations / canvases / canvas_nodes /
  screenplay_* / production_clips / video_editings 等 33 表）
- **《无影渡》当前工作区**：`novel_workspaces/scr_WYDP01_v2.sqlite`（不是旧 `scr_WYDP01.sqlite`——
  旧库是 app 重建 schema 前的遗留，别写错）
- **文件工作区**：`~/Library/Application Support/ai.reveric/file_workspaces/scr_WYDP01/{images,videos,audio}/`
  （assets.path 是这里的相对路径）

## 写库铁律（违反任何一条会让 app 列表显示 0 或行被静默排除）

写任何 INSERT/UPDATE 前先读 [references/gotchas.md](references/gotchas.md)。速记：

1. **JSON 列禁写空字符串**（`photos/voices/aliases/tags/behavior_tags`）——可空列写 `NULL`，非空列写 `'[]'`
2. **枚举值照抄源码**：`canvases.kind` 只有 `user`/`production`；`generation_tasks.status` 用 `completed`
3. **时间戳一律秒级**（10 位）；`deleted_at` 0=未删，软删写秒级时间戳
4. **INSERT/UPDATE 用 dict 驱动显式列名**，不要手数逗号
5. **改库前先 `pkill -x Reveric`，改完 `open -a Reveric`**（app 运行时改库会被内存态覆盖）
6. 改库前置检查：主库 `BEGIN IMMEDIATE` 试锁（app 运行中会锁失败）

## 七步流程（从「立项一段剧」到「时间线入库」）

工具根目录：`短剧产线/tools/`（产线仓，绝对路径
`/Users/yueming/Workspace/Benyue/PaperPlugins/短剧产线/tools/`）。
统一用 miniforge python：`~/miniforge3/bin/python3`。

1. **建工作区/种子数据**（一次性，已做过）：`wuyingdu_seed.py`
2. **场景化回填**（scans + elements + scene_characters）：`gap_backfill_ep01.py`（一次性，模式已固化）
3. **拆分镜为 production_clips**：当前是手写 INSERT（dict 驱动），
   EP302 起应改为在 Reveric app 内拆、或写 `clips_seed.py`（待做）
4. **生成产物同步**：`sync_assets_to_reveric.py --storyboard <sb.json> [--final <mp4>]`
   ——视频按 sha256 幂等登记 assets + 挂 clips.adopted_asset_id
5. **按 sha 重挂**（重抽镜后必做）：sync 不会自动重挂已变化的 clip，需手写
   按 sha256 反查新 asset id 再 UPDATE production_clips.adopted_asset_id
6. **参考图画布**：`canvas_setup.py`（建 canvases + canvas_nodes，kind=user）
7. **时间线导入**：`timeline_import.py --episode <epi_id> --title <题> --ratio 9:16`
   （读 clips → video_editings，revision 自增）

另有 `storyboard_export.py --episode <epi> --out <json>`：
**从 Reveric clips 反向导出产线 storyboard.json**（EP302 起分镜源头在 Reveric，导出件只是交换格式）。

## 表结构速查

详见 [references/schema.md](references/schema.md)。高频表：

- `character_profiles`（工作区）：id/name/role/biography/appearance/avatar_asset_id/photos/…
- `screenplay_scenes` + `screenplay_scene_elements`（工作区）：剧本场景与四类元素
  （scene_heading/action/character/dialogue，有 CHECK 约束）
- `screenplay_scene_characters`：场景↔角色挂接
- `production_clips`（工作区）：拆镜表，episode_id/sort_order/title/prompt/adopted_asset_id
- `canvases` + `canvas_nodes`（工作区）：画布与节点（ref_type=asset/production_clip）
- `assets`（主库）：id/type/name/novel_id/purpose/source/path/sha256
- `video_editings`（工作区）：时间线文档 JSON，revision 自增
- `generation_tasks`（主库）：云端生成留痕（provider_task_id/status/request_json）

## 常见坑

- **写错工作区文件**：`scr_WYDP01.sqlite`（旧）vs `scr_WYDP01_v2.sqlite`（当前）——
  工具里写死的是 v2，新脚本也要用 v2
- **app 列表显示 0**：十有八九是 JSON 列写了 `''` 导致整条 SELECT 映射失败，不是查询逻辑问题
- **画布缩略图不显示**：assets.path 指向的文件不在 file_workspaces 下，或 canvas_nodes.ref_id 写错
- **时间线只有部分 clips**：`timeline_import.py` 只取 `adopted_asset_id IS NOT NULL` 的行——
  先把所有 clip 挂上资产再导
- **sha 变了但 clip 没重挂**：sync 只登记新 asset，不自动改 adopted_asset_id

## 产线联动（不在本 skill 内）

- 生成：`freevideo_local.py`（本地镜）+ `gen_apiz_storyboard.py`（云端台词镜）
  ——两者自动调 `ops_hook.py` 做成本回流（bb-video 台账）
- 终剪/字幕/QC：`final_cut_sb.py` / `subtitles.py` / `review_qc.py`
- 详见产线仓 `短剧产线/README.md` 与 `短剧产线/docs_reveric_gotchas.md`

## 统一入口：reveric.py（六脚本收编）

散装脚本已收编为统一入口 `短剧产线/tools/reveric.py`，按创作流程排列：

```bash
~/miniforge3/bin/python3 tools/reveric.py <子命令> [参数]
```

| 子命令 | 用途 | 说明 |
|---|---|---|
| `audit --episode N` | **全链完整性审计** | scenes/elements/节拍挂接/clips 挂资产/每镜留痕数/版本链/时间线/画布回指，一次全覆盖 |
| `sync` | 生成产物同步 | 透传 sync_assets_to_reveric.py（assets sha 幂等 + clips 挂接） |
| `staging` | 粗剪版本链 | 透传 staging_sync.py（自动附带 QC 报告与中英字幕） |
| `timeline` | 时间线导入 | 透传 timeline_import.py（video_editings，revision 自增） |
| `export` | 反向导出 | 透传 storyboard_export.py（Reveric 为源头 → storyboard.json） |
| `canvas` / `scenes` / `seed` | 画布/场次化/建库 | EP001 特化脚本（一次性） |

透传参数时用 `--` 分隔：`reveric.py sync -- --storyboard <path> --final <mp4>`

**每集标准收尾顺序**：
```
final_cut_sb → subtitles.py → review_qc.py →
reveric.py sync → reveric.py staging → reveric.py timeline → reveric.py audit --episode N
```
`audit` 是最后一道：每镜留痕数、节拍挂接、画布回指全覆盖，缺什么一眼可见。

## 抽离性约束（双写镜像架构）

**裁定（2026-12-08）**：Reveric 是**工作台**（可视化+人工精修），产线仓是**镜像真相源**
（storyboard.json / refs.json / 各版 mp4 / FORESHADOW.md / 分集大纲）。

- 所有 Reveric 操作能力收编在本 skill + `reveric.py`，**schema 细节不外泄到调用方**——
  换平台时只重写 reveric.py 与实现模块，skill 纪律与产线镜像数据原样保留
- 双写纪律：每个创作决策同时落在产线仓（文件）与 Reveric（库），两边一致可校验
  （`audit` 即校验器）
- 不为 Reveric 写 API/插件——工作台层耦合被 reveric.py 单文件隔离，抽离成本 = 重写一个文件

## 圆桌模型路由（2026-12-09 配置）

per-agent 覆盖存在 `agents.provider_id/model`（按 slug 定位，`mode='council'` 的 6 成员；id 是 UUID，别拿 slug 当 id 更新）：

| 成员 | provider / model | 分账理由 |
|---|---|---|
| 剧情架构师 plot_architect | minimax / MiniMax-M3 | 结构伏笔高潮设计，重推理低频 |
| 世界观构建师 world_builder | minimax / MiniMax-M3 | 规则自洽需深推 |
| 主题守护者 theme_guardian | token-yuemin / glm-5.3 | 网关订阅池零边际 |
| 角色分析师 character_analyst | token-yuemin / glm-5.3 | 同上 |
| 叙事节奏师 pacing_expert | token-yuemin / glm-5.3-flash | **每集每版必跑**，快模型 |
| 冲突设计师 conflict_designer | token-yuemin / glm-5.3-flash | 同上 |

`token-yuemin`（token.yueming.xin 网关，anthropic 型）已启用并补 flash 模型。
缺省回退：成员无专属配置时跟会话模型（mode_run_resources.dart:264）。

## 挂载与触发（2026-12-09 桥1）

- 本 skill 软链在 `~/.claude/skills/reveric-pipeline`（3100 实例的 skill 扫描目录，
  与 bb-video 同源）。单一来源：改 paperclip/skills/ 即生效，两处始终一致。
- agent 派单触发：bb-video issue 的剧本段任务描述中包含「按 reveric-pipeline skill 落库」时，
  agent 在 harness 会话中加载本 skill，调用 `短剧产线/tools/reveric.py` 子命令执行。
- 首次端到端实跑：EP004 开单时验证。
