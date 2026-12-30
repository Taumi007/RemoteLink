# Setup mit Oberfläche durchklicken: Seite "Funktionen", Sonos abwählen, installieren, starten
param($exe)
Add-Type -AssemblyName System.Windows.Forms, System.Drawing, UIAutomationClient, UIAutomationTypes
function Shot($n) { $b = [Windows.Forms.Screen]::PrimaryScreen.Bounds; $i = New-Object Drawing.Bitmap $b.Width, $b.Height; $g = [Drawing.Graphics]::FromImage($i); $g.CopyFromScreen(0, 0, 0, 0, $i.Size); $k = New-Object Drawing.Bitmap $i, 768, 576; $m = New-Object IO.MemoryStream; $k.Save($m, [Drawing.Imaging.ImageFormat]::Jpeg); $t = [Convert]::ToBase64String($m.ToArray()); for ($o = 0; $o -lt $t.Length; $o += 1500) { "BILD $n " + $t.Substring($o, [Math]::Min(1500, $t.Length - $o)) } }
function Find($name, $sec) {
  $end = (Get-Date).AddSeconds($sec); $c = New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::ProcessIdProperty, $p.Id)
  while ((Get-Date) -lt $end) { foreach ($w in [Windows.Automation.AutomationElement]::RootElement.FindAll('Children', $c)) { foreach ($e in $w.FindAll('Descendants', [Windows.Automation.Condition]::TrueCondition)) { if ($e.Current.Name -like $name -and $e.Current.IsEnabled -and -not $e.Current.IsOffscreen) { return $e } } }; Start-Sleep -Milliseconds 300 }
  Shot 'fehlt'; throw "Nicht gefunden: $name"
}
$p = Start-Process $exe -PassThru
$s = Find 'Ton auf Sonos*' 60; Shot 'funktionen'
$s.GetCurrentPattern([Windows.Automation.TogglePattern]::Pattern).Toggle()
(Find 'Installieren' 10).GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
$f = Find 'Fertig*stellen' 120; Shot 'fertig'
$f.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
"Setup durchgeklickt"
