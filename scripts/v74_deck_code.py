#!/usr/bin/env python3
# KAMIDAI v7.4-D · 炉石标准卡组代码（deckstring）编解码（离线 CLI，JSON 输入输出）
# ---------------------------------------------------------------------------
# 标准 Hearthstone deckstring 格式：
#   base64( varint reserved=0, varint version, varint format,
#           varint heroCount, heroDbfIds...,
#           varint singleCount, dbfId... ,
#           varint doubleCount, dbfId... ,
#           [可选 sideboard: varint 0, varint hostCount, varint n,
#            (cardDbfId, hostDbfId) × n] )
# format: 1=wild 2=standard 3=classic 4=twist
#
# 本模块与 JS 端 src/v5/deck-code.js 保持同一算法与字段口径，可离线/助手调用：
#   · 从 stdin 读取 JSON：{"op":"decode","code":"..."} 或
#     {"op":"encode","heroId":"druid","cards":["hs_...", ...],
#      "sideboard":["hs_..."], "format":"standard"}
#   · 或命令行参数：decode --code "AAE..." / encode --hero-id druid --cards '[...]'
#   · 可选 --mapping 传入 dbfId↔卡 ID 与英雄映射 JSON（结构见下）；缺省时编解码
#     直接以 dbfId 为单位，保证离线可用。
#
# 映射 JSON 结构：
# {
#   "dbfToId": {"8": "hs_cs1_113", ...},
#   "idToDbf": {"hs_cs1_113": 8, ...},
#   "heroDbfToClass": {"7": "warrior", ...},
#   "heroClassDefault": {"warrior": 7, ...}
# }

import base64
import json
import os
import re
import sys
import argparse

FORMAT_IDENT = {1: "wild", 2: "standard", 3: "classic", 4: "twist"}


# ---------------------------------------------------------------------------
# varint / base64 编解码
# ---------------------------------------------------------------------------
def _clean_text(text):
    if text is None:
        return ""
    s = str(text)
    s = re.sub(r"```[A-Za-z0-9]*\n?", "", s)
    s = re.sub(r"```", "", s)
    lines = [ln for ln in s.splitlines() if not re.match(r"^\s*(//|#|--)", ln)]
    s = "\n".join(lines)
    m = re.search(r"(?:AAE)[A-Za-z0-9+/=_-]{6,}", s)
    return m.group(0) if m else s.strip()


def _b64decode(code):
    s = code.strip().replace("-", "+").replace("_", "/")
    s = re.sub(r"\s+", "", s)
    s += "=" * ((-len(s)) % 4)
    return base64.b64decode(s)


def _b64encode(data):
    return base64.b64encode(bytes(data)).decode("ascii")


def _write_varint(out, n):
    n = int(n) & 0xFFFFFFFF
    while n >= 0x80:
        out.append((n & 0x7F) | 0x80)
        n >>= 7
    out.append(n & 0x7F)


def _read_varint(data, pos):
    n = 0
    shift = 0
    while pos[0] < len(data):
        b = data[pos[0]]
        pos[0] += 1
        n |= (b & 0x7F) << shift
        if not (b & 0x80):
            return n & 0xFFFFFFFF
        shift += 7
        if shift > 35:
            raise ValueError("varint 长度越界")
    return None


