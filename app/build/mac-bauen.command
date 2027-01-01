#!/bin/bash
# RemoteLink veröffentlichen: holt den neuesten Stand, baut und prüft die Mac-App auf diesem Mac. Gleichzeitig baut
# GitHub den Windows-Teil, wartet auf die Mac-App, unterschreibt alles und veröffentlicht es.
# Braucht nur die Xcode-Befehlszeilentools; Node.js und gh holt es sich selbst in seinen eigenen Ordner.
# Mit "nur-bauen" als Angabe wird nichts hochgeladen. (Muss mit der alten bash 3.2 vom Mac laufen.)
set -euo pipefail
REPO=Taumi007/RemoteLink
NODE=22.24.0
NODE_ARM=3c50870c74752340f1413be9b5005f1b1d71dbbe8e1a890a9425568614a75b5b
NODE_X64=c31d8e8e0312aa534472f9bbc08745cc00df11ec32038a29a52c34a486478741
B="$HOME/Library/Application Support/RemoteLink-Bau"; Q="$B/quelle"; LOG="$B/bau.log"; ENTWURF=""; LAUF=""; APP=""
sag() { printf '\n\033[1m%s\033[0m\n' "$*"; }
halt() { printf '\n\033[31m%s\033[0m\n' "$*"; exit 1; }
ende() {
  c=$?; trap - EXIT
  [ -n "$APP" ] && kill "$APP" 2>/dev/null
  rm -rf "$B/probe"
  if [ $c -ne 0 ]; then
    [ -n "$LAUF" ] && gh run cancel "$LAUF" --repo $REPO >/dev/null 2>&1
    [ -n "$ENTWURF" ] && gh release delete "$ENTWURF" --repo $REPO --yes >/dev/null 2>&1
    printf '\nNicht veröffentlicht. Einzelheiten stehen in:\n%s\n' "$LOG"
  fi
  [ -t 0 ] && { printf '\nFenster schließen mit der Eingabetaste. '; read -r _; }
  exit $c
}
trap ende EXIT
trap 'exit 130' INT TERM HUP
still() { "$@" >> "$LOG" 2>&1 || { tail -n 15 "$LOG"; halt "Fehlgeschlagen: $*"; }; }
summe() { shasum -a 256 "$1" | cut -d' ' -f1; }

mkdir -p "$B"
if ! xcode-select -p >/dev/null 2>&1; then
  xcode-select --install >/dev/null 2>&1 || true
  halt "Es fehlen noch die Xcode-Befehlszeilentools. Bitte im Fenster auf Installieren klicken und danach dieses Programm noch einmal starten."
fi

# Neuesten Stand holen und mit der dortigen Fassung dieses Programms weitermachen
if [ -z "${RL_NEU:-}" ]; then
  : > "$LOG"
  sag "1/5  Neuesten Stand holen"
  [ -d "$Q/.git" ] || { rm -rf "$Q"; still git clone --quiet "https://github.com/$REPO.git" "$Q"; }
  still git -C "$Q" fetch --quiet origin main
  still git -C "$Q" checkout --quiet --force --detach FETCH_HEAD
  trap - EXIT
  RL_NEU=1 exec /bin/bash "$Q/app/build/mac-bauen.command" "$@"
fi
COMMIT=$(git -C "$Q" rev-parse HEAD)
git -C "$Q" log -1 --format='     %s (%h)'

# Werkzeuge
if [ "$(uname -m)" = arm64 ]; then A=arm64; NS=$NODE_ARM; GA=arm64; else A=x64; NS=$NODE_X64; GA=amd64; fi
N="$B/node-v$NODE-darwin-$A"
if [ ! -x "$N/bin/node" ]; then
  echo "     Node.js $NODE wird geladen"
  still curl -fsSL -o "$B/node.tgz" "https://nodejs.org/dist/v$NODE/node-v$NODE-darwin-$A.tar.gz"
  [ "$(summe "$B/node.tgz")" = "$NS" ] || halt "Node.js ist beschädigt angekommen. Bitte noch einmal starten."
  still tar -xzf "$B/node.tgz" -C "$B"; rm -f "$B/node.tgz"
