#!/usr/bin/env python3
# KAMIDAI v74 · GPU / ONNX-RT 基准（CPU vs DirectML EP + nvidia-smi 采样）
#
# 模型：20 -> 128 -> (policy 16, value 1) ONNX MLP（与 v73 价值头同口径）。
# 用途：在 CUDA torch 未就绪前，量化 DirectML DX12 离载相对 CPU 的延迟/吞吐，并
#       记录 GPU 利用率/显存前后采样。脚本不依赖 torch；解释器用 .tmp/ort-dml-venv。
#
# CLI:
#   python bench.py --batch 2048 --iters 60 --warmup 10 --out <gpu-bench-result.json>
#
# 输出：JSON（stdout 最后一行），同时落盘 --out 指定路径。

import argparse
import json
import os
import statistics
import subprocess
import threading
import time

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper
import onnxruntime as ort

STATE_DIM = 20
ACTION_DIM = 16
HIDDEN = 128

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
DEFAULT_OUT = os.path.join(ROOT, "training", "v74", "env", "gpu-bench-result.json")
ONNX_TMP = os.path.join(ROOT, ".tmp", "onnx", "v74-mlp-bench.onnx")


def build_bench_model(path):
    """构建 20->128->(16,1) 基准 ONNX；IR 13（ORT 1.24.4 上限），opset 18。"""
    rng = np.random.default_rng(20261220)
    w1 = rng.normal(0.0, np.sqrt(2.0 / STATE_DIM), (HIDDEN, STATE_DIM)).astype(np.float32)
    b1 = np.zeros(HIDDEN, dtype=np.float32)
    w2p = rng.normal(0.0, 1.0 / np.sqrt(HIDDEN), (HIDDEN, ACTION_DIM)).astype(np.float32)
    b2p = np.zeros(ACTION_DIM, dtype=np.float32)
    w2v = rng.normal(0.0, 1.0 / np.sqrt(HIDDEN), (HIDDEN, 1)).astype(np.float32)
    b2v = np.zeros(1, dtype=np.float32)

    init = [
        numpy_helper.from_array(w1.T, "W1"),
        numpy_helper.from_array(b1, "b1"),
        numpy_helper.from_array(w2p, "W2p"),
        numpy_helper.from_array(b2p, "b2p"),
        numpy_helper.from_array(w2v, "W2v"),
        numpy_helper.from_array(b2v, "b2v"),
        numpy_helper.from_array(np.asarray([1], dtype=np.int64), "sqAxes"),
    ]
    nodes = [
        helper.make_node("MatMul", ["X", "W1"], ["hLin"]),
        helper.make_node("Add", ["hLin", "b1"], ["hBias"]),
        helper.make_node("Tanh", ["hBias"], ["h"]),
        helper.make_node("MatMul", ["h", "W2p"], ["polLin"]),
        helper.make_node("Add", ["polLin", "b2p"], ["policy"]),
        helper.make_node("MatMul", ["h", "W2v"], ["vCol"]),
        helper.make_node("Add", ["vCol", "b2v"], ["vLogit"]),
        helper.make_node("Squeeze", ["vLogit", "sqAxes"], ["value"]),
    ]
    graph = helper.make_graph(
        nodes,
        "v74-mlp-bench",
        [helper.make_tensor_value_info("X", TensorProto.FLOAT, ["batch", STATE_DIM])],
        [
            helper.make_tensor_value_info("policy", TensorProto.FLOAT, ["batch", ACTION_DIM]),
            helper.make_tensor_value_info("value", TensorProto.FLOAT, ["batch"]),
        ],
        init,
    )
    model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 18)])
    model.ir_version = 13
    onnx.save(model, path)
    return path


def smi_query():
    """返回一行 GPU 采样 dict；失败返回 None。"""
    try:
        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=utilization.gpu,memory.used,temperature.gpu,power.draw",
             "--format=csv,noheader,nounits"],
            text=True, timeout=5,
        ).strip().splitlines()[0]
        util, mem, temp, power = [x.strip() for x in out.split(",")]
        return {"util": float(util), "memMiB": float(mem), "tempC": float(temp), "powerW": float(power)}
    except Exception:
        return None