# ---------------------------------------------------------------------------
# 核心编解码
# ---------------------------------------------------------------------------
def decode_deckstring(code):
    data = _b64decode(code)
    pos = [0]
    reserved = _read_varint(data, pos)
    version = _read_varint(data, pos)
    fmt = _read_varint(data, pos)
    if reserved is None or version is None or fmt is None:
        raise ValueError("不是有效的炉石卡组代码")
    if version > 5 or fmt > 12:
        raise ValueError("版本/格式字段越界")

    hero_n = _read_varint(data, pos) or 0
    heroes = []
    for _ in range(hero_n):
        h = _read_varint(data, pos)
        if h is not None:
            heroes.append(h)

    cards = []
    for pass_idx in range(2):
        n = _read_varint(data, pos) or 0
        for _ in range(n):
            dbf = _read_varint(data, pos)
            if dbf is None:
                raise ValueError("卡组代码数据不完整")
            cards.append({"dbfId": dbf, "count": 1 if pass_idx == 0 else 2})

    sideboards = []
    if pos[0] < len(data):
        mark = [pos[0]]
        a = _read_varint(data, mark)
        b = _read_varint(data, mark)
        n = _read_varint(data, mark)
        if a == 0 and 1 <= b <= 8 and 0 < n <= 12 and (len(data) - mark[0]) >= n * 2:
            for _ in range(n):
                cd = _read_varint(data, mark)
                hd = _read_varint(data, mark)
                if cd is None or hd is None:
                    sideboards = []
                    break
                sideboards.append({"dbfId": cd, "hostDbfId": hd})

    return {"version": version, "format": fmt, "heroes": heroes,
            "cards": cards, "sideboards": sideboards}


def encode_deckstring(heroes, cards, sideboards, fmt=2, version=1):
    out = []
    _write_varint(out, 0)
    _write_varint(out, version)
    _write_varint(out, fmt)
    _write_varint(out, len(heroes))
    for h in heroes:
        _write_varint(out, h)

    singles = [c for c in cards if c.get("count", 1) <= 1]
    doubles = [c for c in cards if c.get("count", 1) > 1]
    _write_varint(out, len(singles))
    for c in singles:
        _write_varint(out, c["dbfId"])
    _write_varint(out, len(doubles))
    for c in doubles:
        _write_varint(out, c["dbfId"])

    if sideboards:
        _write_varint(out, 0)
        _write_varint(out, 1)
        _write_varint(out, len(sideboards))
        for sb in sideboards:
            _write_varint(out, sb["dbfId"])
            _write_varint(out, sb.get("hostDbfId", 0))

    return _b64encode(out)


# ---------------------------------------------------------------------------
# 映射层（可选）
# ---------------------------------------------------------------------------
def _load_mapping(path):
    if not path:
        return {}
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def _map_decode(raw, mapping):
    dbf_to_id = mapping.get("dbfToId", {})
    hero_dbf_to_class = mapping.get("heroDbfToClass", {})
    cards, unknown = [], []
    for c in raw["cards"]:
        cid = dbf_to_id.get(str(c["dbfId"]))
        if not cid:
            unknown.append(c["dbfId"])
            continue
        cards.append({"dbfId": c["dbfId"], "cardId": cid, "count": c["count"]})
    sideboard, side_unknown = [], []
    for sb in raw["sideboards"]:
        cid = dbf_to_id.get(str(sb["dbfId"]))
        if not cid:
            side_unknown.append(sb["dbfId"])
            continue
        sideboard.append({"dbfId": sb["dbfId"], "cardId": cid, "hostDbfId": sb["hostDbfId"]})
    hero_dbf = raw["heroes"][0] if raw["heroes"] else None
    hero_id = hero_dbf_to_class.get(str(hero_dbf)) if hero_dbf is not None else None
    return {
        "code": None,
        "version": raw["version"],
        "format": FORMAT_IDENT.get(raw["format"], "standard"),
        "heroId": hero_id,
        "heroDbf": hero_dbf,
        "cards": cards,
        "sideboard": sideboard,
        "unknown": unknown,
        "sideboardUnknown": side_unknown,
    }


