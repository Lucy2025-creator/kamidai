"""v7.7 原生引擎对照评测：14M 权重经 HsSim oracle 桥接 vs 本地复刻贪心基线。

目的：区分「模型泛化/价值判断问题」与「JS 引擎 ↔ SabberStone 原生引擎桥接口径差」。
同一份 weights-14m-full-best.pt 在原生 HsSim(SabberStoneCore) 内隐藏信息、双向换边对局。

协议：
  · 拉起 HsSim.exe serve，policy=oracle（引擎强制 workers=1，串行逐决策桥接）；
  · 每局按序号换边：偶数局模型走 player，奇数局模型走 opponent；另一侧由本地贪心决策；
  · 本地贪心评分逐字复刻 third_party/SoloStone/sim/HsSim/GreedyPolicy.cs（仅用公开观测）；
  · 逐局胜负从 gamesOut JSONL 聚合，配对 bootstrap B=2000。

用法:
  python native_eval.py [--games 1000] [--control-games 200]
                        [--device auto|cuda|cpu] [--vram-frac 0.22]
                        [--seed-base 761101] [--weights <pt>] [--out <json>]

只读评测：不写权重、不训练、不改 C# 源码与既有训练链路。
"""
from __future__ import annotations

import argparse
import json
import os
import re
import statistics
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Dict, List, Optional, Tuple

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))

from training.v77.l1_sidecar import Sidecar  # noqa: E402

EXE = ROOT / ".tmp" / "hssim-v74" / "HsSim.exe"
TMP = ROOT / ".tmp"
OUT_DIR = ROOT / "training" / "v77" / "l1-root"

# HsSim PlayerTaskType → 模型词表 ACTION_TYPES（与 training/v75/net/vocab.py 对齐）
TYPE_MAP: Dict[str, str] = {
    "CHOOSE": "CHOOSE",
    "END_TURN": "END_TURN",
    "HERO_ATTACK": "HERO_ATTACK",
    "HERO_POWER": "HERO_POWER",
    "MINION_ATTACK": "MINION_ATTACK",
    "PLAY_CARD": "PLAY_CARD",
    "TRADE_CARD": "TRADE_CARD",
    "PREPARE_CARD": "OTHER",
    "ACTIVATE_LOCATION": "CHOOSE",
    "ACTIVATE_OLD_GOD": "ACTIVATE_OLD_GOD",
    "CONCEDE": "OTHER",
}

GAME_ID_RE = re.compile(r"^(?P<suite>[^-]+)-(?P<player>.+)-vs-(?P<opponent>.+)-s(?P<seed>\d+)-")


def parse_game_id(game_id: str) -> Dict[str, object]:
    m = GAME_ID_RE.match(game_id)
    if not m:
        return {"player": "?", "opponent": "?", "seed": -1}
    return {"player": m.group("player"), "opponent": m.group("opponent"),
            "seed": int(m.group("seed"))}


# --------------------------------------------------------------------------- #
# 本地贪心基线（复刻 GreedyPolicy.Choose / AttackScore / PlayScore）
# --------------------------------------------------------------------------- #
def _score_action(a: dict, me: dict, foe: dict) -> float:
    hand_by = {h["id"]: h for h in me.get("hand", [])}
    board_by = {b["id"]: b for b in me.get("board", [])}
    foe_by = {b["id"]: b for b in foe.get("board", [])}

    def attacker_atk(source_id: Optional[str]) -> int:
        src = board_by.get(source_id)
        if src:
            return int(src.get("atk", 0) or 0)
        w = me.get("weapon") or {}
        return int(w.get("atk", 0) or 0)

    # 致命斩杀：场面 + 武器攻击力之和 ≥ 敌方血量（与 GreedyPolicy.lethal 同口径）
    reach = sum(int(x.get("atk", 0) or 0) for x in me.get("board", []))
    if a["type"] == "HERO_ATTACK":
        reach += int((me.get("weapon") or {}).get("atk", 0) or 0)
    lethal = reach >= int(foe.get("hp", 30) or 0)

    t = a["type"]
    if t == "END_TURN":
        return -100.0
    if t == "CHOOSE":
        return 50.0
    if t in ("HERO_ATTACK", "MINION_ATTACK"):
        src = board_by.get(a.get("sourceId"))
        tgt = foe_by.get(a.get("targetId"))
        if tgt is None:
            atk = attacker_atk(a.get("sourceId"))
            return atk * 3 + (1000.0 if lethal else 0.0)
        enemy_atk = int(tgt.get("atk", 0) or 0)
        enemy_hp = int(tgt.get("hp", 0) or 0)
        score = enemy_hp + enemy_atk * 0.5
        a_hp = int(src.get("hp", 0) or 0) if src else 0
        if a_hp > enemy_atk:
            score += 2.0
        if tgt.get("taunt"):
            score += 1.0
        return score
    if t == "PLAY_CARD":
        c = hand_by.get(a.get("sourceId")) or {}
        ct = c.get("type", "OTHER")
        cost = int(c.get("cost", 0) or 0)
        if ct == "MINION":
            return cost * 2 + int(c.get("atk", 0) or 0) + int(c.get("health", 0) or 0)
        if ct == "WEAPON":
            return cost * 2 + int(c.get("atk", 0) or 0) * 2
        if ct == "SPELL":
            return cost * 2 + 2.0
        if ct == "LOCATION":
            return cost * 2 + 3.0
        if ct == "HERO":
            return cost * 2 + 4.0
        return cost * 2
    if t == "HERO_POWER":
        return 4.0
    if t == "TRADE_CARD":
        return 1.0
    if t == "ACTIVATE_OLD_GOD":
        return 3.0
    return 0.0