class SmiSampler(threading.Thread):
    def __init__(self, interval=0.5):
        super().__init__(daemon=True)
        self.interval = interval
        self.samples = []
        self._stop_ev = threading.Event()

    def run(self):
        while not self._stop_ev.is_set():
            s = smi_query()
            if s:
                self.samples.append(s)
            self._stop_ev.wait(self.interval)

    def stop(self):
        self._stop_ev.set()

    def summary(self):
        if not self.samples:
            return {"samples": 0, "utilMean": None, "utilMax": None, "memMax": None}
        utils = [s["util"] for s in self.samples]
        mems = [s["memMiB"] for s in self.samples]
        return {
            "samples": len(self.samples),
            "utilMean": round(statistics.mean(utils), 2),
            "utilMax": round(max(utils), 2),
            "memMax": round(max(mems), 2),
        }


def bench_backend(model_path, providers, x, batch, iters, warmup):
    so = ort.SessionOptions()
    so.intra_op_num_threads = 4
    sess = ort.InferenceSession(model_path, sess_options=so, providers=providers)
    feed = {"X": x}
    for _ in range(warmup):
        sess.run(None, feed)
    lat = []
    for _ in range(iters):
        t0 = time.perf_counter()
        sess.run(None, feed)
        lat.append((time.perf_counter() - t0) * 1000.0)
    lat.sort()
    mean = statistics.mean(lat)
    p50 = lat[len(lat) // 2]
    p95 = lat[min(len(lat) - 1, int(len(lat) * 0.95))]
    return {
        "meanMs": round(mean, 4),
        "p50Ms": round(p50, 4),
        "p95Ms": round(p95, 4),
        "maxMs": round(max(lat), 4),
        "obsPerSec": round(batch / (mean / 1000.0), 2),
    }, sess.get_providers()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--batch", type=int, default=2048)
    ap.add_argument("--iters", type=int, default=60)
    ap.add_argument("--warmup", type=int, default=10)
    ap.add_argument("--out", default=DEFAULT_OUT)
    args = ap.parse_args()

    os.makedirs(os.path.dirname(ONNX_TMP), exist_ok=True)
    model_path = build_bench_model(ONNX_TMP)

    rng = np.random.default_rng(7)
    x = rng.normal(0.0, 1.0, (args.batch, STATE_DIM)).astype(np.float32)

    before = smi_query()

    sampler = SmiSampler(0.5)
    sampler.start()
    cpu_res, cpu_prov = bench_backend(model_path, ["CPUExecutionProvider"], x, args.batch, args.iters, args.warmup)
    time.sleep(0.3)
    dml_res, dml_prov = bench_backend(model_path, ["DmlExecutionProvider", "CPUExecutionProvider"],
                                       x, args.batch, args.iters, args.warmup)
    time.sleep(0.3)
    sampler.stop()
    sampler.join()
    after = smi_query()

    speedup = round(dml_res["obsPerSec"] / cpu_res["obsPerSec"], 3) if cpu_res["obsPerSec"] else None

    result = {
        "schema": "kamidai-v74-gpu-bench/1",
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "model": {
            "arch": "20->128->(16,1) ONNX MLP",
            "stateDim": STATE_DIM,
            "actionDim": ACTION_DIM,
            "hidden": HIDDEN,
            "onnx": os.path.relpath(ONNX_TMP, ROOT),
            "irVersion": 13,
            "opset": 18,
        },
        "params": {"batch": args.batch, "iters": args.iters, "warmup": args.warmup},
        "gpu": {
            "before": before,
            "during": sampler.summary(),
            "after": after,
        },
        "backends": {
            "cpu": {"providers": cpu_prov, **cpu_res},
            "dml": {"providers": dml_prov, **dml_res},
        },
        "dmlSpeedup": speedup,
        "notes": "小 MLP kernel 偏小，DML 调度开销占比高，利用率/加速比不代表完整策略-价值网络负载；"
                  "训练反向传播须在 CUDA torch 环境完成，DML EP 仅承担前向。",
    }

    os.makedirs(os.path.dirname(args.out), exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=2)

    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