fi
export PATH="$N/bin:$B/bin:$PATH"
if ! command -v gh >/dev/null 2>&1; then
  echo "     GitHub-Programm wird geladen"
  T=$(curl -fsSI -o /dev/null -w '%{redirect_url}' https://github.com/cli/cli/releases/latest); T=${T##*/v}
  case "$T" in [0-9]*.[0-9]*) ;; *) halt "Das GitHub-Programm ist gerade nicht abrufbar. Bitte später noch einmal.";; esac
  G="gh_${T}_macOS_$GA"
  still curl -fsSL -o "$B/gh.zip" "https://github.com/cli/cli/releases/download/v$T/$G.zip"
  still curl -fsSL -o "$B/gh.txt" "https://github.com/cli/cli/releases/download/v$T/gh_${T}_checksums.txt"
  grep -q "^$(summe "$B/gh.zip")  $G.zip\$" "$B/gh.txt" || halt "Das GitHub-Programm ist beschädigt angekommen. Bitte noch einmal starten."
  rm -rf "$B/gh"; still ditto -xk "$B/gh.zip" "$B/gh"; mkdir -p "$B/bin"; cp "$B/gh/$G/bin/gh" "$B/bin/gh"; rm -rf "$B/gh" "$B/gh.zip" "$B/gh.txt"
fi
if [ "${1:-}" != nur-bauen ]; then
  if ! gh auth status --hostname github.com >/dev/null 2>&1; then
    sag "Einmal bei GitHub anmelden: Code kopieren, Eingabetaste drücken, im Browser einfügen"
    gh auth login --hostname github.com --git-protocol https --web || halt "Die Anmeldung hat nicht geklappt."
  fi
  [ "$(gh api repos/$REPO --jq .permissions.push 2>/dev/null)" = true ] || halt "Das angemeldete GitHub-Konto darf bei $REPO nichts veröffentlichen. Anderes Konto: gh auth login"
fi

# Versionsnummer: dieselbe Regel wie in .github/workflows/release.yml
WILL=$(node -p "require('$Q/app/package.json').version")
LETZTE=$(git ls-remote --tags "https://github.com/$REPO.git" | sed -n -E 's|.*refs/tags/v([0-9]+\.[0-9]+\.[0-9]+)$|\1|p' | sort -V | tail -n 1)
V=$WILL
if [ -n "$LETZTE" ] && [ "$(printf '%s\n' "$WILL" "$LETZTE" | sort -V | tail -n 1)" = "$LETZTE" ]; then
  V="${LETZTE%.*}.$(( ${LETZTE##*.} + 1 ))"
  if [ "${1:-}" != nur-bauen ]; then
    STAND=$(git ls-remote "https://github.com/$REPO.git" "refs/tags/v$LETZTE" | cut -f1)
    [ "$STAND" = "$COMMIT" ] && { sag "Version $LETZTE ist schon veröffentlicht, es gibt nichts Neues."; exit 0; }
    printf '\nVersion %s ist schon veröffentlicht. Den neuen Stand als %s veröffentlichen? (j/n) ' "$LETZTE" "$V"
    read -r J || J=n; case "$J" in j|J|ja|Ja) ;; *) sag "Gut, nichts veröffentlicht."; exit 0;; esac
  fi
fi
BETA=$(node -p "require('$Q/app/package.json').beta === true ? ' (Beta)' : ''")

laeufe() { gh api "repos/$REPO/actions/workflows/release.yml/runs?event=workflow_dispatch&per_page=1" --jq '.workflow_runs[0].id // 0'; }
stand() { gh api "repos/$REPO/actions/runs/$LAUF" --jq '"\(.status) \(.conclusion)"' 2>/dev/null || true; }
if [ "${1:-}" != nur-bauen ]; then
  sag "2/5  GitHub baut ab jetzt nebenher den Windows-Teil"
  MAC="mac-teil-$(date +%Y%m%d%H%M%S)"; VORHER=$(laeufe) || halt "GitHub antwortet gerade nicht. Bitte noch einmal starten."
  still gh workflow run release.yml --repo $REPO --ref main -f mac="$MAC" -f commit="$COMMIT" -f version="$V"
  L=$VORHER; i=0
  while [ "$L" = "$VORHER" ]; do
    i=$((i + 1)); [ $i -le 30 ] || halt "GitHub hat den Lauf nicht gestartet."
    sleep 4; L=$(laeufe 2>/dev/null) || L=$VORHER
  done
  LAUF=$L; echo "     https://github.com/$REPO/actions/runs/$LAUF"
fi

sag "3/5  RemoteLink $V$BETA für den Mac bauen und prüfen, das dauert ein paar Minuten"
cd "$Q/app"; rm -rf "$Q/dist"
still npm ci --no-audit --no-fund
still npm version "$V" --no-git-tag-version --allow-same-version
still npm run dist:mac
D="$Q/dist"; Z1="RemoteLink-Mac-$V-arm64.zip"; Z2="RemoteLink-Mac-$V-x64.zip"
[ -f "$D/$Z1" ] && [ -f "$D/$Z2" ] || halt "Es fehlt eine der beiden Mac-Dateien."
echo "     gebaut, jetzt wird geprüft"
still npm test
for a in arm64 x64; do
  mkdir -p "$B/probe/$a"; still ditto -xk "$D/RemoteLink-Mac-$V-$a.zip" "$B/probe/$a"
  still codesign --verify --deep --strict "$B/probe/$a/RemoteLink.app"