def greedy_pick(decision: dict) -> Tuple[int, str]:
    obs = decision["obs"]
    me, foe = obs["self"], obs["opponent"]
    legal = decision["legal"]
    best_i, best_s = 0, float("-inf")
    best_type = "OTHER"
    for i, a in enumerate(legal):
        s = _score_action(a, me, foe)
        if s > best_s:
            best_s, best_i, best_type = s, i, a["type"]
    return best_i, best_type


# --------------------------------------------------------------------------- #
# 观测 → 侧车请求（与 net_sidecar.py 输入口径对齐）
# --------------------------------------------------------------------------- #
def build_req(decision: dict) -> dict:
    obs = decision["obs"]
    me, foe = obs["self"], obs["opponent"]

    def side(x: dict, include_hand: bool) -> dict:
        return {
            "hp": float(x.get("hp", 30) or 0),
            "armor": float(x.get("armor", 0) or 0),
            "mana": float(x.get("mana", 0) or 0),
            "baseMana": float(x.get("baseMana", 0) or 0),
            "fatigue": float(x.get("fatigue", 0) or 0),
            "handCount": float(x.get("handCount", 0) or 0),
            "deckCount": float(x.get("deckCount", 0) or 0),
            "secretCount": float(x.get("secretCount", 0) or 0),
            "weapon": x.get("weapon"),
            "board": x.get("board", []) or [],
            "hand": x.get("hand", []) if include_hand else [],
            "played": x.get("played", []) or [],
        }

    return {
        "id": decision["gameId"],
        "turn": int(decision.get("turn", 0)),
        "side": decision["side"],
        "ourClass": me.get("heroClass") or "",
        "oppClass": foe.get("heroClass") or "",
        "self": side(me, True),
        "foe": side(foe, False),
        "actions": [
            {
                "type": TYPE_MAP.get(a["type"], "OTHER"),
                "sourceId": a.get("sourceId"),
                "targetId": a.get("targetId"),
            }
            for a in decision["legal"]
        ],
    }


# --------------------------------------------------------------------------- #
# 统计口径
# --------------------------------------------------------------------------- #
def wilson(wins: int, n: int, z: float = 1.96) -> Dict[str, float]:
    if n == 0:
        return {"winrate": 0.0, "lower": 0.0, "upper": 0.0, "n": 0, "wins": 0}
    p = wins / n
    denom = 1 + z * z / n
    center = (p + z * z / (2 * n)) / denom
    half = z * ((p * (1 - p) / n + z * z / (4 * n * n)) ** 0.5) / denom
    return {"winrate": round(p, 4), "lower": round(max(0.0, center - half), 4),
            "upper": round(min(1.0, center + half), 4), "n": n, "wins": wins}


def bootstrap_ci(scores: List[float], b: int = 2000, seed: int = 761101) -> Dict[str, object]:
    n = len(scores)
    if n == 0:
        return {"mean": 0.0, "ci95": [0.0, 0.0], "n": 0, "B": b}
    rng = __import__("random").Random(seed)
    means = []
    for _ in range(b):
        means.append(sum(scores[rng.randrange(n)] for _ in range(n)) / n)
    means.sort()
    lo = means[int(0.025 * b)]
    hi = means[int(0.975 * b)]
    return {"mean": round(sum(scores) / n, 4), "ci95": [round(lo, 4), round(hi, 4)],
            "n": n, "B": b}


