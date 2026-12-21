import json, collections
from pathlib import Path
ROOT = Path(__file__).resolve().parents[3]
vocab = json.loads((ROOT / "training/v75/net/vocab.json").read_text(encoding="utf-8"))
vtypes = set(vocab["actionTypes"])
types = collections.Counter()
choose = collections.Counter()
files = sorted((ROOT / ".tmp/hp-v77-out/trajectories").glob("host-eval-*.jsonl"))
for fp in files:
    with open(fp, encoding="utf-8") as fh:
        for line in fh:
            if not line.strip():
                continue
            r = json.loads(line)
            for a in r.get("legalActions", []):
                t = a.get("type")
                types[t] += 1
                if a.get("chooseOne") is not None:
                    choose[t] += 1
print("files:", len(files))
for t, n in types.most_common():
    flag = "OOV" if t not in vtypes else "ok"
    print(f"{flag:4} {t:24} {n}  chooseOne={choose.get(t,0)}")
print("--- OOV types ---", [t for t in types if t not in vtypes])
