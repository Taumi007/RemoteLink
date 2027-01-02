// Bewegt am Mac die Maus n-mal je Sekunde um 1 Punkt hin und her: maus.swift <n> <Sekunden>
import CoreGraphics
import Foundation
let n = Double(CommandLine.arguments[1])!; let sec = Double(CommandLine.arguments[2])!; let p = CGPoint(x: 400, y: 400); let t0 = Date(); var i = 0.0
while i < n * sec { let e = CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: CGPoint(x: p.x + CGFloat(Int(i) % 2), y: p.y), mouseButton: .left)!; e.setIntegerValueField(.mouseEventDeltaX, value: 1); e.post(tap: .cghidEventTap); i += 1; let w = t0.addingTimeInterval(i / n).timeIntervalSinceNow; if w > 0 { usleep(useconds_t(w * 1e6)) } }
print(Int(i))
