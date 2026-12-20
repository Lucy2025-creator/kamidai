#!/usr/bin/env python3
"""KAMIDAI v74 · GPU 攒批策略服务（policy server）。

定位：被 G（在线管线 / live-policy）或 F（reanalysis）以子进程方式调用，
接收 SoloStone 公开观测 + 合法动作，在 GPU（DirectML EP）上攒批前向，
回传每个合法动作的策略分数与局面价值。

协议（stdin/stdout，每行一个 JSON，UTF-8 无 BOM）：
  请求:  {"op": "decide", "id": "req-1", "obs": <BenchObservation>, "legal": [<LegalTask>, ...]}
  响应:  {"id": "req-1", "scores": [float...], "value": float, "numActions": n,
           "batchSize": k, "provider": "DmlExecutionProvider", "model": "v74-mlp"}
  控制:  {"op": "ping"} -> {"ok": true, "provider": ..., "model": ...}

攒批策略：
  * 请求进入队列；后台 flush 线程每 `--tick-ms`（默认 8ms）唤醒一次，
    取出至多 `--batch-size`（默认 64）条，一次会话前向，再按 id 回填响应。
  * 队列深度超限时旧请求按策略丢弃并在响应里标 `dropped: true`（不阻塞仿真）。
  * 仿真与 GPU 前向重叠：调用方在等待响应期间继续推进对局；本服务只做旁路推理。

隐藏信息合规：特征编码只取公开场面 + 己方手牌；不读 truth / 对手手牌 / 牌库顺序。

用法：
  .tmp/ort-dml-venv/Scripts/python.exe training/v74/gpu/policy_server.py \
      --provider dml --batch-size 64 --tick-ms 8 --model .tmp/onnx/v74-mlp.onnx

对接接口（供 G / F 接入）：
  * 进程入口：本文件；CLI 参数见 `--help`。
  * 输入行：与 scripts/v73-hearthpilot-bridge.py 的 decide 请求同构（obs/legal/slot 字段）。
  * 输出行：scores 长度 = len(legal)，value 为局面价值 logit；选中下标由调用方 argmax。
  * 模型替换：把训练导出的 ONNX 传到 --model；输入维度 20、策略维 16、价值维 1 需与本骨架一致。
"""
from __future__ import annotations

import argparse
import json
import os
import queue
import threading
import time
from dataclasses import dataclass, field

import numpy as np
import onnxruntime as ort

STATE_DIM = 20
ACTION_DIM = 16


@dataclass
class Pending:
    req: dict
    enqueuedAt: float


