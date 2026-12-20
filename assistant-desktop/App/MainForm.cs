// KAMIDAI 神代牌战 · 桌面只读助手主面板
// 布局: 顶部窗口检测/权重切换；左侧卡组解码；右侧识别帧 + 推理面板（胜率CI/后验/分布/动作/指标）。
// 合规: 本界面只展示离线捕获与公开信息推理结果；不提供任何点击/注入/自动操作游戏的入口。

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Windows.Forms;
using KamidaiAssistant.App;

namespace KamidaiAssistant.App
{
    public sealed class MainForm : Form
    {
        private readonly BridgeClient _bridge = new();
        private readonly DesktopCapture _capture = new();
        private JsonDocument? _stateDoc;
        private JsonDocument? _adviceDoc;
        private string? _lastImagePath;

        // 顶部
        private ComboBox _windowCombo = null!;
        private Button _refreshBtn = null!;
        private Button _captureBtn = null!;
        private Label _statusLabel = null!;
        private ComboBox _weightCombo = null!;
        private Label _weightInfoLabel = null!;

        // 左侧卡组
        private TextBox _deckCodeBox = null!;
        private Button _decodeBtn = null!;
        private Button _sampleDeckBtn = null!;
        private Label _deckMetaLabel = null!;
        private ListView _cardListView = null!;
        private Label _curveLabel = null!;
        private TextBox _reportBox = null!;

        // 右侧识别
        private PictureBox _framePicture = null!;
        private Label _recLabel = null!;
        private Label _fieldLabel = null!;
        private TextBox _warnBox = null!;
        private ListView _boardListView = null!;

        // 推理页
        private Label _winSelfLabel = null!;
        private Label _winOppLabel = null!;
        private Label _ciLabel = null!;
        private Label _entropyLabel = null!;
        private ListView _postList = null!;
        private ListView _distListView = null!;
        private ListView _deckListView = null!;
        private ListView _actListView = null!;
        private ListView _candListView = null!;
        private TextBox _unsupportedBox = null!;
        private Label _metricLabel = null!;
        private Label _probesLabel = null!;
        private Panel _top = null!;
        private SplitContainer _split = null!;
        private Label _compliance = null!;
        private const int HeaderH = 56;
        private const int FooterH = 24;

        public MainForm()
        {
            Text = "KAMIDAI 桌面助手 · 只读练习/复盘面板";
            Width = 1500;
            Height = 960;
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(28, 30, 40);
            ForeColor = Color.FromArgb(228, 230, 238);
            Font = new Font("Segoe UI", 9F);

            BuildLayout();
            LoadWeights();
            RefreshWindows();
            Load += (s, e) => LoadDemo();
        }

        // 启动载入演示：确保合成帧 → 识别样例 → 推理；左侧用本地卡池回环卡组解码。
        private void LoadDemo()
        {
            try
            {
                EnsureDemoFrame();
                var frame = Path.Combine(_bridge.Root, "assistant-desktop", "tests", "frames", "aggro.png");
                if (File.Exists(frame)) RecognizePath(frame);

                // 本地卡池前 30 张编码为卡组代码，再解码回环，保证演示卡表来自本地卡池
                var sample = _bridge.Call("sampleCards");
                var encoded = _bridge.Call("encodeDeck", new { hero = "warrior", cards = sample.RootElement.GetProperty("cards").EnumerateArray().Select(x => x.GetString()).ToArray() });
                _deckCodeBox.Text = encoded.RootElement.GetProperty("deck").GetProperty("code").GetString() ?? "";
                DecodeDeck();
            }
            catch (Exception e)
            {
                _recLabel.Text = "演示载入: " + e.Message;
            }
        }

