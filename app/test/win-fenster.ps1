# Titel aller sichtbaren Fenster, dazu ein Bild des Bildschirms
param([string]$bild)
Add-Type -ReferencedAssemblies System.Drawing,System.Windows.Forms -TypeDefinition @'
using System; using System.Text; using System.Runtime.InteropServices; using System.Collections.Generic;
public class F { delegate bool E(IntPtr h, IntPtr l); [DllImport("user32.dll")] static extern bool EnumWindows(E e, IntPtr l); [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h); [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
public static string[] All() { var r = new List<string>(); EnumWindows((h, l) => { var s = new StringBuilder(200); if (IsWindowVisible(h) && GetWindowText(h, s, 200) > 0) r.Add(s.ToString()); return true; }, IntPtr.Zero); return r.ToArray(); } }
'@
[Console]::OutputEncoding = [Text.Encoding]::UTF8
[F]::All()
if ($bild) { Add-Type -AssemblyName System.Drawing, System.Windows.Forms; $b = [Windows.Forms.Screen]::PrimaryScreen.Bounds; $i = New-Object Drawing.Bitmap $b.Width, $b.Height; $g = [Drawing.Graphics]::FromImage($i); $g.CopyFromScreen(0, 0, 0, 0, $i.Size); $i.Save($bild) }
