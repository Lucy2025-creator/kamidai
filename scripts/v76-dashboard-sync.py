#!/usr/bin/env python3
"""v7.6 14M 全量训练 · 看板同步器（只读训练产物，不启动第二个 GPU 训练）。

支持两条训练线（runs）：
  · v1 tag=14m-full      6.03M 决策 / 69 分片（已完成，早停 ep3，best ep1）
  · v2 tag=14m-full-v2  10.23M 决策 / 117 分片（进行中）

读取：
  · result-14m-full.json / result-14m-full-v2.json（曲线 / best / 配置 / noImp）
  · train-14m-full*.log（最新 step / epoch 行）
  · train-14m-full*.pid（进程存活核对）
  · result-14m-1m-e1.json、training/v75/net/metrics.json（对照基线）

写出：
  · training/v75/scaling/dashboard.json（机器可读，含 v1 历史 + v2 实时）
  · docs/v75-training-dashboard.md（标记区间内刷新 v7.6 区块；v7.5 历史行不动）

用法：
  .tmp/torch-cuda-venv/Scripts/python.exe scripts/v76-dashboard-sync.py
"""
from __future__ import annotations

import ast
import json
import re
import subprocess
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SC = ROOT / "training" / "v75" / "scaling"
NET = ROOT / "training" / "v75" / "net"
DASH = SC / "dashboard.json"
MD = ROOT / "docs" / "v75-training-dashboard.md"

MARK_START = "<!-- V76-DASHBOARD:START -->"
MARK_END = "<!-- V76-DASHBOARD:END -->"

RUNS = [
    {
        "key": "v1",
        "tag": "14m-full",
        "label": "14M 全量 v1（6.03M 决策 / 69 分片）",
        "weightsBest": "weights-14m-full-best.pt",
    },
    {
        "key": "v2",
        "tag": "14m-full-v2",
        "label": "14M 全量 v2（10.23M 决策 / 117 分片）",
        "weightsBest": "weights-14m-full-v2-best.pt",
    },
    {
        "key": "v3",
        "tag": "14m-full-v3",
        "label": "14M 全量 v3（10.23M 决策 / 117 分片）",
        "weightsBest": "weights-14m-full-v3-best.pt",
    },
]


def _read_json(p: Path):
    if not p.exists():
        return None
    return json.loads(p.read_text(encoding="utf-8"))


def parse_log(log: str) -> dict:
    live: dict = {"lastEpoch": None, "lastStep": None, "stepsPerEpoch": None,
                  "loss": None, "nll": None, "valueLoss": None, "samplesPerSec": None,
                  "gpuPct": None, "elapsedSec": None, "epochRecs": [], "done": False}
    step_re = re.compile(
        r"ep(\d+) step(\d+)/(\d+) loss=([\d.]+) nll=([\d.]+) v=([\d.]+) "
        r"([\d.]+) smp/s gpu=([\d.-]+)% elapsed=(\d+)s")
    ep_re = re.compile(
        r"EPOCH (\d+) ([\d.]+)s ([\d.]+) smp/s trainLoss=([\d.]+) val=(\{.*?\}) "
        r"bestEp=(\d+) noImp=(\d+) gpu=(\{.*?\})")
    for line in log.splitlines():
        m = step_re.search(line)
        if m:
            live["lastEpoch"] = int(m.group(1))
            live["lastStep"] = int(m.group(2))
            live["stepsPerEpoch"] = int(m.group(3))
            live["loss"] = float(m.group(4))
            live["nll"] = float(m.group(5))
            live["valueLoss"] = float(m.group(6))
            live["samplesPerSec"] = float(m.group(7))
            live["gpuPct"] = float(m.group(8))
            live["elapsedSec"] = int(m.group(9))
            continue
        m = ep_re.search(line)
        if m:
            val = ast.literal_eval(m.group(5))
            gpu = ast.literal_eval(m.group(8))
            live["epochRecs"].append({
                "epoch": int(m.group(1)), "sec": float(m.group(2)),
                "samplesPerSec": float(m.group(3)), "trainLoss": float(m.group(4)),
                "val": val, "bestEpoch": int(m.group(6)), "noImp": int(m.group(7)), "gpu": gpu,
            })
        if "DONE" in line or "early stop" in line:
            live["done"] = True
    return live