        private void EnsureDemoFrame()
        {
            var framesDir = Path.Combine(_bridge.Root, "assistant-desktop", "tests", "frames");
            if (File.Exists(Path.Combine(framesDir, "aggro.png"))) return;
            string py = Environment.GetEnvironmentVariable("KAMIDAI_PYTHON") ??
                "C:\\Users\\Admir\\AppData\\Local\\Programs\\Python\\Python312\\python.exe";
            string synth = Path.Combine(_bridge.Root, "assistant-desktop", "recognition", "synth_frames.py");
            var psi = new ProcessStartInfo
            {
                FileName = py,
                Arguments = $"\"{synth}\" --out \"{framesDir}\"",
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                UseShellExecute = false,
                CreateNoWindow = true,
            };
            using var p = Process.Start(psi);
            p?.WaitForExit(8000);
        }

        // ---------- 布局 ----------
        private void BuildLayout()
        {
            _top = new Panel { Dock = DockStyle.None, Height = HeaderH, BackColor = Color.FromArgb(38, 41, 54) };
            var top = _top;
            _split = new SplitContainer { Dock = DockStyle.None, Orientation = Orientation.Vertical, SplitterDistance = 380 };
            var split = _split;

            // 顶部控件
            _statusLabel = new Label { Text = "窗口检测：", AutoSize = true, Location = new Point(12, 18), ForeColor = Color.FromArgb(180, 200, 255) };
            _windowCombo = new ComboBox { Location = new Point(110, 14), Width = 360, DropDownStyle = ComboBoxStyle.DropDownList, BackColor = Color.FromArgb(48, 51, 66), ForeColor = Color.White };
            _refreshBtn = new Button { Text = "刷新进程", Location = new Point(480, 12), Width = 80, BackColor = Color.FromArgb(60, 64, 82), ForeColor = Color.White, FlatStyle = FlatStyle.Flat };
            _captureBtn = new Button { Text = "捕获窗口", Location = new Point(566, 12), Width = 90, BackColor = Color.FromArgb(70, 96, 140), ForeColor = Color.White, FlatStyle = FlatStyle.Flat };
            _weightCombo = new ComboBox { Location = new Point(680, 14), Width = 260, DropDownStyle = ComboBoxStyle.DropDownList, BackColor = Color.FromArgb(48, 51, 66), ForeColor = Color.White };
            _weightInfoLabel = new Label { Text = "权重：未加载", AutoSize = true, Location = new Point(956, 18), ForeColor = Color.FromArgb(180, 220, 180) };
            top.Controls.AddRange(new Control[] { _statusLabel, _windowCombo, _refreshBtn, _captureBtn, _weightCombo, _weightInfoLabel });

            _refreshBtn.Click += (s, e) => RefreshWindows();
            _captureBtn.Click += (s, e) => CaptureSelectedWindow();
            _weightCombo.SelectedIndexChanged += (s, e) => OnWeightSelected();

            // 左侧卡组面板
            var left = new Panel { Dock = DockStyle.Fill, BackColor = Color.FromArgb(32, 34, 46) };
            var deckGroup = new GroupBox { Text = "卡组代码解码", Dock = DockStyle.Top, Height = 300, ForeColor = Color.FromArgb(200, 210, 230) };
            _deckCodeBox = new TextBox { Multiline = true, ScrollBars = ScrollBars.Vertical, Location = new Point(12, 24), Width = 350, Height = 90, BackColor = Color.FromArgb(22, 24, 34), ForeColor = Color.White };
            _decodeBtn = new Button { Text = "解码分析", Location = new Point(12, 122), Width = 100, BackColor = Color.FromArgb(70, 96, 140), ForeColor = Color.White, FlatStyle = FlatStyle.Flat };
            _sampleDeckBtn = new Button { Text = "填入样例卡组", Location = new Point(120, 122), Width = 110, BackColor = Color.FromArgb(60, 64, 82), ForeColor = Color.White, FlatStyle = FlatStyle.Flat };
            _deckMetaLabel = new Label { Location = new Point(12, 152), Width = 350, Height = 34, ForeColor = Color.FromArgb(190, 220, 190) };
            _cardListView = MakeListView("费", "名称", "职业", "类型", "数量");
            _cardListView.Location = new Point(12, 190);
            _cardListView.Width = 350;
            _cardListView.Height = 96;
            _curveLabel = new Label { Location = new Point(12, 292), Width = 350, Height = 40, ForeColor = Color.FromArgb(200, 200, 220) };
            deckGroup.Controls.AddRange(new Control[] { _deckCodeBox, _decodeBtn, _sampleDeckBtn, _deckMetaLabel, _cardListView, _curveLabel });

            _reportBox = new TextBox { Multiline = true, ReadOnly = true, ScrollBars = ScrollBars.Vertical, Dock = DockStyle.Fill, BackColor = Color.FromArgb(24, 26, 36), ForeColor = Color.FromArgb(210, 214, 226) };
            left.Controls.Add(_reportBox);
            left.Controls.Add(deckGroup);

            // 右侧推理面板
            var right = new Panel { Dock = DockStyle.Fill, BackColor = Color.FromArgb(30, 32, 44) };
            var rightTop = new Panel { Dock = DockStyle.Top, Height = 300 };
            _framePicture = new PictureBox { Location = new Point(12, 12), Width = 460, Height = 276, BackColor = Color.Black, SizeMode = PictureBoxSizeMode.Zoom, BorderStyle = BorderStyle.FixedSingle };
            _recLabel = new Label { Location = new Point(486, 14), Width = 300, Height = 22, ForeColor = Color.FromArgb(190, 220, 190) };
            _fieldLabel = new Label { Location = new Point(486, 42), Width = 300, Height = 44, ForeColor = Color.FromArgb(200, 200, 220) };
            _warnBox = new TextBox { Multiline = true, ReadOnly = true, Location = new Point(486, 92), Width = 300, Height = 80, BackColor = Color.FromArgb(22, 24, 34), ForeColor = Color.FromArgb(230, 190, 190) };
            _boardListView = MakeListView("攻", "血", "关键词", "标识");
            _boardListView.Location = new Point(800, 12);
            _boardListView.Width = 380;
            _boardListView.Height = 276;
            rightTop.Controls.AddRange(new Control[] { _framePicture, _recLabel, _fieldLabel, _warnBox, _boardListView });

            var tabs = new TabControl { Dock = DockStyle.Fill };
            var tabPosterior = new TabPage("胜率 · 后验 · 分布") { BackColor = Color.FromArgb(30, 32, 44) };
            var tabActions = new TabPage("候选动作 · 威胁指标") { BackColor = Color.FromArgb(30, 32, 44) };

            // 后验页
            _winSelfLabel = new Label { Location = new Point(12, 12), Width = 300, Height = 20, ForeColor = Color.FromArgb(180, 220, 180) };
            _winOppLabel = new Label { Location = new Point(12, 34), Width = 300, Height = 20, ForeColor = Color.FromArgb(230, 180, 180) };
            _ciLabel = new Label { Location = new Point(12, 56), Width = 380, Height = 20, ForeColor = Color.FromArgb(200, 200, 220) };
            _entropyLabel = new Label { Location = new Point(12, 78), Width = 300, Height = 20, ForeColor = Color.FromArgb(200, 200, 220) };
            _postList = MakeListView("卡组", "原型", "后验概率", "已观察");
            _postList.Location = new Point(12, 104); _postList.Width = 420; _postList.Height = 180;
            _distListView = MakeListView("卡牌", "手牌概率", "牌库概率", "期望数量", "剩余");
            _distListView.Location = new Point(446, 104); _distListView.Width = 420; _distListView.Height = 180;
            _deckListView = MakeListView("费", "名称", "类型", "期望张数", "概率", "状态");
            _deckListView.Location = new Point(882, 104); _deckListView.Width = 380; _deckListView.Height = 180;
            tabPosterior.Controls.AddRange(new Control[] { _winSelfLabel, _winOppLabel, _ciLabel, _entropyLabel, _postList, _distListView, _deckListView });

            // 动作页
            _actListView = MakeListView("#", "类型", "来源", "目标", "得分", "胜率", "原因", "深度", "延迟ms");
            _actListView.Location = new Point(12, 12); _actListView.Width = 700; _actListView.Height = 170;
            _candListView = MakeListView("类型", "名称", "得分", "胜率", "深度", "延迟ms", "合法", "原因");
            _candListView.Location = new Point(12, 192); _candListView.Width = 700; _candListView.Height = 170;
            _unsupportedBox = new TextBox { Multiline = true, ReadOnly = true, Location = new Point(726, 192), Width = 540, Height = 170, BackColor = Color.FromArgb(22, 24, 34), ForeColor = Color.FromArgb(220, 200, 180) };
            _metricLabel = new Label { Location = new Point(726, 12), Width = 540, Height = 100, ForeColor = Color.FromArgb(200, 210, 230) };
            _probesLabel = new Label { Location = new Point(726, 116), Width = 540, Height = 60, ForeColor = Color.FromArgb(190, 200, 220) };
            tabActions.Controls.AddRange(new Control[] { _actListView, _candListView, _unsupportedBox, _metricLabel, _probesLabel });

            tabs.TabPages.Add(tabPosterior);
            tabs.TabPages.Add(tabActions);
            right.Controls.Add(tabs);
            right.Controls.Add(rightTop);

            split.Panel1.Controls.Add(left);
            split.Panel2.Controls.Add(right);

            _compliance = new Label { Dock = DockStyle.None, Height = FooterH, TextAlign = ContentAlignment.MiddleCenter,
                Text = "合规声明：仅本地练习/复盘分析；不用于排位；不点击、不注入、不改内存、不自动出牌；仅屏幕捕获 + 离线视觉识别。",
                BackColor = Color.FromArgb(50, 40, 44), ForeColor = Color.FromArgb(230, 200, 200) };
            Controls.Add(_top);
            Controls.Add(_split);
            Controls.Add(_compliance);
            LayoutPanels();

            _decodeBtn.Click += (s, e) => DecodeDeck();
            _sampleDeckBtn.Click += (s, e) => FillSampleDeck();
        }