def _map_encode(hero_id, cards, sideboard, fmt, mapping):
    id_to_dbf = mapping.get("idToDbf", {})
    hero_class_default = mapping.get("heroClassDefault", {})
    heroes = []
    if hero_id and hero_id in hero_class_default:
        heroes.append(hero_class_default[hero_id])

    counts, unknown = {}, []
    for raw in cards:
        if isinstance(raw, str):
            cid, cnt = raw, 1
        else:
            cid = raw.get("cardId") or raw.get("id") or ""
            cnt = max(1, int(raw.get("count", 1)))
        dbf = id_to_dbf.get(cid)
        if not dbf:
            unknown.append(cid)
            continue
        counts[dbf] = counts.get(dbf, 0) + cnt
    list_cards = [{"dbfId": dbf, "count": min(2, cnt)} for dbf, cnt in counts.items()]

    sb_list, sb_unknown = [], []
    for sid in sideboard or []:
        dbf = id_to_dbf.get(sid)
        if not dbf:
            sb_unknown.append(sid)
            continue
        sb_list.append({"dbfId": dbf, "hostDbfId": 0})

    fmt_code = 1 if fmt == "wild" else 2
    code = encode_deckstring(heroes, list_cards, sb_list, fmt=fmt_code)
    return {
        "code": code,
        "unknown": unknown,
        "exported": sum(c["count"] for c in list_cards),
        "cards": [{"cardId": id_to_dbf.get(str(c["dbfId"])), "count": c["count"]} for c in list_cards],
        "sideboard": [{"cardId": id_to_dbf.get(str(s["dbfId"]))} for s in sb_list],
        "sideboardUnknown": sb_unknown,
    }


# ---------------------------------------------------------------------------
# CLI 入口
# ---------------------------------------------------------------------------
def main(argv=None):
    parser = argparse.ArgumentParser(description="KAMIDAI v7.4 卡组代码编解码")
    parser.add_argument("op", nargs="?", choices=["decode", "encode"], help="操作（也可由 stdin JSON 的 op 字段指定）")
    parser.add_argument("--code", help="待解码的卡组代码")
    parser.add_argument("--hero-id", dest="hero_id", help="英雄职业 ID（encode）")
    parser.add_argument("--cards", help="卡牌列表 JSON（encode），元素为 id 字符串或 {cardId,count}")
    parser.add_argument("--sideboard", help="备牌 id 列表 JSON（encode）")
    parser.add_argument("--format", default="standard", choices=["standard", "wild"])
    parser.add_argument("--mapping", help="可选 dbfId↔卡 ID / 英雄映射 JSON")
    args = parser.parse_args(argv)

    payload = {}
    if not sys.stdin.isatty():
        raw = sys.stdin.read().strip()
        if raw:
            try:
                payload = json.loads(raw)
            except json.JSONDecodeError:
                payload = {}

    op = args.op or payload.get("op")
    mapping = _load_mapping(args.mapping or payload.get("mapping"))

    try:
        if op == "decode":
            code = args.code or payload.get("code") or ""
            code = _clean_text(code)
            if not code or len(code) < 8:
                raise ValueError("卡组代码为空或长度不足")
            raw = decode_deckstring(code)
            out = _map_decode(raw, mapping) if mapping else {
                "version": raw["version"], "format": raw["format"],
                "heroes": raw["heroes"], "cards": raw["cards"],
                "sideboards": raw["sideboards"],
            }
            out["code"] = code
            print(json.dumps(out, ensure_ascii=False, indent=2))
            return 0

        if op == "encode":
            cards = json.loads(args.cards) if args.cards else payload.get("cards", [])
            sideboard = json.loads(args.sideboard) if args.sideboard else payload.get("sideboard", [])
            hero_id = args.hero_id or payload.get("heroId")
            fmt = args.format or payload.get("format", "standard")
            if mapping:
                out = _map_encode(hero_id, cards, sideboard, fmt, mapping)
            else:
                heroes = payload.get("heroes", [])
                list_cards = [{"dbfId": c["dbfId"], "count": c.get("count", 1)} for c in cards]
                sb = [{"dbfId": s["dbfId"], "hostDbfId": s.get("hostDbfId", 0)} for s in sideboard]
                out = {"code": encode_deckstring(heroes, list_cards, sb, fmt=1 if fmt == "wild" else 2)}
            print(json.dumps(out, ensure_ascii=False, indent=2))
            return 0

        parser.error("需要 decode 或 encode 操作（命令行参数或 stdin JSON 的 op 字段）")
        return 2
    except Exception as e:  # noqa: BLE001
        print(json.dumps({"ok": False, "error": str(e)}, ensure_ascii=False), file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
