# Sucht die kleine Meldung des Servers und macht ein Bild vom Bildschirm
param($file)
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type 'using System; using System.Runtime.InteropServices; public class M { [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string c, string n); [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h); [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); }'
for ($i = 0; $i -lt 40; $i++) { $h = [M]::FindWindow('RemoteLinkMeldung', [NullString]::Value); if ($h -ne [IntPtr]::Zero -and [M]::IsWindowVisible($h)) { break }; Start-Sleep -Milliseconds 100 }
Start-Sleep -Milliseconds 300
$b = [Windows.Forms.Screen]::PrimaryScreen.Bounds; $i = New-Object Drawing.Bitmap $b.Width, $b.Height; $g = [Drawing.Graphics]::FromImage($i); $g.CopyFromScreen(0, 0, 0, 0, $i.Size); $i.Save($file)
if ($h -eq [IntPtr]::Zero) { 'fehlt' } elseif ([M]::GetForegroundWindow() -eq $h) { 'hat Fokus' } else { 'da' }
