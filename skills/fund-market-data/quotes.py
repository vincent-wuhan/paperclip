#!/usr/bin/env python3
import json
import os
import sys
import urllib.parse
import urllib.request
import time


DEFAULT_CODES = ("588080", "512170", "513060")
QUOTE_FIELDS = "f2,f3,f4,f5,f6,f12,f13,f14,f15,f16,f17,f18"


def fail(message):
    print(json.dumps({"ok": False, "error": message}, ensure_ascii=False))
    raise SystemExit(2)


def get_json(urls):
    last_error = None
    for url in urls:
        for _ in range(2):
            request = urllib.request.Request(
                url,
                headers={
                    "User-Agent": "Mozilla/5.0",
                    "Accept": "application/json",
                    "Referer": "https://quote.eastmoney.com/",
                },
            )
            try:
                with urllib.request.urlopen(request, timeout=10) as response:
                    return json.loads(response.read().decode("utf-8"))
            except Exception as error:
                last_error = error
                time.sleep(0.35)
    fail(f"Eastmoney request failed: {last_error}")


def scaled(value, divisor):
    if value in (None, "", "-"):
        return None
    return round(value / divisor, 6)


def parse_codes():
    raw = os.environ.get("ETF_CODES", ",".join(DEFAULT_CODES))
    codes = [item.strip() for item in raw.split(",") if item.strip()]
    if not codes or any(not item.isdigit() or len(item) != 6 for item in codes):
        fail("ETF_CODES must contain one or more six-digit fund codes")
    return codes


def current_quotes(codes):
    secids = ",".join(f"1.{code}" for code in codes)
    query = urllib.parse.urlencode({"secids": secids, "fields": QUOTE_FIELDS})
    payload = get_json(
        f"https://{host}/api/qt/ulist.np/get?{query}"
        for host in (
            "push2.eastmoney.com",
            "push2delay.eastmoney.com",
            "92.push2.eastmoney.com",
            "33.push2.eastmoney.com",
        )
    )
    rows = ((payload.get("data") or {}).get("diff")) or []
    if len(rows) != len(codes):
        fail(f"Eastmoney returned {len(rows)} quotes for {len(codes)} funds")
    quotes = {}
    for row in rows:
        code = str(row.get("f12", ""))
        quotes[code] = {
            "code": code,
            "name": row.get("f14"),
            "close": scaled(row.get("f2"), 1000),
            "pct": scaled(row.get("f3"), 100),
            "change": scaled(row.get("f4"), 1000),
            "volume_hand": row.get("f5"),
            "amount_yuan": row.get("f6"),
            "open": scaled(row.get("f17"), 1000),
            "high": scaled(row.get("f15"), 1000),
            "low": scaled(row.get("f16"), 1000),
            "prev_close": scaled(row.get("f18"), 1000),
        }
    missing = [code for code in codes if not quotes.get(code, {}).get("close")]
    if missing:
        fail(f"Eastmoney returned incomplete quotes: {','.join(missing)}")
    return quotes


def kline_metrics(code, quote):
    query = urllib.parse.urlencode(
        {
            "symbol": f"sh{code}",
            "scale": "240",
            "ma": "no",
            "datalen": "30",
        }
    )
    payload = get_json(
        [
            "https://quotes.sina.cn/cn/api/json_v2.php/"
            f"CN_MarketDataService.getKLineData?{query}"
        ],
    )
    klines = payload if isinstance(payload, list) else []
    if not klines:
        fail(f"Sina returned no daily klines for {code}")
    rows = []
    for line in klines:
        rows.append(
            {
                "date": line["day"],
                "open": float(line["open"]),
                "close": float(line["close"]),
                "high": float(line["high"]),
                "low": float(line["low"]),
                "volume": int(line["volume"]),
            }
        )
    closes = [row["close"] for row in rows]
    high_30d = max(row["high"] for row in rows)
    low_30d = min(row["low"] for row in rows)
    five = rows[-5:]
    return {
        **quote,
        "last_trade_date": rows[-1]["date"],
        "high_30d": high_30d,
        "low_30d": low_30d,
        "high_5d": max(row["high"] for row in five),
        "low_5d": min(row["low"] for row in five),
        "recent_closes": [row["close"] for row in rows[-10:]],
        "distance_to_30d_high_pct": round((quote["close"] / high_30d - 1) * 100, 4),
    }


def main():
    codes = parse_codes()
    quotes = current_quotes(codes)
    result = {
        "ok": True,
        "source": "eastmoney_push2+sina_daily_kline",
        "latest_trade_date": None,
        "quotes": [kline_metrics(code, quotes[code]) for code in codes],
    }
    result["latest_trade_date"] = result["quotes"][0]["last_trade_date"]
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
