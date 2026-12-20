// KAMIDAI 神代牌战 · 桌面只读助手入口
// 构建: dotnet publish -c Release -p:NuGetAudit=false
// 运行: KamidaiAssistant.exe [--shot <png>] [--capture <png>]
//   默认       启动图形面板（窗口检测 → 捕获 → 识别 → 推理）
//   --shot     离屏渲染主面板到 PNG（文档截图证据），不进入消息循环
//   --capture  枚举炉石窗口 → PrintWindow/BitBlt 捕获首窗并落盘 PNG + 同名 JSON，退出
// 合规: 只读练习/复盘；不点击、不注入、不改内存、不自动操作游戏。

using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Windows.Forms;
using KamidaiAssistant.App;

namespace KamidaiAssistant
{
    internal static class Program
    {
        [STAThread]
        private static int Main(string[] args)
        {
            AppDomain.CurrentDomain.UnhandledException += (s, e) =>
            {
                try { Console.Error.WriteLine("[assistant-desktop] 未处理异常: " + e.ExceptionObject); } catch { }
            };

            string shotPath = Arg(args, "--shot");
            string capturePath = Arg(args, "--capture");

            if (capturePath != null)
            {
                return RunCapture(capturePath);
            }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            var form = new MainForm();
            if (shotPath != null)
            {
                // 离屏渲染：Show 后 DrawToBitmap，再退出；不进入消息循环。
                form.Show();
                form.Refresh();
                using (var bmp = new Bitmap(form.Width, form.Height))
                {
                    form.DrawToBitmap(bmp, new Rectangle(0, 0, form.Width, form.Height));
                    Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(shotPath))!);
                    bmp.Save(shotPath, ImageFormat.Png);
                }
                form.Close();
                Console.WriteLine("[assistant-desktop] 面板截图已保存: " + shotPath);
                return 0;
            }

            Application.Run(form);
            return 0;
        }

        private static int RunCapture(string outPath)
        {
            var finder = new DesktopCapture();
            var windows = finder.FindGameWindows();
            if (windows.Count == 0)
            {
                Console.Error.WriteLine("[assistant-desktop] 未检测到 Hearthstone.exe / HearthstoneClient.exe 窗口。");
                Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(outPath))!);
                File.WriteAllText(Path.ChangeExtension(outPath, ".json"),
                    "{\"found\":false,\"note\":\"未检测到炉石客户端窗口；测试集改用合成/公开素材帧。\"}");
                return 2;
            }

            var win = windows[0];
            using var bmp = finder.CaptureWindow(win.Hwnd);
            Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(outPath))!);
            bmp.Save(outPath, ImageFormat.Png);
            var meta = new
            {
                found = true,
                processId = win.ProcessId,
                processName = win.ProcessName,
                windowTitle = win.Title,
                windowHandle = win.Hwnd.ToString(),
                clientSize = new { w = bmp.Width, h = bmp.Height },
                savedImage = outPath,
                method = "PrintWindow(PW_RENDERFULLCONTENT) + BitBlt client-area fallback",
                compliance = "只读屏幕捕获；不点击/注入/改内存/自动出牌。"
            };
            File.WriteAllText(Path.ChangeExtension(outPath, ".json"),
                System.Text.Json.JsonSerializer.Serialize(meta, new System.Text.Json.JsonSerializerOptions { WriteIndented = true }));
            Console.WriteLine($"[assistant-desktop] 已捕获窗口 pid={win.ProcessId} title=\"{win.Title}\" → {outPath}");
            return 0;
        }

        private static string? Arg(string[] args, string name)
        {
            for (int i = 0; i < args.Length - 1; i++)
                if (args[i] == name) return args[i + 1];
            return null;
        }
    }
}
