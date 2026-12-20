"""
Offline loadability / structural inspection of HearthPilot V6 checkpoints.

Research-only boundary:
  * HearthPilot is AGPL-3.0-or-later. Checkpoints and source are NOT copied into
    any kamidai release artifact; this script only reads local research copies and
    writes evidence under training/v72/hearthpilot/.
  * No action that executes untrusted pickle code is performed; torch.load is
    called with weights_only=True (the same strict path used by the upstream
    load_checkpoint). The repo's own checkpoints store only config/vocab/state_dict.

Reproduce (Windows PowerShell 7):
  $env:HP_CHECKPOINT_DIR = "D:\\DSH\\Future\\kamidai\\.tmp\\hp-checkpoints"
  & "C:\\Users\\Admir\\AppData\\Local\\Programs\\Python\\Python312\\python.exe" `
      training\\v72\\hearthpilot\\inspect_checkpoints.py

Output: load_report.json next to this script (human-readable summary printed to stdout).
"""

import hashlib
import importlib.util
import json
import os
import sys
import traceback
from pathlib import Path

import numpy as np
import torch

ROOT = Path(__file__).resolve().parents[3]
EXP = ROOT / "third_party" / "external-ai" / "amazingambundance-HearthPilot" / "exp"
CKPT_DIR = Path(os.environ.get("HP_CHECKPOINT_DIR", ROOT / ".tmp" / "hp-checkpoints"))
OUT = Path(__file__).resolve().parent

if str(EXP) not in sys.path:
    sys.path.insert(0, str(EXP))


