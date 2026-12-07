# Reveric 表结构速查（高频表）

完整 schema 以 app 内 drift 定义为准（源码只读引用：
`/Users/yueming/Workspace/Benyue/PaperPlugins/reveric/lib/shared/database/novel_content_database.dart`）。
本文只列落库高频表的**写库必填列**。

## 主库 `reveric.sqlite`

### assets（媒体资产）

```
id TEXT PK · type TEXT('image'|'video'|'audio') · content TEXT NULL
name TEXT · novel_id TEXT · batch_id NULL · purpose TEXT('reference'|'avatar'|'cover'|
  'pre-production'|'production.generated') · source TEXT('generated'|'uploaded')
path TEXT(file_workspaces 相对路径) · sha256 TEXT · metadata_json TEXT
favorite INT(0) · in_library INT · created_at INT(秒) · updated_at INT · deleted_at INT(0)
```

INSERT 模板（dict 驱动，14 列全给）：

```python
cols = {"id":"ast_XXX","type":"image","content":None,"name":"ref_xxx","novel_id":"scr_WYDP01",
 "batch_id":None,"purpose":"reference","source":"generated","path":"file_workspaces/scr_WYDP01/images/x.png",
 "sha256":sha,"metadata_json":json.dumps({"origin":"pipeline","note":"..."},ensure_ascii=False),
 "favorite":0,"in_library":1,"created_at":now,"updated_at":now,"deleted_at":0}
```

### generation_tasks（云端生成留痕）

必填 12+ 列 NOT NULL 无默认，**必须 dict 驱动**。常用列：
`kind('video')` · `id` · `draft(0)` · `novel_id` · `source_type('production_clip')` ·
`source_id(clip id)` · `provider_id('apiz-h3')` · `provider_type('doubao')` ·
`model_id('minimax-h3')` · `provider_task_id` · `polling_url` · `output_url NULL` ·
`status('completed'|'running'|'failed')` · `request_json` · `submitted_at` ·
`completed_at NULL` · `created_at` · `updated_at` · `deleted_at(0)`

### novels（主库）

`cover_asset_id` 挂封面资产 id；`content_database_path` 指向工作区相对路径
（`novel_workspaces/scr_WYDP01_v2.sqlite`）。

## 工作区 `scr_WYDP01_v2.sqlite`

### character_profiles（人物）

```
id TEXT PK · name · role('protagonist'|'supporting') · gender('male'|'female'|'unknown')
aliases/tags/behavior_tags TEXT JSON('[]') · biography/appearance/description/current_state TEXT
avatar_asset_id TEXT NULL · photos JSON NULL（写 NULL 或 [{"asset_id","name"}]）
voices JSON NULL（写 NULL） · identity/age/motivation/arc/personality TEXT
first_appear_chapter_id TEXT NULL · sort_order INT · created_at/updated_at/deleted_at INT(秒)
```

### locations（地点）

`photos/tags/meta` 三列语义与 character_profiles 不同：**tags 是纯 TEXT（空串 OK）**，
photos/meta JSON 可 NULL。其他列：id/name/description/type/parent_id/status/sort_order/时间戳。

### screenplay_scenes（场景）

`id` · `screenplay_id` · `episode_id` · `beat_id NULL` · `title` · `emotion JSON` ·
`events JSON` · `synopsis` · `stage('final')` · `page_eighths` · `dialogue_line_count` ·
`word_count` · 时间戳。

### screenplay_scene_elements（剧本元素，有 CHECK）

`id` · `scene_id` · `episode_id` · `type` · `text` · `character_id` · `extension` ·
`interior_exterior` · `location_id` · `time_label` · `sort_order` · 时间戳。

两条唯一索引：
- `(episode_id, sort_order)` 全局唯一
- `(scene_id, type)` 仅 `scene_heading` 类型唯一（一场一条 heading）

### screenplay_scene_characters（场景↔角色）

`id` · `scene_id` · `character_id` · `sort_order` · 时间戳。

### production_clips（拆镜表）

```
inputs JSON('[]') · character_id NULL · location_id NULL · item_id NULL
style_selection NULL · generate_audio NULL · last_applied_generation_task_id NULL
id TEXT PK · episode_id · kind('video') · scene_id · sort_order · title
prompt TEXT · error_dismissed(0) · provider_id NULL · model_id NULL
reference_mode TEXT('reference'|'none'，NOT NULL) · duration_ms · ratio('9:16')
resolution('720p') · adopted_asset_id NULL · created_at/updated_at/deleted_at
```

### canvases / canvas_nodes（画布）

`canvases`：`id` · `name` · `description` · `kind('user'|'production')` · `sort_order` ·
`layout NULL` · 时间戳。
`canvas_nodes`：`id` · `canvas_id` · `type('image'|'video')` · `ref_type('asset'|'production_clip')` ·
`ref_id` · `title` · `content('')` · `x/y/width/height FLOAT` · `style NULL` ·
`z_index(0)` · `sort_order` · `parent_id NULL` · 时间戳。**sort_order NOT NULL**。

### video_editings（时间线）

`id`（uuid） · `title` · `document JSON（reveric.editing v1 契约，见 contracts.py）` ·
`revision INT` · `created_at` · `updated_at` · `deleted_at`。
同 title 覆盖时 `revision = revision + 1`。
`screenplay_episodes.editing_id` 指向它。

## 外链关系（谁指向谁）

```
novels.content_database_path ──→ 工作区文件
novels.cover_asset_id ──→ assets.id
character_profiles.avatar_asset_id ──→ assets.id
character_profiles.photos[].asset_id ──→ assets.id
screenplay_episodes.editing_id ──→ video_editings.id
production_clips.episode_id ──→ screenplay_episodes.id
production_clips.scene_id ──→ screenplay_scenes.id
production_clips.adopted_asset_id ──→ assets.id
canvas_nodes.ref_id ──→ assets.id 或 production_clips.id（看 ref_type）
generation_tasks.source_id ──→ production_clips.id
```

## 幂等与查询模式

按 sha256 反查资产：

```python
aid = m.execute("select id from assets where sha256=? and deleted_at=0", (sha,)).fetchone()
```

按集取 clips（sort_order 序）：

```python
clips = w.execute("select * from production_clips where episode_id=? and deleted_at=0
                   order by sort_order", (epi,)).fetchall()
```