def hero_key(raw: str) -> str:
    s = (raw or "").lower()
    for k in ("demonhunter", "deathknight", "paladin", "priest", "warrior", "druid",
              "hunter", "shaman", "warlock", "rogue", "mage"):
        if k in s:
            return k
    return s or "other"


def aggregate(games: List[dict], seed_base: int, diags: List[dict],
              side_model: bool) -> Dict[str, object]:
    by_game: Dict[int, dict] = {}
    for g in games:
        parsed = parse_game_id(g["gameId"])
        idx = int(parsed["seed"]) - seed_base
        by_game[idx] = g

    diag_by_game: Dict[int, List[dict]] = {}
    for d in diags:
        diag_by_game.setdefault(d["idx"], []).append(d)

    scores: List[float] = []
    side_split = {"player": {"n": 0, "score": 0}, "opponent": {"n": 0, "score": 0}}
    by_hero: Dict[str, Dict[str, int]] = {}
    by_deck: Dict[str, Dict[str, object]] = {}
    failures = 0
    game_records: List[dict] = []

    for idx, g in sorted(by_game.items()):
        model_side = "player" if idx % 2 == 0 else "opponent"
        winner = int(g.get("winner", 0))
        if g.get("failure"):
            failures += 1
        if winner == 1:
            win = 1.0 if model_side == "player" else 0.0
        elif winner == 2:
            win = 1.0 if model_side == "opponent" else 0.0
        else:
            win = 0.5
        scores.append(win)
        side_split[model_side]["n"] += 1
        side_split[model_side]["score"] += int(round(win))

        diag = diag_by_game.get(idx, [])
        hero = hero_key(diag[0]["modelHero"]) if diag else hero_key(
            g.get("ourClass") if model_side == "player" else g.get("oppClass"))
        deck = g.get("ourDeckId") if model_side == "player" else g.get("oppClass")
        h = by_hero.setdefault(hero, {"n": 0, "score": 0})
        h["n"] += 1; h["score"] += int(round(win))
        d = by_deck.setdefault(str(deck), {"heroId": hero, "n": 0, "score": 0})
        d["n"] += 1; d["score"] += int(round(win))
        game_records.append({
            "idx": idx, "modelSide": model_side, "winner": winner,
            "modelWin": win, "hero": hero, "deck": deck,
            "turns": g.get("turns"), "actions": g.get("actions"),
        })

    n = len(scores)
    wins = sum(1 for s in scores if s == 1.0)
    losses = sum(1 for s in scores if s == 0.0)
    draws = sum(1 for s in scores if s == 0.5)

    def wr(x: Dict[str, int]) -> float:
        return round(x["score"] / x["n"], 4) if x["n"] else 0.0

    hero_out = {k: {"n": v["n"], "score": v["score"], "winrate": wr(v)} for k, v in by_hero.items()}
    deck_out = [
        {"id": k, "heroId": v["heroId"], "n": v["n"], "score": v["score"],
         "winrate": wr(v)}
        for k, v in sorted(by_deck.items(), key=lambda kv: kv[1]["score"] / max(1, kv[1]["n"]))
    ]

    model_diags = [d for d in diags if d.get("side") == d.get("modelSide")]
    type_dist: Dict[str, int] = {}
    agree = 0
    confusions: Dict[Tuple[str, str], int] = {}
    for d in model_diags:
        ct = d.get("chosenType") or "OTHER"
        type_dist[ct] = type_dist.get(ct, 0) + 1
        gt = d.get("greedyType")
        if gt is not None:
            if ct == gt:
                agree += 1
            else:
                confusions[(gt, ct)] = confusions.get((gt, ct), 0) + 1
    confusions_sorted = [
        {"greedyType": k[0], "modelType": k[1], "count": v}
        for k, v in sorted(confusions.items(), key=lambda kv: -kv[1])[:15]
    ]

    bands = {"early(1-4)": {"n": 0, "score": 0.0}, "mid(5-8)": {"n": 0, "score": 0.0},
             "late(9+)": {"n": 0, "score": 0.0}}
    outcome_by_idx = {r["idx"]: r["modelWin"] for r in game_records}
    for d in model_diags:
        turn = int(d.get("turn", 0))
        band = "early(1-4)" if turn <= 4 else ("mid(5-8)" if turn <= 8 else "late(9+)")
        bands[band]["n"] += 1
        bands[band]["score"] += outcome_by_idx.get(d["idx"], 0.5)
    for b in bands.values():
        b["winrate"] = round(b["score"] / b["n"], 4) if b["n"] else 0.0
        b.pop("score")

    bins = {"[0,.25)": {"n": 0, "score": 0.0}, "[.25,.5)": {"n": 0, "score": 0.0},
            "[.5,.75)": {"n": 0, "score": 0.0}, "[.75,1]": {"n": 0, "score": 0.0}}
    brier_sum = 0.0
    val_n = 0
    for d in model_diags:
        v = d.get("value")
        if v is None:
            continue
        y = outcome_by_idx.get(d["idx"], 0.5)
        brier_sum += (v - y) ** 2
        val_n += 1
        if v < 0.25:
            b = "[0,.25)"
        elif v < 0.5:
            b = "[.25,.5)"
        elif v < 0.75:
            b = "[.5,.75)"
        else:
            b = "[.75,1]"
        bins[b]["n"] += 1
        bins[b]["score"] += y
    for b in bins.values():
        b["empiricalWinrate"] = round(b["score"] / b["n"], 4) if b["n"] else 0.0
        b.pop("score")

    return {
        "games": {"valid": n, "wins": wins, "losses": losses, "draws": draws,
                  "failures": failures, "decisions": len(diags), "modelDecisions": len(model_diags)},
        "winrate": round(wins / (wins + losses), 4) if (wins + losses) else 0.0,
        "winrateOverAll": round(wins / n, 4) if n else 0.0,
        "wilson95": wilson(wins, n),
        "bootstrap95": bootstrap_ci(scores),
        "sideSplit": {k: {"n": v["n"], "score": v["score"], "winrate": wr(v)}
                      for k, v in side_split.items()},
        "byHero": hero_out,
        "byDeck": deck_out,
        "actionTypeDistribution": type_dist,
        "typeAgreement": {"agree": agree, "modelDecisions": len(model_diags),
                          "agreeRate": round(agree / len(model_diags), 4) if model_diags else 0.0},
        "topConfusions": confusions_sorted,
        "turnBands": bands,
        "calibration": {
            "bins": bins, "brier": round(brier_sum / val_n, 4) if val_n else None,
            "n": val_n,
        },
        "gameRecords": game_records,
    }


