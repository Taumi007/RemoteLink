# Spielt 90 Sekunden lang einen Ton mit Pegel 0,5, als Ersatz für ein Spiel
$n = 48000; $m = New-Object IO.MemoryStream; $w = New-Object IO.BinaryWriter $m; $a = [Text.Encoding]::ASCII
$w.Write($a.GetBytes('RIFF')); $w.Write([int](36 + $n * 2)); $w.Write($a.GetBytes('WAVEfmt ')); $w.Write([int]16); $w.Write([int16]1); $w.Write([int16]1); $w.Write([int]48000); $w.Write([int]96000); $w.Write([int16]2); $w.Write([int16]16); $w.Write($a.GetBytes('data')); $w.Write([int]($n * 2))
for ($i = 0; $i -lt $n; $i++) { $w.Write([int16](16000 * [Math]::Sin($i * 2 * [Math]::PI * 440 / 48000))) }
$m.Position = 0; $p = New-Object Media.SoundPlayer $m; $p.Load(); $p.PlayLooping(); "laeuft $PID $((Get-Date).ToUniversalTime().ToString("HH:mm:ss.fff"))" | Set-Content -Encoding ascii laeuft.txt; Start-Sleep 90