        private ListView MakeListView(params string[] cols)
        {
            var lv = new ListView { View = View.Details, FullRowSelect = true, GridLines = true, BackColor = Color.FromArgb(24, 26, 36), ForeColor = Color.White, HideSelection = false };
            foreach (var c in cols) lv.Columns.Add(c, 90);
            return lv;
        }

        // ---------- 权重 ----------
        private void LoadWeights()
        {
            try
            {
                var doc = _bridge.GetWeights();
                var root = doc.RootElement;
                string current = root.GetProperty("current").GetString() ?? "";
                _weightCombo.Items.Clear();
                foreach (var w in root.GetProperty("registry").EnumerateArray())
                {
                    string id = w.GetProperty("id").GetString() ?? "";
                    string label = w.GetProperty("label").GetString() ?? id;
                    _weightCombo.Items.Add(new ComboItem(id, label));
                    if (id == current) _weightCombo.SelectedItem = _weightCombo.Items[_weightCombo.Items.Count - 1];
                }
                RefreshWeightInfo();
            }
            catch (Exception e)
            {
                _weightInfoLabel.Text = "权重加载失败: " + e.Message;
            }
        }

        private void RefreshWeightInfo()
        {
            try
            {
                var doc = _bridge.GetWeights();
                foreach (var w in doc.RootElement.GetProperty("registry").EnumerateArray())
                {
                    if (w.GetProperty("id").GetString() == ((ComboItem)_weightCombo.SelectedItem)?.Id)
                    {
                        var meta = w.GetProperty("meta");
                        _weightInfoLabel.Text = $"当前: {w.GetProperty("label").GetString()} · 版本 {meta.GetProperty("version").GetString()} · 标签 {meta.GetProperty("tag").GetString()} · 训练 {meta.GetProperty("trainedGames").GetInt32()} 局 / {meta.GetProperty("samples").GetInt32()} 样本";
                    }
                }
            }
            catch { }
        }

