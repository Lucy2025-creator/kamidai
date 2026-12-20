// Node 桥接客户端（持久子进程，stdin/stdout 行分隔 JSON-RPC）
// 桥接复用既有管线: assistant/lib/weights.mjs、assistant/lib/action-space.mjs、
// training/v73/sidecar/sidecar.mjs、src/v5/deck-code.js；识别走离线 Python 识别器。
// 本类只做本地子进程通信，不联网、不注入游戏。

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace KamidaiAssistant.App
{
    public sealed class BridgeClient : IDisposable
    {
        private readonly string _root;
        private Process? _proc;
        private readonly Dictionary<string, TaskCompletionSource<JsonDocument>> _pending = new();
        private int _nextId;
        private readonly object _lock = new();
        private bool _disposed;

        public string Root => _root;

        public BridgeClient()
        {
            _root = DetectRoot();
        }

        private static string DetectRoot()
        {
            var env = Environment.GetEnvironmentVariable("KAMIDAI_ROOT");
            if (!string.IsNullOrWhiteSpace(env) && Directory.Exists(env)) return env;
            var dir = new DirectoryInfo(AppContext.BaseDirectory);
            while (dir != null)
            {
                if (File.Exists(Path.Combine(dir.FullName, "package.json")) &&
                    Directory.Exists(Path.Combine(dir.FullName, "src", "v5")))
                    return dir.FullName;
                dir = dir.Parent;
            }
            return AppContext.BaseDirectory;
        }

        private void EnsureStarted()
        {
            lock (_lock)
            {
                if (_proc != null && !_proc.HasExited) return;
                _pending.Clear();

                string node = Environment.GetEnvironmentVariable("KAMIDAI_NODE") ?? "";
                if (string.IsNullOrWhiteSpace(node))
                {
                    var candidate = @"C:\Users\Admir\AppData\Local\Doubao\User Data\sandbox_runtime\bases\443d029cf52a32ab98529bf54f395ce1\node\node.exe";
                    node = File.Exists(candidate) ? candidate : "node";
                }

                string bridge = Path.Combine(_root, "assistant-desktop", "bridge", "main.mjs");
                var psi = new ProcessStartInfo
                {
                    FileName = node,
                    Arguments = "\"" + bridge + "\"",
                    WorkingDirectory = _root,
                    RedirectStandardInput = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    StandardOutputEncoding = Encoding.UTF8,
                    StandardErrorEncoding = Encoding.UTF8,
                };
                psi.Environment["KAMIDAI_ROOT"] = _root;
                psi.Environment["TEMP"] = Path.Combine(_root, ".tmp");
                psi.Environment["TMP"] = Path.Combine(_root, ".tmp");

                _proc = new Process { StartInfo = psi, EnableRaisingEvents = true };
                _proc.OutputDataReceived += OnOutput;
                _proc.ErrorDataReceived += (s, e) => { if (!string.IsNullOrEmpty(e.Data)) Console.Error.WriteLine("[bridge] " + e.Data); };
                _proc.Start();
                _proc.BeginOutputReadLine();
            }
        }

        private void OnOutput(object sender, DataReceivedEventArgs e)
        {
            if (string.IsNullOrWhiteSpace(e.Data)) return;
            JsonDocument? doc = null;
            try { doc = JsonDocument.Parse(e.Data); } catch { return; }
            using (doc)
            {
                string id = doc.RootElement.GetProperty("id").GetString() ?? "";
                if (!_pending.TryGetValue(id, out var tcs)) return;
                _pending.Remove(id);
                // 重新解析一份交给等待方（doc 已释放）
                JsonDocument result;
                try { result = JsonDocument.Parse(e.Data); } catch { return; }
                tcs.SetResult(result);
            }
        }

        public JsonDocument Call(string cmd, object? payload = null, int timeoutMs = 15000) // public
        {
            EnsureStarted();
            string id = Interlocked.Increment(ref _nextId).ToString();
            var tcs = new TaskCompletionSource<JsonDocument>();
            lock (_lock) _pending[id] = tcs;

            var req = new Dictionary<string, object?> { ["id"] = id, ["cmd"] = cmd, ["payload"] = payload };
            string line = JsonSerializer.Serialize(req);
            _proc!.StandardInput.WriteLine(line);
            _proc!.StandardInput.Flush();

            if (!tcs.Task.Wait(timeoutMs))
                throw new TimeoutException($"桥接命令超时: {cmd}");
            var doc = tcs.Task.Result;
            if (doc.RootElement.TryGetProperty("ok", out var okEl) && !okEl.GetBoolean())
            {
                string err = doc.RootElement.TryGetProperty("error", out var eEl) ? eEl.GetString() ?? "bridge-error" : "bridge-error";
                throw new Exception($"桥接错误[{cmd}]: {err}");
            }
            if (!doc.RootElement.TryGetProperty("result", out var resultEl))
                throw new Exception($"桥接响应缺少 result[{cmd}]");
            return JsonDocument.Parse(resultEl.GetRawText());
        }

        // ---- 语义化封装 ----
        public JsonDocument GetWeights() => Call("weights");
        public JsonDocument SelectWeight(string id) => Call("weightsSelect", new { id });
        public JsonDocument DecodeDeck(string text) => Call("decodeDeck", new { text });
        public JsonDocument Recognize(string imagePath) => Call("recognize", new { imagePath });
        public JsonDocument Advice(string stateJson) => Call("advice", new { stateJson });

        public void Dispose()
        {
            if (_disposed) return;
            _disposed = true;
            try { _proc?.StandardInput.Close(); } catch { }
            try { if (_proc != null && !_proc.HasExited) _proc.Kill(); } catch { }
            _proc?.Dispose();
        }
    }
}
