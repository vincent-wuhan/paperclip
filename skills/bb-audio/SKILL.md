---
name: bb-audio
description: >
  Use for producing audiobooks and radio-drama episodes from a source text:
  dismantling a book into per-episode chapter specs, batch-synthesising each
  line with MiniMax TTS, and mastering the chapter audio to broadcast
  loudness. Covers the pipeline (dismantle → TTS → master → register), the
  copyright red lines, and the cost/character accounting rules.
---

# bb-audio 有声书制作技能

把书稿做成可直接上架的有声专辑。产线五步：**拆书 → 剧本 → 分章 → TTS → 母带登记**。

只做**自有内容或公版书**。版权红线见 §4，不可绕过。

## 一、产线七段（与 bb-video 对齐）

`选题（拆哪本书）→ 剧本（改编+对白）→ 分章（章节切分+音色绑定）→ 生成（TTS 逐段）→ 合成（母带）→ 审片（人审抽样）→ 分发（M1 不做）`

每段完成在 issue 评论报进度，并调 `advance-stage` 带成本与耗时。

## 二、执行面（scripts/）

### 1. 拆书 → spec.json

按 `references/dismantle.md` 的结构与红线自检产出：

```
{ "book": ..., "episode": 1, "voices": {"旁白": "male-qn-qingse"},
  "chapters": [{"title": "晨雾", "segments": [{"speaker": "旁白", "text": "..."}]}] }
```

要点：正文口语化可直接朗读（数字读法写全）；每章 300–800 字、单章上限 3000 字；每集开头 30 秒抛钩子；章标题用内容性短标题。

### 2. TTS 批产

```bash
python3 scripts/tts_batch.py --input <outputDir>/<书名>/EP<n>/spec.json --out <outputDir>
```

- 密钥只从环境变量 `MINIMAX_API_KEY` 读（magpie 的 `minimax-cn` key 即用此）
- 先 `--dry-run` 看预估字符与成本再真跑
- 产出 `<outputDir>/<书名>/EP<n>/NN-<章名>.mp3` + `manifest.json`（含 `usage_characters` 实际计费与音频时长）

### 3. 母带

```bash
python3 scripts/master.py --dir <outputDir>/<书名>/EP<n>
# 需要氛围底噪：--ambience generate（程序化粉噪，禁止从成片原声提取）
```

规范抄短剧产线：`amix normalize=0`（默认会把音量除以路数）、`alimiter=limit=0.95`、`loudnorm=I=-19:TP=-1.5:LRA=11`（有声书用 -19 LUFS，比短剧的 -16 更耐听）。产出 `mastered/*.m4a` + `mastering.json`（每章前后响度与真峰）。

## 三、成本与额度

- MiniMax `t2a_v2`，HD `speech-2.8-hd` ¥3.5/万**计费字符**；1 汉字 ≈ 2 计费字符（实测 16 汉字 → 30 字符）
- 实测参考：一集 3000 字 ≈ ¥2；一部 10 万字 ≈ ¥66
- 计费池与文本共用（5 小时窗 + 周窗双重限制）。耗尽时返回 `status_code=2056`：**重试无用，必须上抛**（`magpie` 额度看 `GET /v1/magpie/quotas`）
- 报告成本时用脚本产出的 `usage_characters` 折算，不估算

## 四、版权与人物红线（不可绕过）

1. **只做自有内容或公版书**（作者逝世满 50 年）。AI 改写不规避版权——法律判"实质性相似"而非文字重合度（琼瑶诉于正案标准），版权期内作品不做 AI 改写二创
2. **角色名一律自创**，不与知名作品角色撞名（蹭名构成不正当竞争 + 商标风险）
3. **不涉真人**：提示词与生成结果都不出现明星名；生成结果明显像真人要弃用
4. **音色复刻只用于自己已授权的声音**（声音参照肖像权保护，2024 已有 AI 配音侵权判例）
5. 公版角色（孙悟空/聊斋人物）名字与文字形象可自由用，但避开当代改编者独创的视觉设计

## 五、纪律

- 分章完成即报进度（`advance-stage`，带 `¥N` / `N分钟`），不攒到最后
- 全章完成调 `register-record` 登记分集（issueId/filePath/durationSec）
- TTS 池耗尽、ffmpeg 失败、素材缺失 → 在 issue 评论说明卡点并标 blocked，不要静默重试
- 密钥、账号凭据不写进 issue 评论、不进日志
