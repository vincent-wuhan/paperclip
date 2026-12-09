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

## 8. 留痕类写入（generation_tasks）三要素

generation_tasks 是车床的「加工日志」——300 集长跑时的成本审计与产能分析底账。
留痕写入必须满足：

1. **status 合法枚举**：`completed` / `running` / `failed`。写成 `succeeded` 会被 app 过滤
2. **秒级时间戳**（submitted_at / completed_at / created_at / updated_at）
3. **source_id 必须与 production_clips 实际 id 对齐**：
   id 规则是 `clip_WY{集号后缀}_{镜号:02d}`（如 EP001 镜 7 = `clip_WY01_07`，
   EP301 镜 4 = `clip_WY301_04`）。硬编码丢集号 = 记录写了但永远查不到关联

其他要点：
- 本地镜（FreeVideo）也要留痕：`provider_id='freevideo-local'`，零现金但占 GPU 产能，
  是产能分析的必要数据（`freevideo_local.py` 已内置）
- 幂等：id 用「seed/任务号哈希」保证重跑不重复

## 9. app 运行中外部 insert 的感知问题

drift/内存态架构：app 启动时把数据读进内存，**外部改库后 UI 感知不到**（不只是写冲突）。
表现：数据在库里、SQL 跑得通，但 UI 列表/详情页是旧的。

**纪律：任何外部写库（INSERT/UPDATE/DELETE）之后必须完整重启 app**
（`pkill -x Reveric && open -a Reveric`）。仅 `open -a` 不够——那只是把已运行的窗口调前台，
不会重新加载 sqlite。

## 10. 本地空镜幻觉人声（音频穿帮）

FreeVideo 本地引擎给「无台词空镜」幻觉出含糊人声——训练数据污染。
EP001 镜 9 实例：空镜音轨混入「疼死」「字幕by索兰娅」「謝謝觀看」等
盗版素材水印语音，成片里像「外语/不是中文」。

**防护**（`final_cut_sb.py` 已内置，norm 阶段自动执行）：
- 判定：`route=local` 且无 `dialogue` 的镜，音轨 RMS > 2500 视为可疑人声
- 处理：直接剥音轨（`-an` 重编码），空镜静音与前后镜衔接最安全
- 阈值保守宁错杀：空镜无声损失为零，幻觉人声是硬穿帮

**验证手段**：`faster_whisper`（miniforge 已装）对成片可疑时段转写，
出现与台词无关的文本即幻觉音。 QC 流程建议对本地镜音轨抽检转写。

## 11. generation_tasks.request_json 必须 app 契约（2026-12-09 重大事故）

**症状**：「场次保存失败。本地草稿仍在」+ 日志刷 `Unsupported generation request`。
**根因**：留痕脚本写自由格式 request_json → app drift 层逐行 fromJson 崩 → 保存场次触发 watcher
重读该表被带崩。67 条不合规行致 app 功能性瘫痪。
**契约**：`{"version":1,"kind":"video","request":{version:1,model_id,prompt,mode,resolution,ratio,duration_seconds,...}}`
原始留痕放旁支键 `pipeline_meta`（app 忽略未知键）。产线两脚本模板已修（gen_apiz/freevideo_local）。
**教训**：往 app 的表写数据前，必须先查该表的 fromJson/toJson 契约——「能 INSERT」≠「app 能读」。

## 12. 剧本元素契约：dialogue 前必有 character 行（2026-12-09 第二次保存崩溃）

**症状**：「场次保存失败」+ `dialogue_character_required`。
**契约**（ScreenplayDocument.validate）：
- 每场首元素必须 `scene_heading`
- `dialogue`/`parenthetical` 前必须有同场 `character` 行（action 等其他类型会重置）
- **`dialogue.character_id` 必须 NULL**——说话人由前面的 character 行表达
- CHECK：heading 要 time_label 非空等；非 heading 三列 NULL；character 要 character_id 非空

**模板**：`scene_heading → action → character(cha_id) → dialogue(NULL, 台词)`。
EP001 六条已补 character 行修复。写剧本元素回填脚本时按此模板组装。
