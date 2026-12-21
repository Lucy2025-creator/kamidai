"""KAMIDAI v7.8 · DAgger 专家标注（on-policy 状态上向 HP 教师取动作/价值软标签）。

流程：
  1. 读取我方策略在 HP 真对局落盘的 RL 轨迹（``*.rl.jsonl``，仅公开观测）；
  2. 长驻拉起 HP 桥接子进程（v73 bridge，CPU），对每个我方决策状态转发公开观测 +
     合法动作，取 HP 教师的最优下标、动作分数软分布、局面价值；
  3. 落 DAgger 数据集 JSONL（schema ``v77-dagger-1``），供训练器做 on-policy 蒸馏。

合规：输入仅公开 obs；对手手牌/牌库身份/奥秘 cardId 不进入编码；HP 第三方 AGPL
源码/权重隔离在 .tmp/third_party，不并入发布产物。本脚本只推理，不写模型权重。
"""
from __future__ import annotations

import argparse
import glob
import json
import os
import queue
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import (  # noqa: E402
    DATA_DIR, HP_BRIDGE_SCRIPT, HP_CHECKPOINT, PYTHON_BIN,
)


def _spawn_proc(device: str, threads: int) -> subprocess.Popen:
    env = {**os.environ, "HP_TORCH_THREADS": str(threads),
           "OMP_NUM_THREADS": str(threads), "MKL_NUM_THREADS": str(threads),
           "OPENBLAS_NUM_THREADS": "1"}
    return subprocess.Popen(
        [str(PYTHON_BIN), str(HP_BRIDGE_SCRIPT), "--device", device,
         "--checkpoint", str(HP_CHECKPOINT)],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        env=env, text=False, bufsize=0,
    )


class Bridge:
    """长驻桥接子进程；后台线程读 stdout 入队列，主线程带超时等待，避免挂起。"""

    def __init__(self, device: str, threads: int, reply_timeout: float = 30.0):
        self.device = device
        self.threads = threads
        self.reply_timeout = reply_timeout
        self.proc: Optional[subprocess.Popen] = None
        self._q: "queue.Queue[Optional[Dict[str, Any]]]" = queue.Queue()
        self._reader: Optional[threading.Thread] = None
        self._start()
        self._ping()

    def _start(self) -> None:
        self.proc = _spawn_proc(self.device, self.threads)
        self._q = queue.Queue()
        def _reader() -> None:
            assert self.proc is not None and self.proc.stdout is not None
            while True:
                line = self.proc.stdout.readline()
                if not line:
                    self._q.put(None)
                    return
                try:
                    self._q.put(json.loads(line.decode("utf-8").strip()))
                except json.JSONDecodeError:
                    self._q.put({"_raw": line.decode("utf-8", "replace")})
        self._reader = threading.Thread(target=_reader, daemon=True)
        self._reader.start()

    def _kill(self) -> None:
        if self.proc is not None:
            try:
                self.proc.kill()
            except Exception:
                pass
            try:
                self.proc.wait(timeout=5)
            except Exception:
                pass
            self.proc = None

    def restart(self) -> None:
        self._kill()
        self._start()
        self._ping()

    def _ping(self) -> None:
        assert self.proc is not None and self.proc.stdin is not None
        self.proc.stdin.write(json.dumps({"op": "ping"}).encode("utf-8") + b"\n")
        self.proc.stdin.flush()
        reply = self._recv(120.0)
        if reply is None or not reply.get("ok", False):
            err = ""
            assert self.proc.stderr is not None
            err = self.proc.stderr.read().decode("utf-8", "replace")
            raise RuntimeError(f"HP bridge 启动失败: {err[:500]}")

    def send(self, req: Dict[str, Any]) -> None:
        assert self.proc is not None and self.proc.stdin is not None
        self.proc.stdin.write(json.dumps(req, ensure_ascii=False).encode("utf-8") + b"\n")
        self.proc.stdin.flush()

    def _recv(self, timeout: float) -> Optional[Dict[str, Any]]:
        try:
            return self._q.get(timeout=timeout)
        except queue.Empty:
            return None

    def recv(self) -> Optional[Dict[str, Any]]:
        return self._recv(self.reply_timeout)

    def close(self) -> None:
        self._kill()


