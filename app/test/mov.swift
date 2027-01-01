// Öffnet der Mac eine Aufnahme? Spuren, Länge und ein Bild aus der Mitte:  swift test/mov.swift <Datei>
import AVFoundation
let a = AVURLAsset(url: URL(fileURLWithPath: CommandLine.arguments[1]))
let sem = DispatchSemaphore(value: 0)
Task {
  do {
    let d = try await a.load(.duration).seconds
    for t in try await a.load(.tracks) {
      let r = try await t.load(.timeRange), f = try await t.load(.nominalFrameRate), s = try await t.load(.naturalSize)
      print(t.mediaType.rawValue, String(format: "%.3f s, %.1f Bilder/s, %.0fx%.0f", r.duration.seconds, f, s.width, s.height))
    }
    let g = AVAssetImageGenerator(asset: a)
    let i = try await g.image(at: CMTime(seconds: d / 2, preferredTimescale: 600)).image
    print("ok lesbar, \(d) s, Bild \(i.width)x\(i.height)")
  } catch { print("FEHLER", error); exit(1) }
  sem.signal()
}
sem.wait()
