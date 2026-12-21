"""
v7.3 HearthPilot 跨引擎桥接：长驻 Python 推理服务（prototype）。

职责（离线研究，AGPL 隔离在 .tmp/ 与 third_party/）：
  * 按 slot 加载 HP V6 checkpoint（CPU torch，weights_only 官方路径）；
  * 接收 SoloStone 侧下发的「公开观测 + 合法动作」JSONL 请求；
  * 经 v73-hearthpilot-encoder 编码为 HP 模型行；
  * 前向一次，回传每个合法动作的策略分数与局面价值 logit、选中下标。

协议（stdin/stdout，每行一个 JSON，UTF-8 无 BOM）：
  请求:  {"op": "decide", "slot": 0, "turn": 1, "playerId": 1,
          "obs": <BenchObservation>, "legal": [<LegalTask>, ...]}
  响应:  {"index": int, "scores": [float...], "value": float, "numActions": int,
          "model": str, "errors": [str...], "maskedChannels": [str...]}
  控制:  {"op": "ping"} -> {"ok": true}
         {"op": "reload", "slot": 0, "path": "..."} -> {"ok": true}

注意：这是桥接 prototype。编码器只覆盖公开观测可得的 HP 通道，缺失通道置零；
回传分数只能作为工程连通性验证，不能作为 HP 真实对局的胜负判断（见 docs/v73-hearthpilot.md）。
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import os
import sys
import time
import traceback
from pathlib import Path
from typing import Any

import torch

# CPU 推理线程上限：与后台 SoloStone 训练及其他本机进程共享 24 核，避免 OMP 过度订阅。
torch.set_num_threads(int(os.environ.get("HP_TORCH_THREADS", "4")))

ROOT = Path(__file__).resolve().parents[1]
EXP = ROOT / "third_party" / "external-ai" / "amazingambundance-HearthPilot" / "exp"
CKPT_DIR = Path(os.environ.get("HP_CHECKPOINT_DIR", ROOT / ".tmp" / "hp-checkpoints"))

if str(EXP) not in sys.path:
    sys.path.insert(0, str(EXP))

import train_autostone as ta  # noqa: E402  (runtime reference to third_party, gitignored)

_enc_spec = importlib.util.spec_from_file_location(
    "v73_hearthpilot_encoder", ROOT / "scripts" / "v73-hearthpilot-encoder.py")
enc = importlib.util.module_from_spec(_enc_spec)
sys.modules["v73_hearthpilot_encoder"] = enc
_enc_spec.loader.exec_module(enc)


class BridgeService:
    def __init__(self, device: str = "cpu"):
        self.device = torch.device(device)
        self.slots: dict[int, tuple[Any, dict[str, int], Any, str]] = {}
        # t5–t8 快照按回合边界维护：prev = 上一己方回合结束快照；cur = 最新观测。
        self.prev_by_slot: dict[int, dict[str, float]] = {}
        self.cur_by_slot: dict[int, dict[str, float]] = {}
        self.last_turn_by_slot: dict[int, int] = {}

    @staticmethod
    def _snapshot(obs: dict[str, Any]) -> dict[str, float]:
        own = obs.get("Self", {}) or {}
        opp = obs.get("Opponent", {}) or {}

        def _atk(side: dict[str, Any]) -> float:
            return sum(float(m.get("Atk", m.get("atk")) or 0) for m in (side.get("Board") or []))

        return {
            "own_hp": float(own.get("Hp", 0) or 0) + float(own.get("Armor", 0) or 0),
            "opp_hp": float(opp.get("Hp", 0) or 0) + float(opp.get("Armor", 0) or 0),
            "own_atk": _atk(own),
            "opp_atk": _atk(opp),
        }

    def reload(self, slot: int, path: str) -> dict[str, Any]:
        model, vocab = ta.load_checkpoint(path, str(self.device))
        model.eval()
        cfg = model.config
        self.slots[slot] = (model, vocab, cfg, Path(path).name)
        return {"ok": True, "slot": slot, "model": Path(path).name, "vocabSize": len(vocab)}

    def decide(self, payload: dict[str, Any]) -> dict[str, Any]:
        slot = int(payload.get("slot", 0))
        if slot not in self.slots:
            raise KeyError(f"slot {slot} not loaded; send reload first")
        model, vocab, cfg, model_name = self.slots[slot]

        obs = payload.get("obs", {})
        legal = payload.get("legal", []) or []
        turn = int(payload.get("turn", 0))
        player_id = int(payload.get("playerId", 1))

        if turn > self.last_turn_by_slot.get(slot, 0):
            # 进入己方新回合：上一回合结束快照成为 prev。
            self.prev_by_slot[slot] = self.cur_by_slot.get(slot)
            self.last_turn_by_slot[slot] = turn
        prev_snap = self.prev_by_slot.get(slot)
        encoded = enc.encode_observation(obs, legal, vocab, turn=turn, player_id=player_id,
                                         prev_snapshot=prev_snap)
        row = encoded.row
        self.cur_by_slot[slot] = self._snapshot(obs)
        hist = enc.empty_history()

        # EOT / 全局死标签掩码（按 checkpoint config；与上游训练打包口径一致）。
        try:
            global_ids, eot_ids = ta.eot_mask_tag_ids(vocab, cfg)
            row = ta.strip_global_dead_tags_row(row, global_ids, version=cfg.eot_mask_version)
            if cfg.mask_eot_dead_features:
                row = ta.mask_eot_dead_features_row(
                    row, version=cfg.eot_mask_version, strip_ids=eot_ids,
                    global_strip_ids=global_ids)
        except AttributeError:
            pass

        batch = ta.pack_states([row], str(self.device), config=cfg)
        batch.update(ta.pack_history([hist], str(self.device)))

        with torch.no_grad():
            out = model(batch)

        value = float(out["value_logit"].reshape(-1)[0])
        logits = out["policy_logits"].reshape(-1, out["policy_logits"].shape[-1])[0]
        scores = logits[: len(legal)].cpu().numpy().tolist() if len(legal) else []
        index = int(max(range(len(scores)), key=lambda i: scores[i])) if scores else 0

        return {
            "index": index,
            "scores": [round(float(s), 6) for s in scores],
            "value": round(value, 6),
            "numActions": len(legal),
            "model": model_name,
            "errors": [],
            "maskedChannels": encoded.masked_channels,
        }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--device", default="cpu")
    parser.add_argument("--checkpoint", action="append", default=[],
                        help="checkpoint path; maps to slot 0,1,2 in order")
    args = parser.parse_args()

    service = BridgeService(device=args.device)
    for slot, path in enumerate(args.checkpoint):
        service.reload(slot, path)

    in_stream = sys.stdin
    out_stream = sys.stdout
    out_stream.reconfigure(encoding="utf-8", newline="\n")

    for line in in_stream:
        line = line.strip()
        if not line:
            continue
        try:
            payload = json.loads(line)
            op = payload.get("op", "decide")
            if op == "ping":
                reply: dict[str, Any] = {"ok": True}
            elif op == "reload":
                reply = service.reload(int(payload["slot"]), payload["path"])
            elif op == "decide":
                reply = service.decide(payload)
            else:
                reply = {"ok": False, "error": f"unknown op {op}"}
        except Exception as exc:  # noqa: BLE001 - bridge must not crash the loop
            reply = {
                "ok": False,
                "error": f"{type(exc).__name__}: {exc}",
                "traceback": traceback.format_exc(),
                "errors": [str(exc)],
            }
        out_stream.write(json.dumps(reply, ensure_ascii=False) + "\n")
        out_stream.flush()

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