def _load_train_autostone():
    spec = importlib.util.spec_from_file_location("train_autostone", EXP / "train_autostone.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


ta = _load_train_autostone()


def sha256_of(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def synthetic_forward(model) -> dict:
    """Run one forward on a synthetic (NOT a real game state) packed batch.

    Purpose: prove the restored weights can traverse the model graph on CPU.
    The input is zeros/placeholders; outputs must NOT be read as policy or value
    judgments about any real board. Real-state encoding is produced upstream by
    the .NET FasterStone host and is unavailable in this offline Python-only check.
    """
    cfg = model.config
    row = dict(
        dense=np.zeros(cfg.dense_dim, dtype=np.float32),
        deck=[1], deck_counts=[1.0],
        played=[], played_counts=[],
        tok_ids=[1], tok_zone=[3], tok_slot=[1],
        tok_attrs=[np.zeros(cfg.tok_attr_dim, dtype=np.float32)],
        act_info=[[0, 1, 0, 0, 0]],
        act_ids=[[1, 0]],
        act_flags=[[0, 0, 0, 0]],
    )
    if cfg.max_comp:
        row["tok_comp_ids"] = [[0] * cfg.max_comp]
        row["tok_comp_roles"] = [[0] * cfg.max_comp]

    batch = ta.pack_states([row], "cpu", config=cfg)
    hist = dict(
        ev_src=[0], ev_tgt=[0],
        ev_meta=[[0, 0, 0, 0, 0]],
        ev_delta=[np.zeros(cfg.event_delta_dim, dtype=np.float32)],
    )
    batch.update(ta.pack_history([hist], "cpu"))

    with torch.no_grad():
        out = model(batch)

    policy = out["policy_logits"]
    value = out["value_logit"]
    return {
        "ok": True,
        "note": "synthetic zero/placeholder input; not a real board judgment",
        "outputKeys": list(out.keys()),
        "policyLogitsShape": list(policy.shape),
        "valueLogitShape": list(value.shape),
        "finitePolicy": bool(torch.isfinite(policy).all()),
        "finiteValue": bool(torch.isfinite(value).all()),
        "valueSample": [round(float(x), 4) for x in value.flatten()[:3].tolist()],
    }


def inspect_one(path: Path, expected_sha: str | None) -> dict:
    rec: dict = {
        "name": path.name,
        "sizeMB": round(path.stat().st_size / 1024 / 1024, 2),
        "sha256": sha256_of(path),
        "sha256MatchesRelease": None if expected_sha is None else (sha256_of(path) == expected_sha),
    }

    # Step A: strict unpickle (weights_only=True), upstream official path.
    try:
        ckpt = torch.load(path, map_location="cpu", weights_only=True)
        rec["rawLoadWeightsOnly"] = True
        rec["topKeys"] = list(ckpt.keys())
        rec["config"] = ckpt.get("config")
        vocab = ckpt.get("vocab", {})
        rec["vocabSize"] = len(vocab)
        sd = ckpt["state_dict"]
        shapes: dict[str, list] = {}
        total = 0
        non_finite = []
        dtype_set = set()
        for key, tensor in sd.items():
            shapes[key] = list(tensor.shape)
            total += tensor.numel()
            dtype_set.add(str(tensor.dtype))
            if not torch.isfinite(tensor).all():
                non_finite.append(key)
        rec["stateDictKeys"] = len(sd)
        rec["paramCount"] = total
        rec["dtypes"] = sorted(dtype_set)
        rec["nonFiniteTensors"] = non_finite[:10]
        rec["tensorShapes"] = shapes
        rec["extraFields"] = {k: ckpt[k] for k in ckpt if k not in ("config", "vocab", "state_dict")}
    except Exception as exc:  # noqa: BLE001 - recorded verbatim for evidence
        rec["rawLoadWeightsOnly"] = False
        rec["rawError"] = f"{type(exc).__name__}: {exc}"
        rec["traceback"] = traceback.format_exc()
        return rec

    # Step A2: loose unpickle structural probe (weights_only=False).
    # Only inspect type() and tensor shapes; no arbitrary object methods are called.
    try:
        loose = torch.load(path, map_location="cpu", weights_only=False)
        loose_desc: dict[str, str] = {}
        for key, value in loose.items():
            if isinstance(value, torch.Tensor):
                loose_desc[key] = f"Tensor{list(value.shape)}"
            else:
                loose_desc[key] = type(value).__name__
        rec["looseLoadWeightsOnlyFalse"] = True
        rec["looseTopLevelTypes"] = loose_desc
    except Exception as exc:  # noqa: BLE001
        rec["looseLoadWeightsOnlyFalse"] = False
        rec["looseError"] = f"{type(exc).__name__}: {exc}"

    # Step B: official reconstruction (build model from config, strict load_state_dict).
    try:
        model, _vocab = ta.load_checkpoint(path, "cpu")
        model.eval()
        rec["officialReconstruct"] = True
        cfg = model.config
        rec["modelConfig"] = {f: getattr(cfg, f) for f in vars(cfg)}
        rec["restoredParamCount"] = sum(p.numel() for p in model.parameters())

        # Step C: one synthetic forward on CPU (graph runs with restored weights).
        rec["forwardSmoke"] = synthetic_forward(model)
    except Exception as exc:  # noqa: BLE001
        rec["officialReconstruct"] = False
        rec["reconstructError"] = f"{type(exc).__name__}: {exc}"
        rec["traceback"] = traceback.format_exc()

    return rec


def main() -> int:
    print(f"torch={torch.__version__} numpy={np.__version__} cuda={torch.cuda.is_available()}")
    print(f"checkpoint_dir={CKPT_DIR}")
    if not CKPT_DIR.is_dir():
        print(f"ERROR: checkpoint dir not found: {CKPT_DIR}")
        return 2

    expected: dict[str, str] = {}
    sums = CKPT_DIR / "SHA256SUMS.txt"
    if sums.is_file():
        for line in sums.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            digest, name = line.split()
            expected[name] = digest

    pts = sorted(CKPT_DIR.glob("*.pt"))
    report = {
        "environment": {
            "python": sys.version.split()[0],
            "torch": torch.__version__,
            "numpy": np.__version__,
            "cudaAvailable": torch.cuda.is_available(),
            "device": "cpu",
        },
        "checkpoints": [],
    }

    for pt in pts:
        print(f"--- inspecting {pt.name} ({rec_size(pt)} MB) ---")
        rec = inspect_one(pt, expected.get(pt.name))
        report["checkpoints"].append(rec)
        print(json.dumps({k: v for k, v in rec.items() if k != "tensorShapes"}, ensure_ascii=False, indent=2))

    out_json = OUT / "load_report.json"
    out_json.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"wrote {out_json}")
    return 0


def rec_size(path: Path) -> str:
    return f"{path.stat().st_size / 1024 / 1024:.2f}"


if __name__ == "__main__":
    raise SystemExit(main())