done
mkdir -p "$B/probe/daten"; echo '{"settings":{"updates":"off","startHidden":true},"connections":[]}' > "$B/probe/daten/remotelink.json"
REMOTELINK_PROBE=1 REMOTELINK_DATA="$B/probe/daten" "$B/probe/$A/RemoteLink.app/Contents/MacOS/RemoteLink" >> "$LOG" 2>&1 & APP=$!
sleep 12; kill -0 $APP 2>/dev/null || { APP=""; halt "Die gebaute App startet nicht."; }
kill $APP; wait $APP 2>/dev/null || true; APP=""
# Selbst-Update: eine alte Fassung im Bauordner muss sich auf die letzte Veröffentlichung bringen (die installierte App bleibt unberührt)
NORMAL=$(curl -fsSI -o /dev/null -w '%{redirect_url}' "https://github.com/$REPO/releases/latest") || NORMAL=""; NORMAL=${NORMAL##*/v}
case "$NORMAL" in [0-9]*.[0-9]*.[0-9]*) ;; *) NORMAL="";; esac
if [ -n "$NORMAL" ]; then
  echo "     Selbst-Update wird geprüft, das kann zwei Minuten dauern"
  U="$B/probe/alt/RemoteLink.app"; mkdir -p "$B/probe/alt" "$B/probe/daten2"
  still npx electron-builder --mac dir "--$A" --publish never -c.extraMetadata.version=0.9.0 "-c.directories.output=$B/probe/bau"
  still ditto "$(find "$B/probe/bau" -maxdepth 2 -name RemoteLink.app -type d | head -n 1)" "$U"
  echo '{"settings":{"updates":"auto","startHidden":true},"connections":[]}' > "$B/probe/daten2/remotelink.json"
  fassung() { plutil -extract CFBundleShortVersionString raw "$U/Contents/Info.plist" 2>/dev/null || true; }
  REMOTELINK_PROBE=1 REMOTELINK_DATA="$B/probe/daten2" "$U/Contents/MacOS/RemoteLink" >> "$LOG" 2>&1 & APP=$!
  i=0; while [ $i -lt 75 ] && kill -0 $APP 2>/dev/null; do i=$((i + 1)); sleep 2; done
  kill $APP 2>/dev/null || true; wait $APP 2>/dev/null || true; APP=""
  cat "$B/probe/daten2/fehler.log" >> "$LOG" 2>/dev/null || true
  if grep -Eq 'HTTP (403|429)' "$B/probe/daten2/fehler.log" 2>/dev/null; then echo "     Selbst-Update nicht geprüft: GitHub nimmt von diesem Anschluss gerade keine Abfragen mehr an"
  elif [ "$(fassung)" = "$NORMAL" ]; then still codesign --verify --deep --strict "$U"; echo "     Selbst-Update auf $NORMAL klappt"
  else halt "Das Selbst-Update hat nicht geklappt (Fassung danach: $(fassung))."; fi
fi
echo "     Tests bestanden, App startet"
if [ "${1:-}" = nur-bauen ]; then sag "Fertig gebaut, nichts hochgeladen: $D"; exit 0; fi

sag "4/5  Mac-App zu GitHub hochladen"
case "$(stand)" in completed*) LAUF=""; halt "Der Windows-Teil ist bei GitHub fehlgeschlagen, siehe Adresse oben.";; esac
SUM="$B/probe/summen.txt"; printf '%s  %s\n' "$(summe "$D/$Z1")" "$Z1" "$(summe "$D/$Z2")" "$Z2" > "$SUM"
ENTWURF=$MAC
still gh release create "$ENTWURF" "$D/$Z1" "$D/$Z2" --repo $REPO --draft --prerelease --target "$COMMIT" --title "Mac-Teil $V (wird automatisch gelöscht)" --notes "Zwischenablage von mac-bauen.command"
still gh release upload "$ENTWURF" "$SUM" --repo $REPO # zuletzt: das Zeichen für GitHub, dass alles da ist

sag "5/5  GitHub unterschreibt und veröffentlicht"
S=""; i=0
while [ "${S%% *}" != completed ]; do
  i=$((i + 1)); [ $i -le 270 ] || { ENTWURF=""; LAUF=""; halt "GitHub braucht ungewöhnlich lange. Der Lauf geht dort weiter, siehe Adresse oben."; }
  sleep 10; printf '.'; S=$(stand)
done
echo; LAUF=""
[ "$S" = "completed success" ] || halt "Die Veröffentlichung bei GitHub ist fehlgeschlagen, siehe Adresse oben."
ENTWURF=""
sag "Fertig: RemoteLink $V$BETA ist veröffentlicht."
open "https://github.com/$REPO/releases/tag/v$V" || true