class NativeBridge:
    """常驻 serve 进程 + 单读线程；每批次一个收集器。"""

    def __init__(self, sc: Optional[Sidecar]):
        self.sc = sc
        env = {
            **os.environ,
            "DOTNET_ROOT": str(TMP / "dotnet-sdk"),
            "PATH": str(TMP / "dotnet-sdk") + ";" + os.environ.get("PATH", ""),
            "DOTNET_CLI_TELEMETRY_OPTOUT": "1",
            "DOTNET_NOLOGO": "1",
            "TEMP": str(TMP / "t"), "TMP": str(TMP / "t"),
        }
        self.proc = subprocess.Popen(
            [str(EXE), "serve"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.PIPE, text=True, cwd=str(ROOT), env=env, bufsize=1,
            encoding="utf-8",
        )
        self.current: Optional[Dict[str, object]] = None
        self.lock = threading.Lock()
        self.stderr: List[str] = []
        t1 = threading.Thread(target=self._read_stdout, daemon=True)
        t2 = threading.Thread(target=self._read_stderr, daemon=True)
        t1.start(); t2.start()

    def _read_stdout(self):
        for line in self.proc.stdout:
            line = line.strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
            except Exception:
                continue
            with self.lock:
                coll = self.current
            if coll is None:
                continue
            if msg.get("phase") == "decision":
                self._handle_decision(msg, coll)
            else:
                coll["final"].update(msg)
                coll["done"].set()

    def _read_stderr(self):
        for line in self.proc.stderr:
            self.stderr.append(line.strip())

    def _handle_decision(self, msg: dict, coll: dict):
        parsed = parse_game_id(msg["gameId"])
        idx = int(parsed["seed"]) - coll["globalBase"]
        model_side = "player" if idx % 2 == 0 else "opponent"
        acting_side = msg["side"]
        side_model = coll["sideModel"]
        use_model = side_model and acting_side == model_side

        if use_model:
            t0 = time.time()
            try:
                res = self.sc.decide(build_req(msg))
                ai = res["actionIndex"]
                value = res.get("value")
                top = res.get("top") or []
                top_prob = top[0]["prob"] if top else None
                chosen = msg["legal"][ai] if ai < len(msg["legal"]) else {}
                _, greedy_type = greedy_pick(msg)
                diag = {
                    "gameId": msg["gameId"], "idx": idx, "turn": msg["turn"],
                    "side": acting_side, "modelSide": model_side,
                    "modelHero": msg["obs"]["self"].get("heroClass") or "",
                    "nActs": len(msg["legal"]),
                    "chosenType": chosen.get("type"),
                    "chosenSourceId": chosen.get("sourceId"),
                    "chosenTargetId": chosen.get("targetId"),
                    "value": value, "topProb": top_prob,
                    "greedyType": greedy_type,
                    "disagree": chosen.get("type") != greedy_type,
                }
                with self.lock:
                    coll["modelMs"].append((time.time() - t0) * 1000.0)
                    coll["diags"].append(diag)
                    self._flush_diag(coll, diag)
                ans = {"index": ai, "decision": {"value": value, "top": top}}
            except Exception as e:
                diag = {
                    "gameId": msg["gameId"], "idx": idx, "turn": msg["turn"],
                    "side": acting_side, "modelSide": model_side,
                    "modelHero": msg["obs"]["self"].get("heroClass") or "",
                    "nActs": len(msg["legal"]), "error": f"{type(e).__name__}: {e}",
                }
                with self.lock:
                    coll["diags"].append(diag)
                    self._flush_diag(coll, diag)
                gi, _ = greedy_pick(msg)
                ans = {"index": gi, "decision": {"fallback": "greedy"}}
        else:
            gi, greedy_type = greedy_pick(msg)
            if side_model:
                diag = {
                    "gameId": msg["gameId"], "idx": idx, "turn": msg["turn"],
                    "side": acting_side, "modelSide": model_side,
                    "modelHero": msg["obs"]["opponent"].get("heroClass") or "",
                    "nActs": len(msg["legal"]), "baseline": "greedy",
                    "greedyType": greedy_type,
                }
                with self.lock:
                    coll["diags"].append(diag)
                    self._flush_diag(coll, diag)
            ans = {"index": gi, "decision": {"baseline": "greedy"}}

        self.proc.stdin.write(json.dumps(ans) + "\n")
        self.proc.stdin.flush()

    @staticmethod
    def _flush_diag(coll: Dict[str, object], diag: dict) -> None:
        fh = coll.get("diagFile")
        if fh is not None:
            fh.write(json.dumps(diag, ensure_ascii=False) + "\n")
            fh.flush()

    def run_batch(self, games: int, seed_base: int, global_base: int, side_model: bool,
                  games_out: Path, diag_path: Path, timeout: int) -> Dict[str, object]:
        diag_path.parent.mkdir(parents=True, exist_ok=True)
        diag_fh = diag_path.open("w", encoding="utf-8")
        coll: Dict[str, object] = {
            "seedBase": seed_base, "globalBase": global_base, "sideModel": side_model,
            "final": {}, "diags": [], "modelMs": [], "diagFile": diag_fh,
            "done": threading.Event(),
        }
        with self.lock:
            self.current = coll
        req = {"cmd": "batch", "policy": "oracle", "games": games, "workers": 1,
               "startSeed": seed_base, "gamesOut": str(games_out)}
        self.proc.stdin.write(json.dumps(req) + "\n")
        self.proc.stdin.flush()

        t0 = time.time()
        while time.time() - t0 < timeout:
            if coll["done"].is_set() or self.proc.poll() is not None:
                break
            time.sleep(0.2)

        with self.lock:
            diags = list(coll["diags"])
            model_ms = list(coll["modelMs"])
            final = dict(coll["final"])
            self.current = None
        diag_fh.close()
        return {"final": final, "diags": diags, "modelMs": model_ms,
                "stderrTail": self.stderr[-15:]}

    def close(self):
        try:
            self.proc.stdin.write(json.dumps({"cmd": "quit"}) + "\n")
            self.proc.stdin.flush()
        except Exception:
            pass


def load_games(games_out: Path) -> List[dict]:
    if not games_out.exists():
        return []
    out = []
    for line in games_out.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line:
            out.append(json.loads(line))
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--weights", default=str(ROOT / "training" / "v77" /
                                             "weights-v77-full-best.pt"))
    ap.add_argument("--device", default="auto", choices=["auto", "cuda", "cpu"])
    ap.add_argument("--vram-frac", type=float, default=0.22)
    ap.add_argument("--games", type=int, default=1000)
    ap.add_argument("--chunk", type=int, default=200, help="模型对局分批落盘大小")
    ap.add_argument("--control-games", type=int, default=200)
    ap.add_argument("--seed-base", type=int, default=761101)
    ap.add_argument("--out", default=str(OUT_DIR / "result-native-v77-full-best.json"))
    args = ap.parse_args()

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    import torch
    device = ("cuda" if (args.device == "auto" and torch.cuda.is_available())
              else "cpu" if args.device == "auto" else args.device)
    sc: Optional[Sidecar] = None
    if args.games > 0:
        if device == "cuda" and args.vram_frac > 0:
            torch.cuda.set_per_process_memory_fraction(args.vram_frac)
        sc = Sidecar(Path(args.weights), device)

    bridge = NativeBridge(sc)
    summary: Dict[str, object] = {
        "schema": "v77-native-eval/1",
        "weights": {"file": args.weights, "device": device},
        "protocol": {
            "engine": "HsSim / SabberStoneCore native (third_party/SoloStone/sim/HsSim)",
            "hiddenInfo": True,
            "sideSwap": "偶数局模型 player / 奇数局模型 opponent",
            "seedBase": args.seed_base,
            "baseline": "本地复刻 GreedyPolicy（公开观测启发式）",
            "bridge": "oracle stdio 逐决策，引擎 workers=1",
        },
    }

    try:
        all_games: List[dict] = []
        all_diags: List[dict] = []
        all_ms: List[float] = []
        chunk_log: List[dict] = []
        if args.games > 0:
            t0 = time.time()
            remaining = args.games
            chunk_k = 0
            while remaining > 0:
                n = min(args.chunk, remaining)
                seed_k = args.seed_base + chunk_k * args.chunk
                games_out = OUT_DIR / f"v77-native-games-out-c{chunk_k}.jsonl"
                diag_path = OUT_DIR / f"v77-native-diag-model-c{chunk_k}.jsonl"
                res = bridge.run_batch(n, seed_k, args.seed_base, True, games_out,
                                       diag_path, timeout=3600)
                games = load_games(games_out)
                if not games:
                    time.sleep(1.0)
                    games = load_games(games_out)
                all_games.extend(games)
                all_diags.extend(res["diags"])
                all_ms.extend(res["modelMs"])
                chunk_log.append({"chunk": chunk_k, "requested": n, "completed": len(games),
                                  "final": res["final"]})
                remaining -= n
                chunk_k += 1
            wall = time.time() - t0
            agg = aggregate(all_games, args.seed_base, all_diags, True)
            summary["modelVsGreedy"] = agg
            summary["timing"] = {
                "wallSec": round(wall, 3),
                "modelDecisions": len(all_ms),
                "avgModelMs": round(statistics.mean(all_ms), 3) if all_ms else 0.0,
                "maxModelMs": round(max(all_ms), 3) if all_ms else 0.0,
                "chunks": chunk_log,
                "stderrTail": res["stderrTail"],
            }

        if args.control_games > 0:
            ctrl_out = OUT_DIR / "v77-native-games-control.jsonl"
            ctrl_diag = OUT_DIR / "v77-native-diag-control.jsonl"
            seed_ctrl = args.seed_base + args.games
            res_ctrl = bridge.run_batch(args.control_games, seed_ctrl, args.seed_base,
                                        False, ctrl_out, ctrl_diag, timeout=600)
            games_ctrl = load_games(ctrl_out)
            if not games_ctrl:
                time.sleep(1.0)
                games_ctrl = load_games(ctrl_out)
            summary["controlGreedyVsGreedy"] = aggregate(games_ctrl, seed_ctrl,
                                                         res_ctrl["diags"], False)
            summary["controlFinal"] = res_ctrl["final"]
    finally:
        bridge.close()

    out_path = Path(args.out)
    out_path.write_text(json.dumps(summary, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps({"out": str(out_path),
                      "model": summary.get("modelVsGreedy", {}).get("winrate"),
                      "control": summary.get("controlGreedyVsGreedy", {}).get("winrate")},
                     ensure_ascii=False))


if __name__ == "__main__":
    main()