def pid_alive(pid: int) -> bool:
    if not pid:
        return False
    try:
        out = subprocess.run(
            ["tasklist", "/FI", f"PID eq {pid}", "/FO", "CSV", "/NH"],
            capture_output=True, text=True, timeout=5).stdout
        return str(pid) in out
    except Exception:
        return False


def gpu_snapshot() -> dict:
    try:
        out = subprocess.run(
            ["nvidia-smi", "--query-gpu=utilization.gpu,memory.used,memory.total",
             "--format=csv,noheader,nounits"], capture_output=True, text=True, timeout=5).stdout.strip()
        u, m, t = [float(x.strip()) for x in out.splitlines()[0].split(",")]
        return {"utilPct": u, "memUsedMB": m, "memTotalMB": t}
    except Exception:
        return {"utilPct": None, "memUsedMB": None, "memTotalMB": None}


def collect_baselines() -> dict:
    one = _read_json(SC / "result-14m-1m-e1.json")
    out: dict = {}
    if one and one.get("curve"):
        v = one["curve"][0].get("val", {})
        out["14m-1m-e1"] = {**v, "note": "1M 样本 1 epoch，20k val 子集"}
        if one.get("baseline20"):
            out["baseline20"] = one["baseline20"]
    net = _read_json(NET / "metrics.json")
    if net and net.get("comparison"):
        c = net["comparison"]
        out["v75-6.87M"] = {
            "actionCE": c["v75_action"]["policyCE"]["mean"],
            "actionTop1": c["v75_action"]["top1"],
            "valueLogloss": c["v75_action"]["valueLogloss"]["mean"],
            "typeCE": c["v75_type"]["policyCE"]["mean"],
            "typeTop1": c["v75_type"]["top1"],
            "note": "24,192 决策 / 409 局，不同 holdout，仅作量级参照",
        }
    return out


def status_of(res: dict | None, live: dict, alive: bool, div: dict | None) -> str:
    if div and div.get("status"):
        return div["status"]
    if (res and res.get("done")) or live["done"]:
        return "completed"
    if alive:
        return "running"
    if res and res.get("curve"):
        return "stopped-after-epoch"
    return "stopped-before-epoch"


def build_run(cfg: dict) -> dict:
    res = _read_json(SC / f"result-{cfg['tag']}.json") or {}
    log_p = SC / f"train-{cfg['tag']}.log"
    live = parse_log(log_p.read_text(encoding="utf-8") if log_p.exists() else "")
    pid_p = SC / f"train-{cfg['tag']}.pid"
    pid = int(pid_p.read_text().strip()) if pid_p.exists() else 0
    alive = pid_alive(pid)
    div = _read_json(SC / "v2-divergence.json") if cfg["tag"] == "14m-full-v2" else None

    err_p = SC / f"train-{cfg['tag']}.err.log"
    err_lines = [x for x in err_p.read_text(encoding="utf-8").splitlines() if x.strip()] \
        if err_p.exists() else []

    fields = ("params", "files", "totalExamplesApprox", "gamesApprox", "valShards",
              "epochs", "batch", "lr", "wd", "dropout", "valueHeadDropout",
              "valueWeight", "deckWeight", "bagWeight", "labelSmooth", "policySmooth")
    config = {k: res.get(k) for k in fields if res.get(k) is not None}
    # 辅助权重：v1 旧默认；v2 以 result JSON 为准
    config["auxWeights"] = {
        "value": res.get("valueWeight", 0.5),
        "deck": res.get("deckWeight", 0.2),
        "bag": res.get("bagWeight", 0.1),
    }
    config["earlyStop"] = {"patience": 2, "bestScore": "CE + 0.5*valueLogloss"}

    return {
        "key": cfg["key"],
        "tag": cfg["tag"],
        "label": cfg["label"],
        "status": status_of(res, live, alive, div),
        "process": {"pid": pid, "alive": alive},
        "failureReason": " | ".join(err_lines[-3:]),
        "divergence": div,
        "config": config,
        "curve": res.get("curve", []),
        "best": res.get("best"),
        "noImp": res.get("noImp"),
        "done": bool(res.get("done") or live["done"]),
        "live": live,
        "bestWeight": str(SC / cfg["weightsBest"]),
        "bestWeightExists": (SC / cfg["weightsBest"]).exists(),
    }


