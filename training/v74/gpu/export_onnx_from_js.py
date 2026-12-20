#!/usr/bin/env python3
"""KAMIDAI v74 · 把 JS 在线模型 checkpoint 导出为 ONNX（供 policy_server.py GPU 前向）。

输入：v74 序列化 JSON（scripts/v74-live-core.mjs 落盘的 model.json），口径：
  vModel:        { bias: float, w: [20] }
  policyModel:   { value: {W1:[32,20], b1:[32], W2:[32], b2:float},
                   policy:{W1:[32,36], b1:[32], W2:[32], b2:float} }

ONNX 契约（与 training/v74/gpu/policy_server.py 配套）：
  输入  X: [B,20] 状态特征；A: [B,16,16] 动作特征（不足 16 个动作补零）；M: [B,16] 合法掩码。
  输出  policy: [B,16] 动作 logits（非法槽位 -1e9）；value: [B,1] 胜率（sigmoid）。

隐藏信息合规：导出权重只对应公开场面 + 己方手牌特征；不携带任何对手手牌/牌库内容。

用法：
  python training/v74/gpu/export_onnx_from_js.py --model training/v74/live-policy/model.json \
      --out .tmp/onnx/v74-live.onnx
"""
from __future__ import annotations

import argparse
import json
import os
import sys

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

STATE_DIM = 20
ACTION_DIM = 16
HIDDEN = 32


def _vec(arr, n: int) -> np.ndarray:
    a = np.asarray(arr, dtype=np.float32)
    if a.size < n:
        a = np.concatenate([a, np.zeros(n - a.size, dtype=np.float32)])
    return a[:n].copy()


def load_weights(model: dict) -> dict:
    v = model["vModel"]
    pm = model["policyModel"]
    val = pm["value"]
    pol = pm["policy"]

    w1v = np.asarray(val["W1"], dtype=np.float32)          # [H,20]
    b1v = _vec(val["b1"], HIDDEN)
    w2v = _vec(val["W2"], HIDDEN)
    b2v = float(val.get("b2", 0.0))

    w1p = np.asarray(pol["W1"], dtype=np.float32)           # [H,36]
    b1p = _vec(pol["b1"], HIDDEN)
    w2p = _vec(pol["W2"], HIDDEN)
    b2p = float(pol.get("b2", 0.0))

    return {
        "headW": _vec(v["w"], STATE_DIM),
        "headB": np.array([float(v.get("bias", 0.0))], dtype=np.float32),
        # 存成 [20,32] / [36,32]，便于 MatMul(X, W)
        "W1v": w1v.T.astype(np.float32),
        "b1v": b1v,
        "W2v": w2v.reshape(HIDDEN, 1),
        "b2v": np.array([b2v], dtype=np.float32),
        "W1p": w1p.T.astype(np.float32),
        "b1p": b1p,
        "W2p": w2p.reshape(HIDDEN, 1),
        "b2p": np.array([b2p], dtype=np.float32),
    }


