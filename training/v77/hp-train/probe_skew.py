"""逐键对比数据集路径 vs 侧车路径编码，定位 train/serve 错配。"""
import json, sys, os
from pathlib import Path
os.environ["OMP_NUM_THREADS"] = "1"
os.environ["MKL_NUM_THREADS"] = "1"
os.environ["OPENBLAS_NUM_THREADS"] = "1"
import numpy as np
ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT)); sys.path.insert(0, str(Path(__file__).resolve().parent))
from training.v77.encoding import encode_row, load_vocab
from common import normalize_legal, normalize_obs

vocab = load_vocab()
files = sorted((ROOT / ".tmp/hp-v77-out/trajectories").glob("host-eval-v77-hp-r4-model-*.jsonl"))
n = 0
diff_keys = {k: 0 for k in ["global","self_class","foe_class","sb_cid","sb_feat","sb_mask",
    "fb_cid","fb_feat","fb_mask","h_cid","h_feat","h_mask","sp_cid","sp_mask","fp_cid","fp_mask",
    "act_type","act_src","act_tgt","act_src_side","act_tgt_side","act_mask"]}
side_examples = []
for fp in files:
    with open(fp, encoding="utf-8") as fh:
        for line in fh:
            if not line.strip(): continue
            rec = json.loads(line)
            if rec.get("failure"): continue
            # A 数据集路径
            obs = normalize_obs(rec.get("obs", {}) or {})
            legal = normalize_legal(rec.get("legalActions", []) or [])
            our_cls = obs["self"]["heroClass"] or "OTHER"
            opp_cls = obs["opponent"]["heroClass"] or "OTHER"
            ps = rec.get("hpSide") or ("player" if rec.get("playerId") == 1 else "opponent")
            rowA = {"obs": obs, "legalActions": legal, "actionIndex": int(rec.get("hpIndex",0)),
                    "playerSide": ps, "turn": rec.get("turn",0), "gameId": rec.get("gameId","")}
            gameA = {"winnerSide": "player" if rec.get("winner")==1 else "opponent",
                     "ourClass": our_cls, "oppClass": opp_cls}
            exA = encode_row(rowA, gameA, vocab)
            # B 侧车路径（修复后：wrapper 归一化；真实 side）
            raw_self = (rec.get("obs", {}) or {}).get("Self", (rec.get("obs", {}) or {}).get("self", {}))
            raw_foe = (rec.get("obs", {}) or {}).get("Opponent", (rec.get("obs", {}) or {}).get("opponent", {}))
            obsB = normalize_obs({"self": raw_self, "opponent": raw_foe})
            rowB = {"obs": obsB, "legalActions": legal, "actionIndex": int(rec.get("hpIndex",0)),
                    "playerSide": ps, "turn": rec.get("turn",0), "gameId": rec.get("gameId","")}
            gameB = {"winnerSide": "player", "ourClass": our_cls, "oppClass": opp_cls}
            exB = encode_row(rowB, gameB, vocab)
            if exA is None or exB is None: continue
            for k in diff_keys:
                a, b = np.asarray(exA[k]), np.asarray(exB[k])
                if a.shape != b.shape or not np.allclose(a, b, atol=1e-6):
                    diff_keys[k] += 1
            n += 1
            if len(side_examples) < 3:
                side_examples.append({"file": fp.name, "ps": ps,
                    "globalA": exA["global"].round(3).tolist(), "globalB": exB["global"].round(3).tolist(),
                    "selfClass": int(exA["self_class"]), "foeClass": int(exA["foe_class"])})
            if n >= 50: break
    if n >= 50: break

print("compared:", n)
print("diff keys:", {k: v for k, v in diff_keys.items() if v})
for e in side_examples:
    print(json.dumps(e, ensure_ascii=False))
