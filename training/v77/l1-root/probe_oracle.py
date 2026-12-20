"""HsSim oracle 桥接探测：确认 serve 协议下外部模型能否逐决策接入原生引擎。

用法: python probe_oracle.py [games] [exe]
只读探测，不写权重、不训练。
"""
import json
import os
import subprocess
import sys
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
TMP = ROOT / ".tmp"
EXE = TMP / "hssim-v74" / "HsSim.exe"


def main():
    games = int(sys.argv[1]) if len(sys.argv) > 1 else 2
    exe = sys.argv[2] if len(sys.argv) > 2 else str(EXE)
    env = {
        **os.environ,
        "DOTNET_ROOT": str(TMP / "dotnet-sdk"),
        "PATH": str(TMP / "dotnet-sdk") + ";" + os.environ.get("PATH", ""),
        "DOTNET_CLI_TELEMETRY_OPTOUT": "1",
        "DOTNET_NOLOGO": "1",
        "TEMP": str(TMP / "t"),
        "TMP": str(TMP / "t"),
    }
    proc = subprocess.Popen(
        [exe, "serve"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
        stderr=subprocess.PIPE, text=True, cwd=str(ROOT), env=env, bufsize=1,
    )

    req = {"cmd": "batch", "policy": "oracle", "games": games, "workers": 1, "startSeed": 1}
    proc.stdin.write(json.dumps(req) + "\n")
    proc.stdin.flush()

    decisions = []
    final = {}
    err = []
    done = threading.Event()

    def read_stdout():
        for line in proc.stdout:
            line = line.strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
            except Exception:
                continue
            if msg.get("phase") == "decision":
                decisions.append(msg)
                ans = {"index": 0, "decision": {"probe": True}}
                proc.stdin.write(json.dumps(ans) + "\n")
                proc.stdin.flush()
            else:
                final.update(msg)
                done.set()

    def read_stderr():
        for line in proc.stderr:
            err.append(line.strip())

    t1 = threading.Thread(target=read_stdout, daemon=True)
    t2 = threading.Thread(target=read_stderr, daemon=True)
    t1.start(); t2.start()

    t0 = time.time()
    final.setdefault("ok", None)
    while time.time() - t0 < 120:
        if done.is_set() or proc.poll() is not None:
            break
        time.sleep(0.2)

    try:
        proc.stdin.write(json.dumps({"cmd": "quit"}) + "\n")
        proc.stdin.flush()
    except Exception:
        pass

    out = {
        "exe": exe,
        "games": games,
        "decisionsSeen": len(decisions),
        "firstDecision": decisions[0] if decisions else None,
        "final": final,
        "stderrTail": err[-15:],
        "elapsedSec": round(time.time() - t0, 1),
    }
    print(json.dumps(out, ensure_ascii=False, indent=1))
    (ROOT / "training" / "v77" / "l1-root" / "probe-oracle.json").write_text(
        json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")


if __name__ == "__main__":
    main()
