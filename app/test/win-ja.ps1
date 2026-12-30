# Rückfrage des Dienstes suchen, Text prüfen, mit Ja bestätigen
param($zahl)
Add-Type -AssemblyName System.Windows.Forms, System.Drawing, UIAutomationClient, UIAutomationTypes
$b = [Windows.Forms.Screen]::PrimaryScreen.Bounds; $i = New-Object Drawing.Bitmap $b.Width, $b.Height; $g = [Drawing.Graphics]::FromImage($i); $g.CopyFromScreen(0, 0, 0, 0, $i.Size); $m = New-Object IO.MemoryStream; $i.Save($m, [Drawing.Imaging.ImageFormat]::Jpeg); "BILD frage " + [Convert]::ToBase64String($m.ToArray())
$w = [Windows.Automation.AutomationElement]::RootElement.FindFirst('Children', (New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::NameProperty, 'RemoteLink')))
if (-not $w) { throw 'Kein Fenster' }
$t = ($w.FindAll('Descendants', [Windows.Automation.Condition]::TrueCondition) | ForEach-Object { $_.Current.Name }) -join ' | '; $t
if ($t -notlike "*$zahl*") { throw 'Zahl fehlt' }
[void](New-Object -ComObject WScript.Shell).AppActivate('RemoteLink'); [Windows.Forms.SendKeys]::SendWait('{LEFT}{ENTER}')