def build_graph(weights: dict) -> onnx.ModelProto:
    def init(name: str, arr: np.ndarray) -> onnx.TensorProto:
        return numpy_helper.from_array(arr.astype(np.float32), name=name)

    in_x = helper.make_value_info("X", helper.make_tensor_type_proto(TensorProto.FLOAT, ["B", STATE_DIM]))
    in_xc = helper.make_value_info("XC", helper.make_tensor_type_proto(TensorProto.FLOAT, ["B", ACTION_DIM, STATE_DIM + ACTION_DIM]))
    in_m = helper.make_value_info("M", helper.make_tensor_type_proto(TensorProto.FLOAT, ["B", ACTION_DIM]))

    nodes = []
    initializers = [
        init("W1v", weights["W1v"]), init("b1v", weights["b1v"]),
        init("W2v", weights["W2v"]), init("b2v", weights["b2v"]),
        init("W1p", weights["W1p"]), init("b1p", weights["b1p"]),
        init("W2p", weights["W2p"]), init("b2p", weights["b2p"]),
        init("headW", weights["headW"]), init("headB", weights["headB"]),
        _const("one", [1.0]), _const("negMask", [1e9]),
        _const("rsAxes", [1]), _const("sqAxes", [2]),
    ]

    # ---- 价值头：head20 主价值 + MLP 残差，sigmoid 输出 ----
    nodes.append(helper.make_node("MatMul", ["X", "W1v"], ["hVlin"]))
    nodes.append(helper.make_node("Add", ["hVlin", "b1v"], ["hVbias"]))
    nodes.append(helper.make_node("Tanh", ["hVbias"], ["hV"]))
    nodes.append(helper.make_node("MatMul", ["hV", "W2v"], ["vdot"]))
    nodes.append(helper.make_node("Mul", ["X", "headW"], ["xHead"]))
    nodes.append(helper.make_node("ReduceSum", ["xHead", "rsAxes"], ["headSum"], keepdims=1))
    nodes.append(helper.make_node("Add", ["headSum", "headB"], ["headPlus"]))
    nodes.append(helper.make_node("Add", ["headPlus", "b2v"], ["vRes"]))
    nodes.append(helper.make_node("Add", ["vRes", "vdot"], ["vLogit"]))
    nodes.append(helper.make_node("Sigmoid", ["vLogit"], ["value"]))

    # ---- 策略头：逐动作 f||af 过 MLP，非法槽位掩码（XC 由 Node 侧拼好 [B,16,36]）----
    nodes.append(helper.make_node("MatMul", ["XC", "W1p"], ["hPlin"]))
    nodes.append(helper.make_node("Add", ["hPlin", "b1p"], ["hPbias"]))
    nodes.append(helper.make_node("Tanh", ["hPbias"], ["hP"]))
    nodes.append(helper.make_node("MatMul", ["hP", "W2p"], ["logitCol"]))
    nodes.append(helper.make_node("Add", ["logitCol", "b2p"], ["logitColB"]))
    nodes.append(helper.make_node("Squeeze", ["logitColB", "sqAxes"], ["logits"]))
    # masked = logits - (1 - M) * 1e9
    nodes.append(helper.make_node("Sub", ["one", "M"], ["oneMinusM"]))
    nodes.append(helper.make_node("Mul", ["oneMinusM", "negMask"], ["maskPenalty"]))
    nodes.append(helper.make_node("Sub", ["logits", "maskPenalty"], ["policy"]))

    out_policy = helper.make_value_info("policy", helper.make_tensor_type_proto(TensorProto.FLOAT, ["B", ACTION_DIM]))
    out_value = helper.make_value_info("value", helper.make_tensor_type_proto(TensorProto.FLOAT, ["B", 1]))

    graph = helper.make_graph(
        nodes, "v74-live-policy-value", [in_x, in_xc, in_m], [out_policy, out_value], initializer=initializers,
    )
    model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 18)])
    model.ir_version = 13  # ORT 1.24.4 最高支持 IR 13
    onnx.checker.check_model(model)
    return model


def _const(name: str, values: list) -> onnx.TensorProto:
    arr = np.asarray(values, dtype=np.int64 if isinstance(values[0], int) else np.float32)
    return numpy_helper.from_array(arr, name=name)


def main() -> int:
    ap = argparse.ArgumentParser(description="v74 JS 模型 -> ONNX 导出器")
    ap.add_argument("--model", required=True, help="v74 model.json 路径")
    ap.add_argument("--out", required=True, help="输出 ONNX 路径")
    args = ap.parse_args()

    if not os.path.exists(args.model):
        print(f"[v74-export] 模型不存在：{args.model}", file=sys.stderr)
        return 2
    with open(args.model, encoding="utf-8") as fh:
        model = json.load(fh)

    weights = load_weights(model)
    onnx_model = build_graph(weights)
    os.makedirs(os.path.dirname(args.out), exist_ok=True)
    onnx.save(onnx_model, args.out)
    print(f"[v74-export] ONNX 导出 -> {args.out}（hidden={HIDDEN}, state={STATE_DIM}, action={ACTION_DIM}）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
