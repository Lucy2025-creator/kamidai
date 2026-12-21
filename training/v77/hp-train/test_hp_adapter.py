"""hp_adapter 单测：动作类型扩容、旧 checkpoint 兼容加载、OOV 审计。

运行：.tmp/torch-cuda-venv/Scripts/python.exe training/v77/hp-train/test_hp_adapter.py
"""
from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import numpy as np  # noqa: E402
import torch  # noqa: E402

from training.v77.encoding import encode_row  # noqa: E402
from training.v77.model_v77 import V77Net  # noqa: E402
from common import CKPT_DIR  # noqa: E402
import hp_adapter as ha  # noqa: E402


def test_extended_vocab_types():
    v = ha.build_extended_vocab()
    assert "ACTIVATE_LOCATION" in v["actionTypes"]
    # OTHER 必须排在末尾
    assert v["actionTypes"][-1] == "OTHER"
    # 原始类型未被删
    for t in ("END_TURN", "HERO_POWER", "PLAY_CARD", "CHOOSE"):
        assert t in v["actionTypes"]
    print("[ok] extended vocab:", v["actionTypes"])


def _synthetic_row(action_type: str):
    obs = {
        "self": {
            "heroClass": "DRUID", "hp": 28, "armor": 2, "mana": 3, "baseMana": 3,
            "fatigue": 0, "handCount": 2, "deckCount": 20, "secretCount": 0,
            "secretsFired": 0, "board": [], "hand": [], "played": [], "deck": [],
        },
        "opponent": {
            "heroClass": "WARLOCK", "hp": 30, "armor": 0, "mana": 4, "handCount": 3,
            "deckCount": 18, "secretCount": 0, "board": [], "played": [],
            "hand": [], "deck": [],
        },
    }
    legal = [{
        "type": action_type, "sourceId": "LOC_001", "sourceName": "Location",
        "targetId": "", "targetName": "", "chooseOne": None,
    }]
    return {
        "gameId": "test-1", "turn": 5, "playerSide": "player",
        "obs": obs, "legalActions": legal, "actionIndex": 0,
    }, {"winnerSide": "player", "ourClass": "DRUID", "oppClass": "WARLOCK"}


def test_location_not_other():
    v = ha.build_extended_vocab()
    row, game = _synthetic_row("ACTIVATE_LOCATION")
    ex = encode_row(row, game, v)
    assert ex is not None
    idx = ha.type_index(v)
    other_idx = idx["OTHER"]
    loc_idx = idx["ACTIVATE_LOCATION"]
    assert int(ex["act_type"][0]) == loc_idx
    assert int(ex["act_type"][0]) != other_idx
    print(f"[ok] ACTIVATE_LOCATION -> type idx {loc_idx} (OTHER={other_idx})")


def test_compatible_loader():
    v = ha.build_extended_vocab()
    n_decks = len(v["classes"])
    # 新模型（扩容动作类型嵌入）
    new_model = V77Net(v, n_decks)
    old_path = CKPT_DIR / "weights-v77-hp-r4-best.pt"
    ck = torch.load(old_path, map_location="cpu", weights_only=False)
    meta = ha.load_compatible(new_model, ck)
    # 旧动作类型嵌入行数 = len(base actionTypes)+2；新模型 type_emb 已扩容
    old_emb = ck["stateDict"]["type_emb.weight"]
    old_n = len(old_emb)
    new_n = new_model.type_emb.num_embeddings
    assert new_n > old_n
    # 旧行内容被保留（前 old_n 行与旧 checkpoint 一致）
    new_emb = new_model.state_dict()["type_emb.weight"]
    assert torch.allclose(old_emb, new_emb[:old_n], atol=1e-6)
    print(f"[ok] compatible loader: old type_emb {old_n} -> new {new_n}; meta keys={list(meta)[:4]}")


def test_audit_actions():
    v = ha.build_extended_vocab()
    actions = [
        {"type": "ACTIVATE_LOCATION"}, {"type": "PLAY_CARD"},
        {"type": "ACTIVATE_LOCATION"}, {"type": "UNKNOWN_X"},
    ]
    audit = ha.audit_actions(actions, v)
    assert audit["byType"]["ACTIVATE_LOCATION"] == 2
    assert audit["otherTypes"]["UNKNOWN_X"] == 1
    print("[ok] audit:", audit["byType"], "other=", audit["otherTypes"])


if __name__ == "__main__":
    test_extended_vocab_types()
    test_location_not_other()
    test_compatible_loader()
    test_audit_actions()
    print("\nALL ADAPTER TESTS PASSED")
