# Fenster mit deutschem Tastaturlayout; schreibt alle 200 ms Text, Radbewegungen und Zusatztasten in eine Datei
param([string]$Datei)
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing @'
using System; using System.Runtime.InteropServices; using System.Windows.Forms;
public class Feld : TextBox {
  public string Spur = "";
  [DllImport("user32", CharSet = CharSet.Unicode)] static extern IntPtr LoadKeyboardLayout(string id, uint f);
  [DllImport("user32")] static extern IntPtr ActivateKeyboardLayout(IntPtr h, uint f);
  [DllImport("user32")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32")] public static extern bool SetForegroundWindow(IntPtr h);
  public string Deutsch() { return ActivateKeyboardLayout(LoadKeyboardLayout("00000407", 1), 0).ToString(); }
  protected override void WndProc(ref Message m) {
    if (m.Msg == 0x20A || m.Msg == 0x20E) Spur += (m.Msg == 0x20A ? "rad " : "quer ") + (short)((long)m.WParam >> 16) + ";";
    if (m.Msg == 0x20B) Spur += "taste " + ((long)m.WParam >> 16 & 3) + ";";
    if (m.Msg == 0x104 || m.Msg == 0x100) { int v = (int)m.WParam; if (v == 0x12 || v == 0x11 || v >= 0x70 && v < 0x7c || v == 0x2e) Spur += "vk " + v.ToString("x") + ";"; }
    base.WndProc(ref m);
  }
}
'@
$f = New-Object Windows.Forms.Form; $f.Text = 'Tastentest'; $f.TopMost = $true; $f.StartPosition = 'Manual'; $f.Location = '100,100'; $f.Size = '500,400'
$t = New-Object Feld; $t.Multiline = $true; $t.Dock = 'Fill'; $f.Controls.Add($t); $script:n = 0
$u = New-Object Windows.Forms.Timer; $u.Interval = 200
$u.add_Tick({ $script:n++; if ($script:n -eq 3) { [void]$t.Deutsch(); [void][Feld]::SetForegroundWindow($f.Handle); [void]$t.Focus() }; @{ text = $t.Text; log = $t.Spur; bereit = ($script:n -gt 6); fokus = $t.Focused; maus = "$([Windows.Forms.Cursor]::Position)"; vorn = ([Feld]::GetForegroundWindow() -eq $f.Handle) } | ConvertTo-Json -Compress | Set-Content -Encoding UTF8 $Datei; if ($script:n -gt 200) { $f.Close() } })
$f.add_Shown({ $f.Activate(); $u.Start() }); [Windows.Forms.Application]::Run($f)