def build_dashboard() -> dict:
    runs = {r["key"]: build_run(r) for r in RUNS}
    return {
        "tag": "v7.6-14m-full",
        "generatedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
        "gpuSnapshot": gpu_snapshot(),
        "runs": runs,
        "baselines": collect_baselines(),
        "diagnostics": {
            "available": runs["v1"]["bestWeightExists"],
            "bestWeight": runs["v1"]["bestWeight"],
            "dir": str(SC / "diagnostics"),
            "note": ("v1 best 诊断已产出（value-bins/type-confusion/summary）；v2 best 落盘后需指定 --weight 重跑 diagnose.py。"
                     if runs["v1"]["bestWeightExists"] else
                     "best 权重落盘后由 diagnose.py 产出价值分桶误差 / 动作类型混淆矩阵。"),
        },
    }


def fmt(v, nd=4):
    return "—" if v is None else f"{v:.{nd}f}"


STATUS_CN = {
    "running": "训练进行中 · 未完成，不计入达标",
    "completed": "训练已完成",
    "aborted-diverged": "已中止 · 发散（无 val 数字，不计入达标）",
    "stopped-before-epoch": "已中断 · 未完成任何 epoch，不计入达标",
    "stopped-after-epoch": "已中断 · 部分 epoch 已落盘",
    "pending": "尚未开始",
}


def render_run_table(run: dict) -> str:
    rows = []
    if run["curve"]:
        for c in run["curve"]:
            v = c["val"]
            gpu = c.get("gpu", {})
            rows.append(
                f"| {c['epoch']} | {fmt(c['samplesPerSec'],0)} | {fmt(c['trainLoss'])} | "
                f"{fmt(v['CE'])} | {fmt(v['top1'])} | {fmt(v['typeCE'])} | {fmt(v['typeTop1'])} | "
                f"{fmt(v['valueLogloss'])} | {gpu.get('utilMean', '—')} |")
    else:
        rows.append("| — | — | — | 尚未完成任何 epoch，无 holdout 指标 | — | — | — | — | — |")
    return ("| epoch | samples/s | trainLoss | val CE | val Top-1 | val typeCE | val typeTop1 | val valueLL | GPU 均值% |\n"
            "| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |\n" + "\n".join(rows))


def render_run(run: dict) -> list[str]:
    cfg = run["config"]
    status = STATUS_CN[run["status"]]
    lines: list[str] = []
    lines.append(f"### {run['label']}（{status}）")
    lines.append(
        f"- 进程 PID `{run['process']['pid']}`（alive={run['process']['alive']}）；"
        f"样本 ~{cfg.get('totalExamplesApprox', 0):,} 决策 / ~{cfg.get('gamesApprox', 0):,} 局；"
        f"val 分片 `{cfg.get('valShards')}`；epochs {cfg.get('epochs')}、batch {cfg.get('batch')}、lr {cfg.get('lr')}；"
        f"辅助权重 value {cfg['auxWeights']['value']} / deck {cfg['auxWeights']['deck']} / bag {cfg['auxWeights']['bag']}。")
    if run["failureReason"]:
        lines.append(f"- 最近 stderr：`{run['failureReason']}`")
    div = run.get("divergence")
    if div:
        obs = div.get("observed", {})
        lines.append(
            f"- 发散归因（{div.get('detectedAt', '—')}）：trainLoss step7200 {fmt(obs.get('step7200_trainLoss'))} → "
            f"step9600 {fmt(obs.get('step9600_trainLoss'))} → step14400 {fmt(obs.get('step14400_trainLoss'))}"
            f"（NLL {fmt(obs.get('step14400_trainNLL'))}）；{obs.get('note', 'ep1 未完成即发散，无 val 数字。')}")
        if div.get("decision"):
            lines.append(f"- 处置：{div['decision']}")

    live = run["live"]
    if run["status"] == "running" and live["lastStep"] is not None:
        lines.append(
            f"- 实时进度：ep {live['lastEpoch']} step {live['lastStep']}/{live['stepsPerEpoch']}，"
            f"trainLoss={fmt(live['loss'])}、NLL={fmt(live['nll'])}、valueLoss={fmt(live['valueLoss'])}、"
            f"{fmt(live['samplesPerSec'],0)} samples/s、GPU {fmt(live['gpuPct'],0)}%、已用 {live['elapsedSec']}s。")
    elif run["status"] == "running":
        lines.append("- 实时进度：训练已启动，首个 epoch 尚未落盘步序记录。")

    lines.append(render_run_table(run))

    best = run["best"]
    if not best:
        lines.append("- 未选出 best（尚无 epoch 完成）。")
    else:
        lines.append(
            f"- best=第 {best['epoch']} 轮，score={fmt(best['score'])}，val CE={fmt(best['CE'])}、"
            f"Top-1={fmt(best['top1'])}、typeCE={fmt(best['typeCE'])}、typeTop1={fmt(best['typeTop1'])}、"
            f"valueLL={fmt(best['valueLogloss'])}。")

    # 过拟合 / 价值恶化观察
    vals = [c["val"] for c in run["curve"]]
    for i, v in enumerate(vals):
        if v["CE"] > 2.0:
            lines.append(f"- 第 {run['curve'][i]['epoch']} 轮策略 CE 爆炸至 {fmt(v['CE'])}"
                         f"（typeCE {fmt(v['typeCE'])}）：策略 logits 过拟合/过置信，早停在此轮触发。")
        if i > 0 and v["valueLogloss"] > vals[i - 1]["valueLogloss"] + 0.1:
            lines.append(f"- 第 {run['curve'][i]['epoch']} 轮价值 vLL 由 {fmt(vals[i-1]['valueLogloss'])} "
                         f"升至 {fmt(v['valueLogloss'])}（价值头随策略拟合恶化）。")
    return lines