def label_record(bridge: Bridge, r: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    legal = r.get("actions") or r.get("legalActions") or []
    if not legal:
        return False  # 非我方决策记录（HP 侧）：跳过，不重启桥接
    obs = r.get("obs") or {}
    req = {
        "op": "decide", "slot": 0,
        "turn": int(r.get("turn", 0)), "playerId": int(r.get("playerId", 1)),
        "obs": obs, "legal": legal,
    }
    bridge.send(req)
    reply = bridge.recv()
    if reply is None or reply.get("ok") is False:
        return None
    scores = reply.get("scores") or []
    idx = int(reply.get("index", 0))
    if idx < 0 or idx >= len(legal):
        idx = 0
    return {
        "schema": "v77-dagger-1",
        "gameId": r.get("gameId", ""), "deckA": r.get("deckA", ""),
        "deckB": r.get("deckB", ""), "seed": r.get("seed"), "seat": r.get("seat"),
        "ourSide": r.get("ourSide"), "turn": r.get("turn"), "playerId": r.get("playerId"),
        "obs": obs, "legalActions": legal,
        "expertIndex": idx, "expertScores": scores,
        "expertValue": float(reply.get("value", 0.0)),
        "winner": r.get("winner"), "kamidaWon": r.get("kamidaWon"),
        "turns": r.get("turns"), "healthDiff": r.get("healthDiff"),
        "ourHp": r.get("ourHp"), "ourArmor": r.get("ourArmor"),
        "oppHp": r.get("oppHp"), "oppArmor": r.get("oppArmor"),
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--rl-files", nargs="+", required=True, help="RL 轨迹 JSONL / 通配")
    ap.add_argument("--out", default=str(DATA_DIR / "dagger.jsonl"))
    ap.add_argument("--decks", default="", help="逗号分隔牌组白名单；空=全部")
    ap.add_argument("--limit", type=int, default=0, help="每文件最多标注条数；0=不限")
    ap.add_argument("--device", default="cpu")
    ap.add_argument("--bridge-threads", type=int, default=2)
    ap.add_argument("--tag", default="dagger")
    a = ap.parse_args()

    os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
    decks = {d.strip() for d in a.decks.split(",") if d.strip()}

    files: List[str] = []
    for pat in a.rl_files:
        files += sorted(glob.glob(pat))
    if not files:
        raise SystemExit("[dagger] 无 RL 轨迹文件")

    bridge = Bridge(a.device, a.bridge_threads)
    out_path = Path(a.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    n_total = n_label = n_skip = n_timeout = n_restart = 0
    per_deck: Dict[str, int] = {}
    t0 = time.time()
    try:
        with out_path.open("w", encoding="utf-8") as fh:
            for fp in files:
                skipped_deck = 0
                with open(fp, encoding="utf-8") as fh_in:
                    for line in fh_in:
                        line = line.strip()
                        if not line:
                            continue
                        try:
                            r = json.loads(line)
                        except json.JSONDecodeError:
                            n_skip += 1
                            continue
                        if r.get("failure"):
                            n_skip += 1
                            continue
                        deck = r.get("deckA", "")
                        if decks and deck not in decks:
                            skipped_deck += 1
                            continue
                        if a.limit and n_label >= a.limit:
                            break
                        n_total += 1
                        rec = label_record(bridge, r)
                        if rec is False:
                            # 非我方决策记录：跳过，不触发桥接重启。
                            n_skip += 1
                            continue
                        if rec is None:
                            # 超时/挂起：重启桥接并重试一次，仍失败则跳过。
                            n_timeout += 1
                            try:
                                bridge.restart()
                                n_restart += 1
                                rec = label_record(bridge, r)
                            except Exception:
                                rec = None
                        if rec is None:
                            n_skip += 1
                            continue
                        fh.write(json.dumps(rec, ensure_ascii=False) + "\n")
                        n_label += 1
                        per_deck[deck] = per_deck.get(deck, 0) + 1
                if a.limit and n_label >= a.limit:
                    break
    finally:
        bridge.close()

    summary = {
        "tag": a.tag, "out": str(out_path), "files": files,
        "labeled": n_label, "scanned": n_total, "skipped": n_skip,
        "timeouts": n_timeout, "bridgeRestarts": n_restart,
        "perDeck": per_deck, "device": a.device,
        "wallSeconds": round(time.time() - t0, 1),
        "note": "DAgger on-policy 蒸馏标签；输入仅公开 obs，不含对手隐藏手牌/牌库/奥秘身份。",
    }
    meta_path = out_path.with_suffix(".json")
    meta_path.write_text(json.dumps(summary, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps(summary, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
