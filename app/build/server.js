// Baut den Windows-Server für x64 und ARM64 mit der Versionsnummer aus package.json, dazu den
// eigenständigen Mini-Server für alte PCs (ab Windows 7, 32 und 64 Bit) nach dist/.
const { execFileSync } = require('child_process'); const fs = require('fs'); const path = require('path'); const { version } = require('../package.json');
const root = path.join(__dirname, '..', '..');
const build = (out, arch, args = [], env = {}) => {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  execFileSync('go', ['build', ...args, '-trimpath', '-ldflags', `-s -w -H windowsgui -X main.version=${version}`, '-o', out, '.'],
    { cwd: path.join(root, 'server'), stdio: 'inherit', env: { ...process.env, GOOS: 'windows', GOARCH: arch, CGO_ENABLED: '0', ...env } });
};
for (const [dir, arch] of [['x64', 'amd64'], ['arm64', 'arm64']]) build(path.join(root, 'app', 'server', dir, 'remotelink-server.exe'), arch);
// Für das Selbst-Update des Servers: einzeln in die Veröffentlichung legen, mit Prüfsummen
const crypto = require('crypto'); const dist = path.join(root, 'dist'); fs.mkdirSync(dist, { recursive: true });
fs.writeFileSync(path.join(dist, 'server-sha256.txt'), ['x64', 'arm64'].map((a) => { const n = `remotelink-server-${a}.exe`; const b = fs.readFileSync(path.join(root, 'app', 'server', a, 'remotelink-server.exe')); fs.writeFileSync(path.join(dist, n), b); return `${crypto.createHash('sha256').update(b).digest('hex')}  ${n}\n`; }).join(''));
// Go 1.20 ist die letzte Version, deren Programme unter Windows 7 laufen
const mini = `RemoteLink-Mini-Server-${version}-Windows7.exe`; build(path.join(root, 'dist', mini), '386', ['-modfile=mini.mod', '-tags=mini'], { GOTOOLCHAIN: 'go1.20.14' });
fs.appendFileSync(path.join(dist, 'server-sha256.txt'), `${crypto.createHash('sha256').update(fs.readFileSync(path.join(dist, mini))).digest('hex')}  ${mini}\n`);