def render_md(dash: dict) -> str:
    bl = dash["baselines"]
    b1 = bl.get("14m-1m-e1", {})
    b20 = bl.get("baseline20", {})
    v75 = bl.get("v75-6.87M", {})

    out: list[str] = [MARK_START, "## v7.6 · 14M 全量多 epoch", ""]
    for run in dash["runs"].values():
        out += render_run(run)
        out.append("")

    out += [
        "### 对照基线（不同 holdout / 口径，仅作量级参照）",
        "",
        "| 模型 | 样本 | CE | 动作 Top-1 | typeCE | typeTop1 | valueLL |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
        f"| 14M `V75PlusNet`（1M 1epoch） | {b1.get('n', '—')} | {fmt(b1.get('CE'))} | {fmt(b1.get('top1'))} | {fmt(b1.get('typeCE'))} | {fmt(b1.get('typeTop1'))} | {fmt(b1.get('valueLogloss'))} |",
        f"| 旧 20 维 MLP baseline20 | {b20.get('n', '—')} | — | — | {fmt(b20.get('typeCE'))} | {fmt(b20.get('typeTop1'))} | {fmt(b20.get('valueLogloss'))} |",
        f"| v7.5 6.87M `V75Net` | 24,192 / 409 局 | {fmt(v75.get('actionCE'))} | {fmt(v75.get('actionTop1'))} | {fmt(v75.get('typeCE'))} | {fmt(v75.get('typeTop1'))} | {fmt(v75.get('valueLogloss'))} |",
        "",
        "> 口径提醒：v7.6 v1/v2/v3 的 val 与 14M-1M-e1 的 20k 子集 val 不是同一划分；动作粒度（≤64 具体合法动作）与类型粒度（16 槽）不可直接比较；L1 两轮均 reject，L2/L3 门禁尚未开展，当前任何离线数字都只是 L0 行为克隆水平。",
        MARK_END,
    ]
    return "\n".join(out)


def update_md(dash: dict) -> None:
    block = render_md(dash)
    if MD.exists():
        text = MD.read_text(encoding="utf-8")
        if MARK_START in text and MARK_END in text:
            pre, rest = text.split(MARK_START, 1)
            _, post = rest.split(MARK_END, 1)
            text = pre + block + post
        else:
            text = text.rstrip() + "\n\n" + block + "\n"
    else:
        text = "# v7.5 / v7.6 训练成效看板\n\n" + block + "\n"
    MD.write_text(text, encoding="utf-8")


def main() -> None:
    dash = build_dashboard()
    DASH.parent.mkdir(parents=True, exist_ok=True)
    DASH.write_text(json.dumps(dash, ensure_ascii=False, indent=1), encoding="utf-8")
    update_md(dash)
    for r in dash["runs"].values():
        print(f"[v76-dash] {r['key']} {r['status']} pid={r['process']['pid']} "
              f"curve={len(r['curve'])} liveStep={r['live']['lastStep']}")
    print(f"-> {DASH.name}, {MD.name}")


if __name__ == "__main__":
    main()
