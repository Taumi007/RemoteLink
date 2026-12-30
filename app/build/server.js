// Baut den Windows-Server für x64 und ARM64 mit der Versionsnummer aus package.json
const { execFileSync } = require('child_process'); const path = require('path'); const { version } = require('../package.json');
for (const [dir, arch] of [['x64', 'amd64'], ['arm64', 'arm64']]) {
  execFileSync('go', ['build', '-trimpath', '-ldflags', `-s -w -H windowsgui -X main.version=${version}`, '-o', path.join(__dirname, '..', 'server', dir, 'remotelink-server.exe'), '.'],
    { cwd: path.join(__dirname, '..', '..', 'server'), stdio: 'inherit', env: { ...process.env, GOOS: 'windows', GOARCH: arch, CGO_ENABLED: '0' } });
}
