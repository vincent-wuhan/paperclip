#!/usr/bin/env python3
"""bb-audio TTS 批产：把拆书产出的章节 JSON 逐段合成为 mp3。

输入：拆书模板（references/dismantle.md）输出的 JSON ——
  { "book": "书名", "episode": 1, "voices": {"旁白": "voice_id", ...},
    "chapters": [{"title": "第一章", "segments": [{"speaker": "旁白", "text": "..."}]}] }

输出：<outputDir>/<书名>/EP<集号>/<章节序号>-<章节标题>.mp3，以及 manifest.json（成本与时长事实）。

成本：MiniMax 按响应 extra_info.usage_characters 计费（实测 16 汉字 → 30 计费字符），
      speech-2.8-hd ¥3.5/万计费字符。本脚本只记录事实，不折算价目。

密钥：只从环境变量 MINIMAX_API_KEY 读取，绝不写盘、绝不打印。
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

API = "https://api.minimaxi.com/v1/t2a_v2"
YUAN_PER_10K_HD = 3.5
# 计费池耗尽：base_resp.status_code == 2056。重试无用，必须上抛。
POOL_EXHAUSTED = 2056
RETRYABLE = (500, 502, 503, 504)


class TtsError(Exception):
    def __init__(self, message: str, *, billable_chars: int = 0, pool_exhausted: bool = False):
        super().__init__(message)
        self.billable_chars = billable_chars
        self.pool_exhausted = pool_exhausted


def _post(api_key: str, body: dict, timeout: int) -> dict:
    req = urllib.request.Request(
        API,
        data=json.dumps(body).encode(),
        headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode())
    except urllib.error.HTTPError as e:
        raise TtsError(f"MiniMax HTTP {e.code}: {e.read().decode()[:200]}") from None
    except urllib.error.URLError as e:
        raise TtsError(f"MiniMax 不可达: {e.reason}") from None


def synthesize(api_key: str, text: str, voice_id: str, *, model: str, retries: int, timeout: int) -> tuple[bytes, dict]:
    """合成一段文本，返回 (mp3 字节, extra_info)。池耗尽立即上抛，不重试。"""
    if not voice_id:
        raise TtsError("缺 voice_id：t2a_v2 必须带 voice_setting.voice_id，否则 2013")
    body = {
        "model": model,
        "text": text,
        "stream": False,
        "voice_setting": {"voice_id": voice_id, "speed": 1.0, "vol": 1.0, "pitch": 0},
        "audio_setting": {"sample_rate": 32000, "bitrate": 128000, "format": "mp3", "channel": 1},
    }
    last: TtsError | None = None
    for attempt in range(retries + 1):
        try:
            r = _post(api_key, body, timeout)
            code = int((r.get("base_resp") or {}).get("status_code", -1))
            if code == POOL_EXHAUSTED:
                raise TtsError("MiniMax 计费池已耗尽（2056）", pool_exhausted=True)
            if code != 0:
                raise TtsError(f"MiniMax 返回 {code}: {(r.get('base_resp') or {}).get('status_msg')}")
            audio_hex = (r.get("data") or {}).get("audio") or ""
            if not audio_hex:
                raise TtsError("响应无音频数据")
            return bytes.fromhex(audio_hex), r.get("extra_info") or {}
        except TtsError as e:
            last = e
            if e.pool_exhausted or attempt >= retries:
                raise
            time.sleep(2**attempt)
    raise last  # pragma: no cover


def main() -> int:
    ap = argparse.ArgumentParser(description="bb-audio TTS 批产")
    ap.add_argument("--input", required=True, help="拆书 JSON")
    ap.add_argument("--out", required=True, help="输出目录（如 ~/Movies/bbaudio）")
    ap.add_argument("--model", default="speech-2.8-hd")
    ap.add_argument("--retries", type=int, default=2)
    ap.add_argument("--timeout", type=int, default=120)
    ap.add_argument("--dry-run", action="store_true", help="只统计字符数与预估成本，不调用 TTS")
    args = ap.parse_args()

    api_key = os.environ.get("MINIMAX_API_KEY", "").strip()
    if not args.dry_run and not api_key:
        print("缺环境变量 MINIMAX_API_KEY", file=sys.stderr)
        return 2

    spec = json.loads(Path(args.input).expanduser().read_text())
    voices: dict = spec.get("voices") or {}
    book_dir = Path(args.out).expanduser() / spec["book"] / f"EP{spec.get('episode', 1)}"
    if not args.dry_run:
        book_dir.mkdir(parents=True, exist_ok=True)

    total_chars = 0
    total_billable = 0
    total_ms = 0
    files: list[dict] = []
    for ci, chapter in enumerate(spec.get("chapters", []), 1):
        parts: list[bytes] = []
        seg_chars = 0
        seg_billable = 0
        seg_ms = 0
        for seg in chapter.get("segments", []):
            text = (seg.get("text") or "").strip()
            if not text:
                continue
            voice_id = voices.get(seg.get("speaker", ""))
            seg_chars += len(text)
            if args.dry_run:
                continue
            try:
                audio, info = synthesize(api_key, text, voice_id, model=args.model, retries=args.retries, timeout=args.timeout)
            except TtsError as e:
                print(f"中止于 第{ci}章「{chapter.get('title')}」: {e}", file=sys.stderr)
                return 3 if e.pool_exhausted else 1
            parts.append(audio)
            billable = int(info.get("usage_characters", 0))
            seg_billable += billable
            seg_ms += int(info.get("audio_length", 0))
        total_chars += seg_chars
        total_billable += seg_billable
        total_ms += seg_ms
        safe = "".join(c for c in chapter.get("title", f"ch{ci}") if c.isalnum() or c in "_-")[:24] or f"ch{ci}"
        out = book_dir / f"{ci:02d}-{safe}.mp3"
        if parts and not args.dry_run:
            out.write_bytes(b"".join(parts))
        files.append({"chapter": ci, "title": chapter.get("title"), "file": str(out), "chars": seg_chars, "billable": seg_billable, "audio_ms": seg_ms, "segments": len(parts)})

    manifest = {
        "book": spec["book"],
        "episode": spec.get("episode", 1),
        "model": args.model,
        "dry_run": args.dry_run,
        "chars": total_chars,
        "billable_characters": total_billable,
        "audio_ms": total_ms,
        "estimated_cost_yuan": round(total_billable / 10000 * YUAN_PER_10K_HD, 4),
        "files": files,
    }
    if args.dry_run:
        # 未真实合成时按实测比例 1.88 估
        manifest["estimated_billable_characters"] = int(total_chars * 1.88)
        manifest["estimated_cost_yuan"] = round(manifest["estimated_billable_characters"] / 10000 * YUAN_PER_10K_HD, 4)
    else:
        (book_dir / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2))
    print(json.dumps(manifest, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
