'use strict';
// Uhr des Hauptprogramms für die Messwerte. Im Test geht sie absichtlich falsch.
const off = Number(process.env.REMOTELINK_TEST_UHR) || 0; exports.clock = () => performance.timeOrigin + performance.now() + off;
