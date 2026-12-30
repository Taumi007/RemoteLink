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
// Go 1.20 ist die letzte Version, deren Programme unter Windows 7 laufen
build(path.join(root, 'dist', `RemoteLink-Mini-Server-${version}-Windows7.exe`), '386', ['-modfile=mini.mod', '-tags=mini'], { GOTOOLCHAIN: 'go1.20.14' });
