#!/usr/bin/env python3
"""bb-audio 母带混音：把一章的 TTS 分段拼成成品音频。

规范抄短剧产线（短剧产线/tools/README.md、final_cut.py）：
  - 多路 amix 必须 normalize=0（默认会把音量除以路数）
  - alimiter=limit=0.95 → loudnorm=I=-16:TP=-1.5:LRA=11
  - 底噪程序化合成，禁止从成片原声提取

与短线的差别：有声书以语音为主，默认不叠底噪；需要氛围底噪时用 --ambience 指定一个
程序化生成的环境声文件（见 make_ambience），音量压到语音之下。

输入：tts_batch.py 产出的目录（含 manifest.json 与各章 mp3）。
输出：同目录下 mastered/<章节>.m4a + mastering.json（响度事实）。
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

FFMPEG = "ffmpeg"
LOUDNORM = "loudnorm=I={i}:TP={tp}:LRA={lra}"
# 有声书响度目标：语音类内容常取 -19 LUFS（广播 audiobook 标准），比短剧的 -16 更耐听
DEFAULT_I = -19
DEFAULT_TP = -1.5
DEFAULT_LRA = 11


def run(cmd: list[str]) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, capture_output=True, text=True)


def measure(path: Path) -> dict:
    """两遍 loudnorm 的第一遍：测量输入响度。"""
    r = run([FFMPEG, "-hide_banner", "-i", str(path), "-af", "loudnorm=I=-19:TP=-1.5:LRA=11:print_format=json", "-f", "null", "-"])
    m = re.search(r"\{[^{}]*\"input_i\"[^{}]*\}", r.stderr, re.S)
    if not m:
        raise RuntimeError(f"无法测量响度: {path.name}\n{r.stderr[-300:]}")
    return json.loads(m.group(0))


def master_one(src: Path, dst: Path, *, target_i: float, tp: float, lra: float, ambience: Path | None, ambience_db: str) -> dict:
    filt = f"aresample=44100,aresample=async=1:first_pts=0"
    inputs = ["-i", str(src)]
    if ambience:
        # 底噪：循环铺满 + 压低音量，与语音 amix（normalize=0）
        inputs += ["-stream_loop", "-1", "-i", str(ambience)]
        filt = (
            f"[0:a]{filt}[vo];[1:a]volume={ambience_db},aresample=44100[amb];"
            f"[vo][amb]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,"
            f"alimiter=limit=0.95,{LOUDNORM.format(i=target_i, tp=tp, lra=lra)}"
        )
    else:
        filt += f",alimiter=limit=0.95,{LOUDNORM.format(i=target_i, tp=tp, lra=lra)}"
    dst.parent.mkdir(parents=True, exist_ok=True)
    r = run([FFMPEG, "-y", "-hide_banner", *inputs, "-filter_complex" if ambience else "-af", filt, "-c:a", "aac", "-b:a", "128k", str(dst)])
    if r.returncode != 0:
        raise RuntimeError(f"母带失败: {src.name}\n{r.stderr[-400:]}")
    return measure(dst)


def make_ambience(dst: Path, seconds: int = 60, color: str = "pink") -> Path:
    """程序化生成环境底噪（默认粉噪，接近室内空气声）。不从任何成片提取。"""
    dst.parent.mkdir(parents=True, exist_ok=True)
    r = run([FFMPEG, "-y", "-hide_banner", "-f", "lavfi", "-i", f"anoisesrc=color={color}:duration={seconds}:amplitude=0.05", str(dst)])
    if r.returncode != 0:
        raise RuntimeError(f"底噪生成失败\n{r.stderr[-300:]}")
    return dst


def main() -> int:
    ap = argparse.ArgumentParser(description="bb-audio 母带混音")
    ap.add_argument("--dir", required=True, help="tts_batch 产出的集目录（含 manifest.json）")
    ap.add_argument("--i", type=float, default=DEFAULT_I, help=f"目标响度 LUFS（默认 {DEFAULT_I}；短剧规范为 -16）")
    ap.add_argument("--tp", type=float, default=DEFAULT_TP)
    ap.add_argument("--lra", type=float, default=DEFAULT_LRA)
    ap.add_argument("--ambience", help="环境底噪文件；不给则不叠底噪。传 'generate' 自动程序化生成粉噪")
    ap.add_argument("--ambience-db", default="-32dB", help="底噪相对语音的音量（默认 -32dB）")
    args = ap.parse_args()

    book_dir = Path(args.dir).expanduser()
    manifest_path = book_dir / "manifest.json"
    if not manifest_path.exists():
        print(f"缺 manifest.json: {book_dir}", file=sys.stderr)
        return 2
    manifest = json.loads(manifest_path.read_text())
    if manifest.get("dry_run"):
        print("manifest 来自 dry-run，没有可混音的音频", file=sys.stderr)
        return 2

    ambience: Path | None = None
    if args.ambience:
        ambience = make_ambience(book_dir / "ambience.wav") if args.ambience == "generate" else Path(args.ambience).expanduser()

    out_dir = book_dir / "mastered"
    report: list[dict] = []
    for f in manifest.get("files", []):
        src = Path(f["file"])
        if not src.exists():
            print(f"跳过（文件不存在）: {src}", file=sys.stderr)
            continue
        dst = out_dir / (src.stem + ".m4a")
        before = measure(src)
        after = master_one(dst=dst, src=src, target_i=args.i, tp=args.tp, lra=args.lra, ambience=ambience, ambience_db=args.ambience_db)
        report.append(
            {
                "chapter": f["chapter"],
                "title": f.get("title"),
                "file": str(dst),
                "input_i": float(before["input_i"]),
                "output_i": float(after["input_i"]),
                "output_tp": float(after["output_tp"]),
                "target_i": args.i,
            }
        )
        print(f"第{f['chapter']}章 {src.name} → {dst.name}  {before['input_i']} → {after['input_i']} LUFS", file=sys.stderr)

    summary = {"target_i": args.i, "target_tp": args.tp, "target_lra": args.lra, "ambience": str(ambience) if ambience else None, "chapters": report}
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "mastering.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2))
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
