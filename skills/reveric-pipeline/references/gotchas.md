# Reveric 写库坑位（2026-12-07 实测）

来源：产线仓 `短剧产线/docs_reveric_gotchas.md` 与实际排障记录。写库前必读。

## 1. JSON 列禁写空字符串（最隐蔽的一坑）

`character_profiles.photos / .voices / .aliases / .tags / .behavior_tags`
走 drift 的 `TypeConverter`，底层是 `jsonDecode()`。写 `''` 抛 `FormatException`
→ **整条 SELECT 映射失败** → 人物列表显示 0（连 app 自己「新建角色」建的行一起消失）。

- 可空列（photos / voices）：写 `NULL`
- 非空列（aliases / tags / behavior_tags）：写 `'[]'`
- **注意** `locations.tags` 是纯 TEXT 不是 JSON，空串没问题

## 2. 枚举值要照抄源码

| 表.列 | 合法值 | 写错的症状 |
|---|---|---|
| `canvases.kind` | `user` / `production`（`canvasKinds = [canvasKindUser]`） | 写 `look` 画布列表查不出来 |
| `generation_tasks.status` | `completed` | 写 `succeeded` 让 app 启动报 `VideoTasks startup recovery failed` |
| `screenplay_scene_elements.type` | `scene_heading/action/character/parenthetical/dialogue/transition/subtitle/note` | CHECK 约束拒绝 INSERT |

`scene_heading` 有额外 CHECK：`text=''`、`character_id IS NULL`、`extension=''`、
`time_label` 非空、`interior_exterior ∈ interior|exterior|interior_exterior`。
非 heading 元素则要求 `interior_exterior/location_id/time_label` 全 NULL。

## 3. 时间戳一律秒级（10 位）

全库 `created_at/updated_at/deleted_at` 是 10 位秒。写毫秒（13 位）会被 app
按秒解析成公元 58900 年，行被**静默排除**（UI 不报错）。

`deleted_at` 语义：`0` = 未删除；软删除写秒级时间戳（不是 -1）。

## 4. 写库操作纪律

- **先杀 app 再改库**：`pkill -x Reveric` → 改 → `open -a Reveric`
  （app 运行时改库，它的内存态会覆盖回去）
- **INSERT/UPDATE 用 dict 驱动显式列名**（手数逗号必错；
  `favorite`/`deleted_at` 等 NOT NULL 无默认）
- 改库前置检查：主库 `BEGIN IMMEDIATE` 试锁，锁失败说明 app 在跑

## 5. 已知遗留垃圾（别当数据看）

- `cha_60FRLP`（名字 "a a a a"）：UI 调试残留
- `cha_WY_test_copy`（测试-许知夏拷贝）：seed 时的模板拷贝
- 旧工作区 `scr_WYDP01.sqlite`：app 重建 schema 前的遗留，**别写它**

## 6. 幂等与重挂

- `assets` 按 `sha256` 幂等：同哈希不重复登记（`sync_assets_to_reveric.py` 已内置）
- **重抽镜后 sha 变化 → sync 新建 asset → 但 `production_clips.adopted_asset_id`
  不会自动重挂**，需按新 sha 反查 asset id 手动 UPDATE
- `timeline_import.py` 只取 `adopted_asset_id IS NOT NULL` 的 clips——
  先挂资产再导时间线

## 7. 排障速查：UI 显示空但数据在库里

1. 先查 JSON 列有没有 `''`（见 #1，最常见）
2. 查时间戳是不是秒级（见 #3）
3. 查枚举值（见 #2）
4. 查 `deleted_at` 是否被误写非 0
5. 查 app 是否在改库后没重启（内存态覆盖）
