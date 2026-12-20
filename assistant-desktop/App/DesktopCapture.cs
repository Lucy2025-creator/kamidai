// 炉石窗口检测与客户区捕获（只读）
//
// 检测: 进程名 Hearthstone / HearthstoneClient → EnumWindows 过滤可见顶层窗口
//       （标题、句柄、PID、窗口矩形）；不附加进程、不读内存。
// 捕获: PrintWindow(PW_RENDERFULLCONTENT) 主路径；空白帧回退 BitBlt 客户区。
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Linq;
using KamidaiAssistant.App;

namespace KamidaiAssistant.App
{
    public sealed class WindowInfo
    {
        public IntPtr Hwnd { get; init; }
        public uint ProcessId { get; init; }
        public string ProcessName { get; init; } = "";
        public string Title { get; init; } = "";
        public RECT Rect { get; init; }
        public override string ToString() => $"{ProcessName} (pid={ProcessId}) 「{Title}」 hwnd={Hwnd}";
    }

    public sealed class DesktopCapture
    {
        private static readonly string[] GameProcessNames = { "Hearthstone", "HearthstoneClient" };

        public List<WindowInfo> FindGameWindows()
        {
            var pids = new HashSet<uint>();
            var procNames = new Dictionary<uint, string>();
            foreach (var name in GameProcessNames)
            {
                foreach (var p in Process.GetProcessesByName(name))
                {
                    pids.Add((uint)p.Id);
                    procNames[(uint)p.Id] = p.ProcessName;
                }
            }

            var result = new List<WindowInfo>();
            Win32.EnumWindows((hWnd, lParam) =>
            {
                if (!Win32.IsWindowVisible(hWnd)) return true;
                Win32.GetWindowThreadProcessId(hWnd, out uint pid);
                if (!pids.Contains(pid)) return true;
                if (!Win32.GetWindowRect(hWnd, out var rect)) return true;
                if (rect.Width <= 0 || rect.Height <= 0) return true;
                string title = Win32.GetTitle(hWnd);
                if (string.IsNullOrWhiteSpace(title)) return true;
                result.Add(new WindowInfo
                {
                    Hwnd = hWnd,
                    ProcessId = pid,
                    ProcessName = procNames.GetValueOrDefault(pid, "?"),
                    Title = title,
                    Rect = rect
                });
                return true;
            }, IntPtr.Zero);

            return result.OrderBy(w => w.ProcessName).ToList();
        }

        /// <summary>
        /// 截取窗口客户区。优先 PrintWindow；若输出全空白则用 BitBlt 从窗口 DC 复制客户区。
        /// </summary>
        public Bitmap CaptureWindow(IntPtr hwnd)
        {
            Win32.GetClientRect(hwnd, out var client);
            int w = Math.Max(1, client.Width);
            int h = Math.Max(1, client.Height);

            IntPtr screenDc = Win32.GetDC(IntPtr.Zero);
            IntPtr memDc = Win32.CreateCompatibleDC(screenDc);
            IntPtr hBitmap = Win32.CreateCompatibleBitmap(screenDc, w, h);
            IntPtr oldObj = Win32.SelectObject(memDc, hBitmap);

            bool printed = Win32.PrintWindow(hwnd, memDc, Win32.PW_RENDERFULLCONTENT);

            using var probe = Image.FromHbitmap(hBitmap);
            if (!printed || IsBlank(probe, w, h))
            {
                // 回退: BitBlt 客户区（窗口需可见；后台窗口由 PrintWindow 主路径覆盖）
                IntPtr winDc = Win32.GetDC(hwnd);
                Win32.BitBlt(memDc, 0, 0, w, h, winDc, 0, 0, Win32.SRCCOPY);
                Win32.ReleaseDC(hwnd, winDc);
            }

            Bitmap result = new Bitmap(probe);

            Win32.SelectObject(memDc, oldObj);
            Win32.DeleteObject(hBitmap);
            Win32.DeleteDC(memDc);
            Win32.ReleaseDC(IntPtr.Zero, screenDc);
            return result;
        }

        private static bool IsBlank(Image img, int w, int h)
        {
            using var bmp = new Bitmap(img);
            // 采样四角与中心；颜色全一致视为空白。
            var pts = new[] { (0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1), (w / 2, h / 2) };
            Color? first = null;
            foreach (var (x, y) in pts)
            {
                var c = bmp.GetPixel(Math.Max(0, Math.Min(w - 1, x)), Math.Max(0, Math.Min(h - 1, y)));
                if (first == null) first = c;
                else if (c.ToArgb() != first.Value.ToArgb()) return false;
            }
            return true;
        }
    }
}
