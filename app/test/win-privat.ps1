# Zustand des schwarzen Fensters als JSON; bewegt dabei die Maus wie eine Fernsteuerung
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System; using System.Runtime.InteropServices; using System.Text;
public static class W {
  [StructLayout(LayoutKind.Sequential)] public struct R { public int L, T, Rr, B; }
  [StructLayout(LayoutKind.Sequential)] public struct P { public int X, Y; }
  [DllImport("user32", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string c, string t);
  [DllImport("user32")] public static extern bool GetWindowDisplayAffinity(IntPtr h, out uint a);
  [DllImport("user32")] public static extern bool GetWindowRect(IntPtr h, out R r);
  [DllImport("user32")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32")] public static extern IntPtr WindowFromPoint(P p);
  [DllImport("user32")] public static extern bool GetCursorPos(out P p);
  [DllImport("user32")] public static extern void mouse_event(uint f, int x, int y, uint d, UIntPtr e);
  [DllImport("user32")] public static extern int GetSystemMetrics(int i);
  [DllImport("user32")] public static extern bool GetWindowBand(IntPtr h, out uint b);
  [DllImport("user32")] public static extern IntPtr GetWindow(IntPtr h, uint c);
  [DllImport("user32", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder b, int n);
  [DllImport("dwmapi")] public static extern int DwmGetWindowAttribute(IntPtr h, int a, out int v, int n);
  [DllImport("user32")] public static extern void keybd_event(byte k, byte s, uint f, UIntPtr e);
  [DllImport("user32")] public static extern IntPtr GetForegroundWindow();
  public static string Klasse(IntPtr h) { var b = new StringBuilder(200); GetClassName(h, b, 200); uint z; GetWindowBand(h, out z); return b + ":" + z; }
  public static string Darueber(IntPtr h) { string s = ""; for (h = GetWindow(h, 3); h != IntPtr.Zero; h = GetWindow(h, 3)) { int c = 0; R r; DwmGetWindowAttribute(h, 14, out c, 4); GetWindowRect(h, out r); if (IsWindowVisible(h) && c == 0 && r.Rr > r.L && r.B > r.T) s += Klasse(h) + " "; } return s; }
  [DllImport("user32", SetLastError = true)] public static extern IntPtr OpenInputDesktop(uint f, bool i, uint a);
  [DllImport("user32", CharSet = CharSet.Unicode)] public static extern bool GetUserObjectInformation(IntPtr h, int i, StringBuilder b, int n, out int l);
}
'@
$h = [W]::FindWindow('RemoteLinkAusblenden', $null); $a = [uint32]0; $r = New-Object W+R; if ($h -ne 0) { [void][W]::GetWindowDisplayAffinity($h, [ref]$a); [void][W]::GetWindowRect($h, [ref]$r) }
$d = [W]::OpenInputDesktop(0, $false, 1); $n = New-Object Text.StringBuilder 100; $l = 0; if ($d -ne 0) { [void][W]::GetUserObjectInformation($d, 2, $n, 200, [ref]$l) }
$p = New-Object W+P; $q = New-Object W+P; [void][W]::GetCursorPos([ref]$p); $dx = 40; if ($p.X -gt 200) { $dx = -40 }; [W]::mouse_event(1, $dx, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 200; [void][W]::GetCursorPos([ref]$q)
$sum = -1; try { $i = New-Object Drawing.Bitmap 400, 300; $g = [Drawing.Graphics]::FromImage($i); $g.CopyFromScreen(0, 0, 0, 0, $i.Size); $sum = 0; for ($x = 0; $x -lt 400; $x += 10) { for ($y = 0; $y -lt 300; $y += 10) { $c = $i.GetPixel($x, $y); $sum += $c.R + $c.G + $c.B } } } catch {}
$ueber = ''; $start = ''; $band = [uint32]0; if ($h -ne 0) { [void][W]::GetWindowBand($h, [ref]$band); [W]::keybd_event(0x5B, 0, 0, [UIntPtr]::Zero); [W]::keybd_event(0x5B, 0, 2, [UIntPtr]::Zero); Start-Sleep -Milliseconds 1800; $start = [W]::Klasse([W]::GetForegroundWindow()); $ueber = [W]::Darueber($h); [W]::keybd_event(0x1B, 0, 0, [UIntPtr]::Zero); [W]::keybd_event(0x1B, 0, 2, [UIntPtr]::Zero); Start-Sleep -Milliseconds 500 }
$m = New-Object W+P; $m.X = 200; $m.Y = 200
@{ ebene = $band; startmenue = $start; darueber = $ueber; da = ($h -ne 0); sichtbar = [W]::IsWindowVisible($h); schutz = $a; breite = $r.Rr - $r.L; hoehe = $r.B - $r.T; soll = "$([W]::GetSystemMetrics(78))x$([W]::GetSystemMetrics(79))"; durch = ([W]::WindowFromPoint($m) -ne $h); maus = [Math]::Abs($q.X - $p.X); hell = $sum; desktop = $n.ToString() } | ConvertTo-Json -Compress
