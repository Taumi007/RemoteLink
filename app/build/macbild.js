'use strict';
// Baut das Hilfsprogramm für die Bildschirmaufnahme am Mac für beide Prozessorarten.
const { execFileSync } = require('child_process'); const fs = require('fs'); const path = require('path');
if (process.platform !== 'darwin') { console.log('Mac-Hilfsprogramm: nur auf dem Mac'); process.exit(0); }
const out = path.join(__dirname, '../mac/bin'); fs.mkdirSync(out, { recursive: true }); const parts = [];
for (const a of ['arm64', 'x86_64']) { const f = path.join(out, `bild-${a}`); execFileSync('xcrun', ['swiftc', '-O', '-swift-version', '5', '-target', `${a}-apple-macos13.0`, path.join(__dirname, '../mac/bild.swift'), '-o', f], { stdio: 'inherit' }); parts.push(f); }
execFileSync('lipo', ['-create', ...parts, '-output', path.join(out, 'remotelink-bild')], { stdio: 'inherit' }); for (const p of parts) fs.rmSync(p); console.log('ok Mac-Hilfsprogramm');
const node = ['arm64', 'x86_64'].map((a) => { const f = path.join(out, `maus-${a}`); execFileSync('xcrun', ['clang', '-O2', '-fobjc-arc', '-fvisibility=hidden', '-bundle', '-undefined', 'dynamic_lookup', '-target', `${a}-apple-macos12.0`, '-framework', 'AppKit', path.join(__dirname, '../mac/maus.m'), '-o', f], { stdio: 'inherit' }); return f; });
execFileSync('lipo', ['-create', ...node, '-output', path.join(out, 'remotelink-maus.node')], { stdio: 'inherit' }); for (const p of node) fs.rmSync(p); console.log('ok Mausmodul');
