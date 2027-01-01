# Spielt ton.wav drei Minuten lang in Schleife. Erst wenn der Ton läuft, entsteht ton.laeuft.
$p = New-Object Media.SoundPlayer (Resolve-Path ton.wav).Path; $p.Load(); $p.PlayLooping(); Set-Content ton.laeuft 1; Start-Sleep 180
