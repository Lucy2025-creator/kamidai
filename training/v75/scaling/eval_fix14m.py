"""修正 typeTop1 与 baseline 合法类型掩码后，对已训练 14M 权重重新评估（不重训 14M）。"""
import json, sys, time
from pathlib import Path
import numpy as np, torch
ROOT = Path(__file__).resolve().parents[3]; sys.path.insert(0, str(ROOT))
from training.v75.scaling import train14m_scale as T
from training.v75.scaling.model14m import V75PlusNet
from training.v75.net import model as M
SC = Path(__file__).resolve().parent; dev = 'cuda'
a, nf = T.load_compact(24); N = len(a['value']); vocab = M.load_vocab(); V = vocab['V']
val_mask = (a['gidh'] % 5) == 0; tr_idx = np.where(~val_mask)[0]; va_idx = np.where(val_mask)[0]; rng = np.random.default_rng(20261220)
tr_sub = rng.choice(tr_idx, size=min(len(tr_idx), 1_000_000), replace=False); va_sub = rng.choice(va_idx, size=min(len(va_idx), 20_000), replace=False)
va = T.Compact(a, va_sub, V)
ck = torch.load(SC / 'weights-14m-1m-e1.pt', map_location=dev, weights_only=False)
model = V75PlusNet(vocab, len(T.DECK_NAMES)).to(dev); model.load_state_dict(ck['stateDict'])
vm = T.evaluate(model, va, np.arange(len(va_sub)), V, 20_000)
print('[eval-fix] 14M fixed:', vm, flush=True)
bm = T.train_baseline(tr_sub, va_sub, a, min(len(tr_sub), 1_000_000), 20_000, 1, 512)
print('[eval-fix] baseline fixed:', bm, flush=True)
res_path = SC / 'result-14m-1m-e1.json'; res = json.loads(res_path.read_text(encoding='utf-8'))
res['curve'][0]['val'] = vm; res['baseline20'] = bm; res['evalFixNote'] = '修正 evaluate 的 typeTop1 累加变量遮蔽；修正 baseline slot_mask 为全部合法动作类型（此前误只用所选类型导致 CE=0 假象）。'
res_path.write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding='utf-8')
(SC / 'eval-fix-14m.json').write_text(json.dumps({'v14m': vm, 'baseline20': bm, 'nTrainSubset': len(tr_sub), 'nValSubset': len(va_sub), 'nFilesLoaded': nf, 'poolExamples': N}, ensure_ascii=False, indent=1), encoding='utf-8')