        private void OnWeightSelected()
        {
            var item = (ComboItem)_weightCombo.SelectedItem;
            if (item == null) return;
            try { _bridge.SelectWeight(item.Id); RefreshWeightInfo(); ReAdvice(); }
            catch (Exception e) { _weightInfoLabel.Text = "权重切换失败: " + e.Message; }
        }

        // ---------- 窗口检测 / 捕获 ----------
        private void RefreshWindows()
        {
            var wins = _capture.FindGameWindows();
            _windowCombo.Items.Clear();
            foreach (var w in wins) _windowCombo.Items.Add(new ComboItem(w.Hwnd.ToString(), w.ToString()));
            if (_windowCombo.Items.Count > 0) _windowCombo.SelectedIndex = 0;
            _statusLabel.Text = wins.Count > 0 ? $"检测到 {wins.Count} 个炉石窗口" : "未检测到炉石进程（Hearthstone / HearthstoneClient）";
        }

        private void CaptureSelectedWindow()
        {
            var item = (ComboItem)_windowCombo.SelectedItem;
            if (item == null || !IntPtr.TryParse(item.Id, out IntPtr hwnd))
            {
                MessageBox.Show("未绑定炉石窗口；请先刷新进程并选择窗口。", "提示", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }
            try
            {
                using var bmp = _capture.CaptureWindow(hwnd);
                string dir = Path.Combine(_bridge.Root, "assistant-desktop", "captures");
                Directory.CreateDirectory(dir);
                string path = Path.Combine(dir, $"capture-{DateTime.Now:yyyyMMdd-HHmmss}-{Guid.NewGuid().ToString("N")[..6]}.png");
                bmp.Save(path, System.Drawing.Imaging.ImageFormat.Png);
                _lastImagePath = path;
                RecognizePath(path);
            }
            catch (Exception e)
            {
                MessageBox.Show("窗口捕获失败: " + e.Message, "错误", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }

        // ---------- 识别 ----------
        private void RecognizePath(string imagePath)
        {
            try
            {
                _lastImagePath = imagePath;
                var doc = _bridge.Recognize(imagePath);
                _stateDoc = doc;
                RenderState(doc.RootElement);
                ReAdvice();
            }
            catch (Exception e)
            {
                _recLabel.Text = "识别失败: " + e.Message;
            }
        }

        private void ReAdvice()
        {
            if (_stateDoc == null) return;
            try
            {
                var stateJson = JsonSerializer.Serialize(_stateDoc.RootElement.GetProperty("state"));
                var doc = _bridge.Advice(stateJson);
                _adviceDoc = doc;
                RenderAdvice(doc.RootElement);
            }
            catch (Exception e)
            {
                _metricLabel.Text = "推理失败: " + e.Message;
            }
        }

        private void RenderState(JsonElement root)
        {
            var state = root.GetProperty("state");
            var opp = state.GetProperty("opponent");
            string cls = Str(opp, "heroClass") ?? "未知";
            int hp = Num(opp, "hp"), armor = Num(opp, "armor"), mana = Num(opp, "mana");
            int hand = Num(opp, "handCount"), deck = Num(opp, "deckCount");
            int secrets = opp.GetProperty("secrets").GetArrayLength();
            _recLabel.Text = $"对手: {cls} · 血 {hp} · 甲 {armor} · 费 {mana} · 手牌 {hand} · 牌库 {deck} · 奥秘 {secrets}";
            var fields = state.GetProperty("meta").GetProperty("fieldsParsed");
            var parts = new List<string>();
            foreach (var f in fields.EnumerateObject()) parts.Add($"{f.Name}={f.Value}");
            _fieldLabel.Text = "字段: " + string.Join(" · ", parts);
            var warns = root.TryGetProperty("warnings", out var w) ? w : default;
            _warnBox.Lines = warns.ValueKind == JsonValueKind.Array
                ? Array.ConvertAll(warns.EnumerateArray().ToArray(), x => x.GetString() ?? "")
                : Array.Empty<string>();

            _boardListView.Items.Clear();
            int idx = 0;
            foreach (var u in opp.GetProperty("board").EnumerateArray())
            {
                if (u.ValueKind == JsonValueKind.Null) continue;
                var kw = u.TryGetProperty("keywords", out var k) && k.ValueKind == JsonValueKind.Array
                    ? string.Join("·", k.EnumerateArray().Select(x => x.GetString() ?? "")) : "";
                _boardListView.Items.Add(new ListViewItem(new[] { Num(u, "atk").ToString(), Num(u, "hp").ToString(), kw, "#" + (++idx) }));
            }

            // 帧预览
            if (_lastImagePath != null && File.Exists(_lastImagePath))
            {
                _framePicture.Image?.Dispose();
                _framePicture.Image = Image.FromFile(_lastImagePath);
            }
        }

        // ---------- 卡组解码 ----------
        private void FillSampleDeck()
        {
            // 样例卡组代码（公开标准卡组格式；解码结果以本地卡池为准）
            _deckCodeBox.Text = "AAECAR8CrLYF/attA/2uA/quAw3g3ATB3gQKv6wD3dMD3tMD8eYDrfsDAAED3LwDq6wDk90DAA==";
        }

        private void DecodeDeck()
        {
            try
            {
                var doc = _bridge.DecodeDeck(_deckCodeBox.Text);
                if (!doc.RootElement.GetProperty("ok").GetBoolean())
                {
                    _deckMetaLabel.Text = "解码失败: " + Str(doc.RootElement, "error");
                    _cardListView.Items.Clear();
                    return;
                }
                var deck = doc.RootElement.GetProperty("deck");
                string hero = Str(deck, "heroId") ?? "未知";
                string fmt = Str(deck, "formatName") ?? Str(deck, "format") ?? "?";
                int total = Num(deck, "totalCards"), unique = Num(deck, "uniqueCards");
                double avg = Dbl(deck, "avgCost");
                var leg = deck.GetProperty("legality");
                bool legal = leg.GetProperty("ok").GetBoolean();
                _deckMetaLabel.Text = $"职业: {hero} · 格式: {fmt} · 卡牌 {total}（种类 {unique}） · 平均费 {avg:0.00} · 合法性: {(legal ? "通过" : "未通过")}";

                _cardListView.Items.Clear();
                foreach (var c in deck.GetProperty("cards").EnumerateArray())
                {
                    _cardListView.Items.Add(new ListViewItem(new[]
                    {
                        Num(c, "cost").ToString(), Str(c, "name") ?? Str(c, "cardId") ?? "",
                        Str(c, "cls") ?? "", Str(c, "type") ?? "", Num(c, "count").ToString()
                    }));
                }

                var curve = deck.GetProperty("curve");
                var curveParts = new List<string>();
                for (int i = 0; i < 11; i++) curveParts.Add($"{i}费×{curve[i].GetInt32()}");
                _curveLabel.Text = "曲线: " + string.Join("  ", curveParts);

                var report = deck.GetProperty("report");
                var rep = new List<string>();
                rep.Add("结论: " + (Str(report, "verdict") ?? ""));
                foreach (var key in new[] { "winConditions", "flaws", "combos" })
                {
                    if (report.TryGetProperty(key, out var arr) && arr.ValueKind == JsonValueKind.Array)
                        rep.Add($"{key}: " + string.Join("、", arr.EnumerateArray().Select(ItemName)));
                }
                _reportBox.Lines = rep.ToArray();
            }
            catch (Exception e)
            {
                _deckMetaLabel.Text = "解码异常: " + e.Message;
            }
        }

        // ---------- 推理渲染 ----------
        private void RenderAdvice(JsonElement root)
        {
            var wr = root.TryGetProperty("winRate", out var w) ? w : default;
            double self = wr.ValueKind != JsonValueKind.Undefined ? Num(wr, "self") : 0.5;
            double opp = wr.ValueKind != JsonValueKind.Undefined ? Num(wr, "opponent") : 0.5;
            _winSelfLabel.Text = $"我方胜率: {self * 100:0.0}%";
            _winOppLabel.Text = $"对手胜率: {opp * 100:0.0}%";
            if (wr.TryGetProperty("ci95", out var ci))
            {
                var cs = ci.GetProperty("self");
                var co = ci.GetProperty("opponent");
                _ciLabel.Text = $"95% CI 我方 [{F(cs[0].GetDouble())}, {F(cs[1].GetDouble())}] · 对手 [{F(co[0].GetDouble())}, {F(co[1].GetDouble())}]（Wilson 代理，nEff=20）";
            }

            var belief = root.TryGetProperty("belief", out var b) ? b : default;
            _entropyLabel.Text = belief.ValueKind != JsonValueKind.Undefined
                ? $"后验熵: {F(belief.TryGetProperty("entropy", out var e) ? e.GetDouble() : 0)}" : "后验: 无";

            _postList.Items.Clear();
            if (belief.TryGetProperty("deckPosteriorTopK", out var post))
                foreach (var d in post.EnumerateArray())
                {
                    _postList.Items.Add(new ListViewItem(new[]
                    {
                        Str(d, "name") ?? Str(d, "deckId") ?? "", Str(d, "archetype") ?? "",
                        F(d.TryGetProperty("probability", out var p) ? p.GetDouble() : 0),
                        (d.TryGetProperty("matched", out var matched) ? matched.GetArrayLength() : 0).ToString()
                    }));
                }

            _distListView.Items.Clear();
            if (belief.TryGetProperty("handDeckDistribution", out var dist))
                foreach (var r in dist.EnumerateArray())
                {
                    _distListView.Items.Add(new ListViewItem(new[]
                    {
                        Str(r, "name") ?? Str(r, "cardId") ?? "", F(Dbl(r, "handProb")), F(Dbl(r, "deckProb")),
                        F(Dbl(r, "expectedCount"), 2), Num(r, "copiesLeft").ToString()
                    }));
                }

            _deckListView.Items.Clear();
            if (belief.TryGetProperty("fullDeckPrediction", out var fd) && fd.TryGetProperty("cards", out var cards))
                foreach (var c in cards.EnumerateArray())
                {
                    _deckListView.Items.Add(new ListViewItem(new[]
                    {
                        Num(c, "cost").ToString(), Str(c, "name") ?? Str(c, "cardId") ?? "", Str(c, "type") ?? "",
                        F(Dbl(c, "copies"), 1), F(Dbl(c, "probability")), Str(c, "status") ?? ""
                    }));
                }

            // 候选动作
            _actListView.Items.Clear();
            if (root.TryGetProperty("actions", out var act) && act.TryGetProperty("scored", out var scored))
                foreach (var r in scored.EnumerateArray())
                {
                    var a = r.GetProperty("action");
                    _actListView.Items.Add(new ListViewItem(new[]
                    {
                        (_actListView.Items.Count + 1).ToString(), Str(a, "type") ?? "",
                        Str(a, "sourceName") ?? Str(a, "sourceId") ?? "", Str(a, "targetName") ?? Str(a, "targetId") ?? "",
                        F(Dbl(r, "score"), 3), F(Dbl(r, "winrate"), 3), Str(r, "reason") ?? "",
                        Num(r, "depth").ToString(), Num(r, "latencyMs").ToString("0")
                    }));
                }

            _candListView.Items.Clear();
            if (root.TryGetProperty("actionCandidates", out var cands))
                foreach (var c in cands.EnumerateArray())
                {
                    _candListView.Items.Add(new ListViewItem(new[]
                    {
                        Str(c, "taskType") ?? Str(c, "type") ?? "", Str(c, "label") ?? Str(c, "sourceName") ?? "",
                        Num(c, "score").ToString(), Num(c, "winrate").ToString(), Num(c, "depth").ToString(),
                        Num(c, "latencyMs").ToString("0"), c.TryGetProperty("legal", out var legalEl) && legalEl.GetBoolean() ? "是" : "否",
                        Str(c, "reason") ?? ""
                    }));
                }

            var unsup = new List<string>();
            if (root.TryGetProperty("unsupported", out var us))
                foreach (var u in us.EnumerateArray())
                    unsup.Add($"{Str(u, "type")}: {Str(u, "note")}");
            _unsupportedBox.Lines = unsup.ToArray();

            // 指标
            var m = root.TryGetProperty("metrics", out var mm) ? mm : default;
            var ll = m.TryGetProperty("lethalLine", out var l) ? l : default;
            var nt = m.TryGetProperty("opponentNextThreat", out var n) ? n : default;
            var tp = m.TryGetProperty("tempo", out var t) ? t : default;
            var ft = m.TryGetProperty("fatigue", out var f) ? f : default;
            _metricLabel.Text =
                $"斩杀线: 场面 {F(Num(ll, "boardAttack"), 1)} + 手牌 {F(Num(ll, "handFaceDamage"), 1)} = {F(Num(ll, "total"), 1)}\r\n" +
                $"下回合威胁: 场面攻 {F(Num(nt, "boardAttack"), 1)} · 法力 {Num(nt, "nextMana")} · 手牌 {Num(nt, "handCount")} · 牌库 {Num(nt, "deckCount")}\r\n" +
                $"节奏: 场面差 {Num(tp, "boardDiff")} · 手牌差 {Num(tp, "handDiff")} · 法力 {Num(tp, "mana")}\r\n" +
                $"疲劳: 我方 {Num(ft, "self")} / 对手 {Num(ft, "opponent")}";

            var probes = root.TryGetProperty("belief", out var bb) ? bb : default;
            _probesLabel.Text = "区域探针（离线像素，无 OCR）: 见识别字段；发现/锻造/回溯/换牌等挂起状态需界面标定，未触发时候选置空。";
        }

        // ---------- JSON 辅助 ----------
        private static string? Str(JsonElement el, string name) =>
            el.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;
        private static int Num(JsonElement el, string name) =>
            el.TryGetProperty(name, out var v) && v.ValueKind != JsonValueKind.Null ? (v.TryGetInt32(out var i) ? i : (int)Math.Round(v.GetDouble())) : 0;
        private static double Dbl(JsonElement el, string name) =>
            el.TryGetProperty(name, out var v) && v.ValueKind is JsonValueKind.Number ? v.GetDouble() : 0;
        private static string F(double x, int d = 3) => x.ToString("F" + d, CultureInfo.InvariantCulture);
        private static string ItemName(JsonElement x) =>
            x.TryGetProperty("name", out var n) && n.ValueKind == JsonValueKind.String ? n.GetString() ?? ""
            : x.TryGetProperty("title", out var t) && t.ValueKind == JsonValueKind.String ? t.GetString() ?? ""
            : x.ToString();

        private void LayoutPanels()
        {
            if (_split == null || _top == null || _compliance == null) return;
            _top.Bounds = new Rectangle(0, 0, ClientSize.Width, HeaderH);
            _compliance.Bounds = new Rectangle(0, ClientSize.Height - FooterH, ClientSize.Width, FooterH);
            _split.Bounds = new Rectangle(0, HeaderH, ClientSize.Width, ClientSize.Height - HeaderH - FooterH);
        }

        protected override void OnResize(EventArgs e)
        {
            base.OnResize(e);
            LayoutPanels();
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            _bridge.Dispose();
            base.OnFormClosing(e);
        }

        private sealed class ComboItem
        {
            public string Id { get; }
            public string Label { get; }
            public ComboItem(string id, string label) { Id = id; Label = label; }
            public override string ToString() => Label;
        }
    }
}