class PolicyServer:
    def __init__(self, model_path: str, provider: str, batch_size: int, tick_ms: int, max_queue: int):
        self.provider = provider if provider != "cpu" else "CPUExecutionProvider"
        if provider == "dml":
            self.provider = "DmlExecutionProvider"
        self.batch_size = batch_size
        self.tick_sec = tick_ms / 1000.0
        self.max_queue = max_queue
        self.model_name = os.path.basename(model_path)
        self._q: queue.Queue[Pending] = queue.Queue(maxsize=max_queue)
        self._stop_ev = threading.Event()
        self._lock = threading.Lock()
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = 4
        self.sess = ort.InferenceSession(model_path, sess_options=opts, providers=[self.provider])
        self._input = self.sess.get_inputs()[0].name
        self._worker = threading.Thread(target=self._flush_loop, daemon=True)
        self._worker.start()

    # ---- 特征编码（占位；接 G/F 时替换为 v73-model.js 同口径的 20 维特征）----
    @staticmethod
    def encode(obs: dict, legal: list) -> np.ndarray:
        """把公开观测编码为 STATE_DIM 维向量。

        当前为与 v73 价值头同维的占位实现：特征槽位映射见 docs/v74-gpu-acceleration.md。
        真实接入时由调用方传入已编码行，或在此补齐牌面/场面/费用/手牌计数等公开特征。
        """
        vec = np.zeros(STATE_DIM, dtype=np.float32)
        players = obs.get("players") or []
        if players:
            me = players[0]
            vec[0] = float(me.get("health", 0) or 0) / 30.0
            vec[1] = float(me.get("mana", 0) or 0) / 10.0
            vec[2] = float(len(me.get("hand", []) or [])) / 10.0
        vec[3] = float(len(legal)) / ACTION_DIM
        return vec

    def _flush_loop(self) -> None:
        while not self._stop_ev.is_set():
            batch: list[Pending] = []
            try:
                first = self._q.get(timeout=self.tick_sec)
                batch.append(first)
                while len(batch) < self.batch_size:
                    batch.append(self._q.get_nowait())
            except queue.Empty:
                pass
            if not batch:
                continue
            self._handle_batch(batch)

    def _handle_batch(self, batch: list[Pending]) -> None:
        # 优先使用调用方传好的 20 维状态特征 / 16 维动作特征 / 合法掩码（v74 live 契约）；
        # 缺省时回退 encode 占位编码（仅用于冒烟，口径以调用方特征为准）。
        use_features = all(p.req.get("features") is not None for p in batch)
        if use_features:
            X = np.zeros((len(batch), STATE_DIM), dtype=np.float32)
            XC = np.zeros((len(batch), ACTION_DIM, STATE_DIM + ACTION_DIM), dtype=np.float32)
            M = np.zeros((len(batch), ACTION_DIM), dtype=np.float32)
            for b, p in enumerate(batch):
                f = np.asarray(p.req["features"], dtype=np.float32)[:STATE_DIM]
                X[b, :len(f)] = f
                afs = np.asarray(p.req.get("actionFeatures", []), dtype=np.float32)
                mask = np.asarray(p.req.get("legalMask", []), dtype=np.float32)
                for k in range(min(ACTION_DIM, afs.shape[0])):
                    af = afs[k][:ACTION_DIM]
                    XC[b, k, :STATE_DIM] = f
                    XC[b, k, STATE_DIM:STATE_DIM + len(af)] = af
                    M[b, k] = mask[k] if k < len(mask) else 1.0
        else:
            rows = np.stack([self.encode(p.req.get("obs", {}), p.req.get("legal", []) or []) for p in batch])
            X = rows
            XC = np.zeros((len(batch), ACTION_DIM, STATE_DIM + ACTION_DIM), dtype=np.float32)
            M = np.ones((len(batch), ACTION_DIM), dtype=np.float32)
        policy, value = self.sess.run(None, {"X": X, "XC": XC, "M": M})
        value = value.reshape(-1)
        for i, p in enumerate(batch):
            mask = p.req.get("legalMask")
            k = int(np.sum(np.asarray(mask, dtype=np.float32))) if mask else len(p.req.get("legal", []) or [])
            scores = [round(float(x), 6) for x in policy[i][:k]]
            resp = {
                "id": p.req.get("id"),
                "scores": scores,
                "value": round(float(value[i]), 6),
                "numActions": k,
                "batchSize": len(batch),
                "provider": self.provider,
                "model": self.model_name,
                "errors": [],
            }
            self._emit(resp)

    def _emit(self, obj: dict) -> None:
        with self._lock:
            os.write(1, (json.dumps(obj, ensure_ascii=False) + "\n").encode("utf-8"))

    def enqueue(self, req: dict) -> dict:
        if req.get("op") == "ping":
            return {"ok": True, "provider": self.provider, "model": self.model_name}
        try:
            self._q.put_nowait(Pending(req=req, enqueuedAt=time.perf_counter()))
            return {"accepted": True, "id": req.get("id")}
        except queue.Full:
            return {"accepted": False, "id": req.get("id"), "dropped": True, "reason": "queue-full"}

    def close(self) -> None:
        self._stop_ev.set()
        self._worker.join(timeout=2)


def main() -> None:
    ap = argparse.ArgumentParser(description="v74 GPU 攒批策略服务")
    ap.add_argument("--provider", choices=["dml", "cpu"], default="dml")
    ap.add_argument("--batch-size", type=int, default=64)
    ap.add_argument("--tick-ms", type=int, default=8)
    ap.add_argument("--max-queue", type=int, default=512)
    ap.add_argument("--model", default=os.path.join(".tmp", "onnx", "v74-mlp.onnx"))
    args = ap.parse_args()

    server = PolicyServer(args.model, args.provider, args.batch_size, args.tick_ms, args.max_queue)
    try:
        for line in __import__("sys").stdin:
            line = line.strip()
            if not line:
                continue
            try:
                req = json.loads(line)
            except json.JSONDecodeError:
                server._emit({"errors": ["invalid-json"], "line": line[:128]})
                continue
            if req.get("op") == "ping":
                server._emit(server.enqueue(req))
            else:
                ack = server.enqueue(req)
                if not ack.get("accepted", True):
                    server._emit(ack)
    except KeyboardInterrupt:
        pass
    finally:
        server.close()


if __name__ == "__main__":
    main()

