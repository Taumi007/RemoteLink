// Bildschirm eines Mac als Video: ScreenCaptureKit nimmt ohne Mauszeiger auf, der Encoder des Mac macht
// daraus H.265 oder H.264. Gestartet von der App RemoteLink; sie reicht die Pakete über SSH weiter.
//   Eingabe (Zeilen):  {"x":0,"y":0,"w":1,"h":1,"codecs":3,"kbit":20000}   danach: ack | key | ende
//   Aufnahme auf die Platte: {…,"rec":true,"fps":60,"height":0,"sound":true,"pid":123}, danach: start <Zeitpunkt in ms> | stopp
//   Ausgabe: Länge(4) Codec(1) Merker(1) Breite(2) Höhe(2) Daten mit Startcodes; Codec 0 = Fehlertext
import CoreAudio
import CoreGraphics
import CoreMedia
import CoreVideo
import Foundation
import ScreenCaptureKit
import VideoToolbox

let H264: UInt8 = 1
let HEVC: UInt8 = 2
let output = FileHandle.standardOutput
let sendQueue = DispatchQueue(label: "senden")
let work = DispatchQueue(label: "bild", qos: .userInteractive)

func packet(_ codec: UInt8, _ flags: UInt8, _ w: Int, _ h: Int, _ data: Data) {
  var b = Data(capacity: data.count + 10)
  for s in [24, 16, 8, 0] { b.append(UInt8(data.count >> s & 255)) }
  b.append(contentsOf: [codec, flags, UInt8(w >> 8 & 255), UInt8(w & 255), UInt8(h >> 8 & 255), UInt8(h & 255)])
  b.append(data)
  sendQueue.async { do { try output.write(contentsOf: b) } catch { exit(0) } }
}
func fail(_ s: String) -> Never {
  packet(0, 0, 0, 0, Data(s.utf8))
  sendQueue.sync {}
  exit(1)
}

struct Wish: Decodable { var x, y, w, h: Double; var codecs: UInt8; var kbit: Int?; var test: Bool?; var audio: Bool?
  var rec: Bool?, fps: Int?, height: Int?, sound: Bool?, pid: Int32? }

// Welcher Bildschirm gemeint ist, sagt sein Anteil an der Gesamtfläche
func display(_ wish: Wish) -> CGDirectDisplayID? {
  var ids = [CGDirectDisplayID](repeating: 0, count: 16)
  var n: UInt32 = 0
  CGGetActiveDisplayList(16, &ids, &n)
  let l = ids.prefix(Int(n)).map { ($0, CGDisplayBounds($0)) }
  guard var all = l.first?.1 else { return nil }
  for (_, r) in l { all = all.union(r) }
  func off(_ r: CGRect) -> Double {
    abs((r.minX - all.minX) / all.width - wish.x) + abs((r.minY - all.minY) / all.height - wish.y)
      + abs(r.width / all.width - wish.w) + abs(r.height / all.height - wish.h)
  }
  guard let best = l.min(by: { off($0.1) < off($1.1) }), off(best.1) < 0.1 else { return nil }
  return best.0
}

final class Encoder {
  let codec: UInt8, w: Int, h: Int
  private var s: VTCompressionSession?
  private(set) var hw = false
  private var first = true
  init?(codec: UInt8, w: Int, h: Int, kbit: Int, onlyHardware: Bool) {
    self.codec = codec; self.w = w; self.h = h
    let type = codec == HEVC ? kCMVideoCodecType_HEVC : kCMVideoCodecType_H264
    // Den besonders verzögerungsarmen Modus gibt es nicht auf jedem Mac und nicht für jeden Codec
    for low in [true, false] {
      var spec: [CFString: Any] = [:]
      if low { spec[kVTVideoEncoderSpecification_EnableLowLatencyRateControl] = true }
      if onlyHardware { spec[kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder] = true }
      if VTCompressionSessionCreate(allocator: nil, width: Int32(w), height: Int32(h), codecType: type, encoderSpecification: spec as CFDictionary,
        imageBufferAttributes: nil, compressedDataAllocator: nil, outputCallback: nil, refcon: nil, compressionSessionOut: &s) == noErr, s != nil { break }
      s = nil
    }
    guard let s else { return nil }
    let set = { (k: CFString, v: Any) in _ = VTSessionSetProperty(s, key: k, value: v as CFTypeRef) }
    set(kVTCompressionPropertyKey_RealTime, true)
    set(kVTCompressionPropertyKey_AllowFrameReordering, false)
    set(kVTCompressionPropertyKey_MaxFrameDelayCount, 0)
    set(kVTCompressionPropertyKey_ExpectedFrameRate, 60)
    set(kVTCompressionPropertyKey_MaxKeyFrameInterval, 36000)
    set(kVTCompressionPropertyKey_MaxKeyFrameIntervalDuration, 600)
    set(kVTCompressionPropertyKey_ProfileLevel, codec == HEVC ? kVTProfileLevel_HEVC_Main_AutoLevel : kVTProfileLevel_H264_High_AutoLevel)
    set(kVTCompressionPropertyKey_ColorPrimaries, kCVImageBufferColorPrimaries_ITU_R_709_2)
    set(kVTCompressionPropertyKey_TransferFunction, kCVImageBufferTransferFunction_ITU_R_709_2)
    set(kVTCompressionPropertyKey_YCbCrMatrix, kCVImageBufferYCbCrMatrix_ITU_R_709_2)
    rate(kbit)
    guard VTCompressionSessionPrepareToEncodeFrames(s) == noErr else { return nil }
    var v: CFTypeRef?
    if VTSessionCopyProperty(s, key: kVTCompressionPropertyKey_UsingHardwareAcceleratedVideoEncoder, allocator: nil, valueOut: &v) == noErr { hw = (v as? Bool) ?? false }
    if onlyHardware { hw = true }
  }
  deinit { if let s { VTCompressionSessionInvalidate(s) } }
  func rate(_ kbit: Int) { if let s { VTSessionSetProperty(s, key: kVTCompressionPropertyKey_AverageBitRate, value: kbit * 1000 as CFNumber) } }

  func encode(_ px: CVPixelBuffer, _ t: CMTime, key: Bool, done: @escaping (Bool) -> Void) {
    guard let s else { return }
    let opt = key ? [kVTEncodeFrameOptionKey_ForceKeyFrame: true] as CFDictionary : nil
    let r = VTCompressionSessionEncodeFrame(s, imageBuffer: px, presentationTimeStamp: t, duration: .invalid, frameProperties: opt, infoFlagsOut: nil) { [weak self] st, _, sb in
      work.async {
        guard let self, st == noErr, let sb, let (d, k) = self.annexB(sb) else { done(false); return }
        packet(self.codec, (k ? 1 : 0) | (self.first ? 2 : 0) | (self.hw ? 4 : 0), self.w, self.h, d)
        self.first = false
        done(true)
      }
    }
    if r != noErr { done(false) }
  }

  // Längenangaben durch Startcodes ersetzen, vor Schlüsselbilder gehören die Kopfdaten
  private func annexB(_ sb: CMSampleBuffer) -> (Data, Bool)? {
    guard let bb = CMSampleBufferGetDataBuffer(sb), let fmt = CMSampleBufferGetFormatDescription(sb) else { return nil }
    let at = CMSampleBufferGetSampleAttachmentsArray(sb, createIfNecessary: false) as? [[CFString: Any]]
    let key = !((at?.first?[kCMSampleAttachmentKey_NotSync] as? Bool) ?? false)
    let code = Data([0, 0, 0, 1])
    var out = Data()
    if key {
      var n = 0
      let get = { (i: Int, p: UnsafeMutablePointer<UnsafePointer<UInt8>?>?, l: UnsafeMutablePointer<Int>?) in
        self.codec == HEVC
          ? CMVideoFormatDescriptionGetHEVCParameterSetAtIndex(fmt, parameterSetIndex: i, parameterSetPointerOut: p, parameterSetSizeOut: l, parameterSetCountOut: &n, nalUnitHeaderLengthOut: nil)
          : CMVideoFormatDescriptionGetH264ParameterSetAtIndex(fmt, parameterSetIndex: i, parameterSetPointerOut: p, parameterSetSizeOut: l, parameterSetCountOut: &n, nalUnitHeaderLengthOut: nil)
      }
      _ = get(0, nil, nil)
      for i in 0..<n {
        var p: UnsafePointer<UInt8>?
        var l = 0
        if get(i, &p, &l) == noErr, let p { out.append(code); out.append(p, count: l) }
      }
    }
    let len = CMBlockBufferGetDataLength(bb)
    var raw = [UInt8](repeating: 0, count: len)
    guard CMBlockBufferCopyDataBytes(bb, atOffset: 0, dataLength: len, destination: &raw) == noErr else { return nil }
    var i = 0
    while i + 4 <= len {
      let n = Int(raw[i]) << 24 | Int(raw[i + 1]) << 16 | Int(raw[i + 2]) << 8 | Int(raw[i + 3])
      guard n > 0, i + 4 + n <= len else { break }
      out.append(code)
      out.append(contentsOf: raw[(i + 4)..<(i + 4 + n)])
      i += 4 + n
    }
    return (out, key)
  }
}

final class Source: NSObject, SCStreamOutput, SCStreamDelegate {
  let wish: Wish
  var stream: SCStream?, enc: Encoder?
  var last: CVPixelBuffer?, pending = false, wantKey = true, sharpen = 0, changedAt = Date.distantPast
  var sent: [Date] = [], low = 0.0, busy = 0, calm = Date(), top = 0, rate = 0, inside = 0, clock: DispatchSourceTimer?, tick: Int64 = 0
  init(_ w: Wish) { wish = w }

  func size(_ w: Int, _ h: Int) {
    let k = min(1, 4096.0 / Double(w))
    fit = (Int(Double(w) * k) & ~1, Int(Double(h) * k) & ~1)
    top = min(max(wish.kbit ?? fit.0 * fit.1 / 1000 * 60 * 9 / 100, 1500), 80000); rate = top
    // H.265 nur mit Hardware, sonst lieber H.264
    if wish.codecs & HEVC != 0 { enc = Encoder(codec: HEVC, w: fit.0, h: fit.1, kbit: rate, onlyHardware: true) }
    if enc == nil, wish.codecs & H264 != 0 { enc = Encoder(codec: H264, w: fit.0, h: fit.1, kbit: rate, onlyHardware: false) }
    if enc == nil { fail("Dieser Mac kann kein passendes Video kodieren.") }
    clock = DispatchSource.makeTimerSource(queue: work)
    clock?.schedule(deadline: .now(), repeating: 0.02)
    clock?.setEventHandler { [weak self] in self?.idle() }
    clock?.resume()
  }
  var fit = (0, 0)

  func start() async {
    guard let id = display(wish) else { fail("mehrere") }
    if !CGPreflightScreenCaptureAccess() {
      CGRequestScreenCaptureAccess()
      fail("Am Mac fehlt die Erlaubnis: Systemeinstellungen → Datenschutz & Sicherheit → Bildschirm- & Systemaudioaufnahme → RemoteLink einschalten und RemoteLink dort neu starten. Ist es schon eingeschaltet, den Eintrag mit „–“ entfernen und mit „+“ neu hinzufügen.")
    }
    do {
      let c = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
      guard let d = c.displays.first(where: { $0.displayID == id }) else { fail("Der Bildschirm ist nicht verfügbar.") }
      let mode = CGDisplayCopyDisplayMode(id)
      work.sync { size(mode?.pixelWidth ?? d.width, mode?.pixelHeight ?? d.height) }
      let f = SCStreamConfiguration()
      f.width = fit.0; f.height = fit.1; f.showsCursor = false; f.queueDepth = 5
      f.minimumFrameInterval = CMTime(value: 1, timescale: 60)
      f.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
      f.colorSpaceName = CGColorSpace.sRGB
      f.colorMatrix = CGDisplayStream.yCbCrMatrix_ITU_R_709_2
      let s = SCStream(filter: SCContentFilter(display: d, excludingWindows: []), configuration: f, delegate: self)
      try s.addStreamOutput(self, type: .screen, sampleHandlerQueue: work)
      try await s.startCapture()
      stream = s
    } catch { fail("Bildschirmaufnahme: \(error.localizedDescription)") }
  }
  func stream(_ s: SCStream, didStopWithError e: Error) { fail("Bildschirmaufnahme beendet: \(e.localizedDescription)") }
  func stream(_ s: SCStream, didOutputSampleBuffer sb: CMSampleBuffer, of type: SCStreamOutputType) {
    guard type == .screen, let px = sb.imageBuffer,
      let a = (CMSampleBufferGetSampleAttachmentsArray(sb, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]])?.first,
      let st = a[.status] as? Int, st == SCFrameStatus.complete.rawValue else { return }
    fresh(px)
  }
  func fresh(_ px: CVPixelBuffer) { last = px; pending = true; sharpen = 8; changedAt = Date(); push() }

  // Nie mehr unterwegs haben, als die Leitung zügig zustellt; sonst Bilder auslassen und Datenrate senken
  var room: Bool { sent.isEmpty || sent.count < 10 && Date().timeIntervalSince(sent[0]) < low + 0.07 }
  func ack() {
    guard !sent.isEmpty else { return }
    let d = Date().timeIntervalSince(sent.removeFirst())
    low = low == 0 || d < low ? d : low + (d - low) / 200
    if pending { push() }
  }
  func push() {
    guard let px = last, let enc, inside < 2 else { return }
    guard room else {
      busy += 1
      if busy >= 6 { busy = 0; calm = Date(); rate = max(1200, rate * 7 / 10); enc.rate(rate) }
      return
    }
    if busy > 0 { busy -= 1 }
    if Date().timeIntervalSince(calm) > 8, rate < top { calm = Date(); rate = min(top, rate * 5 / 4); enc.rate(rate) }
    pending = false; tick += 1; inside += 1
    let key = wantKey; wantKey = false
    enc.encode(px, CMTime(value: tick, timescale: 60), key: key) { ok in
      self.inside -= 1
      if ok { self.sent.append(Date()) } else if key { self.wantKey = true }
    }
  }
  func idle() {
    if pending { push(); return }
    // Steht das Bild, noch ein paar Mal nachschärfen
    if last != nil, sharpen > 0, sent.isEmpty, Date().timeIntervalSince(changedAt) > 0.1 { sharpen -= 1; push() } else if wantKey { push() }
  }

  // Ohne Aufnahme-Erlaubnis (Prüfrechner): bewegtes Testbild durch denselben Weg schicken
  func pattern() {
    work.sync { size(1920, 1080) }
    var n = 0
    let t = DispatchSource.makeTimerSource(queue: work)
    t.schedule(deadline: .now(), repeating: 1.0 / 60)
    t.setEventHandler {
      var px: CVPixelBuffer?
      CVPixelBufferCreate(nil, 1920, 1080, kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange, [kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary, &px)
      guard let px else { return }
      CVPixelBufferLockBaseAddress(px, [])
      let y = CVPixelBufferGetBaseAddressOfPlane(px, 0)!, r = CVPixelBufferGetBytesPerRowOfPlane(px, 0)
      for i in 0..<1080 { memset(y + i * r, Int32(16 + (i + n * 4) % 220), r) }
      memset(CVPixelBufferGetBaseAddressOfPlane(px, 1)!, 128, CVPixelBufferGetBytesPerRowOfPlane(px, 1) * 540)
      CVPixelBufferUnlockBaseAddress(px, [])
      n += 1
      self.fresh(px)
    }
    t.resume(); probe = t
  }
  var probe: DispatchSourceTimer?
}

// Nur der Ton: 16 Bit, stereo, verschränkt; Codec 3, statt der Breite die Abtastrate. Bei Stille kommt nichts.
final class Sound: NSObject, SCStreamOutput, SCStreamDelegate {
  var stream: SCStream?, quiet = 0, timer: DispatchSourceTimer?
  func put(_ l: UnsafePointer<Float>, _ r: UnsafePointer<Float>, _ n: Int, _ step: Int, _ rate: Int) {
    var d = Data(capacity: n * 4), silent = true
    for i in 0..<n {
      for v in [l[i * step], r[i * step]] {
        if abs(v) > 1e-5 { silent = false }
        let x = Int16(max(-32768, min(32767, (v * 32767).rounded())))
        d.append(UInt8(truncatingIfNeeded: x)); d.append(UInt8(truncatingIfNeeded: x >> 8))
      }
    }
    quiet = silent ? quiet + n : 0
    if quiet < rate / 2 { packet(3, 0, rate, 2, d) }
  }
  func start() async {
    if !CGPreflightScreenCaptureAccess() {
      CGRequestScreenCaptureAccess()
      fail("Am Mac fehlt die Erlaubnis: Systemeinstellungen → Datenschutz & Sicherheit → Bildschirm- & Systemaudioaufnahme → RemoteLink einschalten und RemoteLink dort neu starten. Ist es schon eingeschaltet, den Eintrag mit „–“ entfernen und mit „+“ neu hinzufügen.")
    }
    do {
      let c = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
      guard let d = c.displays.first else { fail("Am Mac ist kein Bildschirm verfügbar.") }
      let f = SCStreamConfiguration()
      f.capturesAudio = true; f.sampleRate = 48000; f.channelCount = 2; f.excludesCurrentProcessAudio = true
      f.width = 16; f.height = 16; f.minimumFrameInterval = CMTime(value: 1, timescale: 1)
      let s = SCStream(filter: SCContentFilter(display: d, excludingWindows: []), configuration: f, delegate: self)
      try s.addStreamOutput(self, type: .screen, sampleHandlerQueue: work)
      try s.addStreamOutput(self, type: .audio, sampleHandlerQueue: work)
      try await s.startCapture()
      stream = s
    } catch { fail("Tonaufnahme: \(error.localizedDescription)") }
  }
  func stream(_ s: SCStream, didStopWithError e: Error) { fail("Tonaufnahme beendet: \(e.localizedDescription)") }
  func stream(_ s: SCStream, didOutputSampleBuffer sb: CMSampleBuffer, of type: SCStreamOutputType) {
    guard type == .audio, let a = sb.formatDescription?.audioStreamBasicDescription, a.mFormatFlags & kAudioFormatFlagIsFloat != 0, a.mBitsPerChannel == 32 else { return }
    try? sb.withAudioBufferList { list, _ in
      guard let b = list.first, let p = b.mData?.assumingMemoryBound(to: Float.self) else { return }
      let rate = Int(a.mSampleRate)
      if list.count > 1, let q = list[1].mData?.assumingMemoryBound(to: Float.self) {
        put(p, q, Int(b.mDataByteSize) / 4, 1, rate)
      } else {
        let k = max(1, Int(b.mNumberChannels))
        put(p, k > 1 ? p + 1 : p, Int(b.mDataByteSize) / 4 / k, k, rate)
      }
    }
  }
  func tone() {
    var n = 0
    let t = DispatchSource.makeTimerSource(queue: work)
    t.schedule(deadline: .now(), repeating: 0.02)
    t.setEventHandler {
      let l = (0..<960).map { Float(0.4 * sin(2 * Double.pi * 440 * Double(n + $0) / 48000)) }
      n += 960
      self.put(l, l, 960, 1, 48000)
    }
    t.resume(); timer = t
  }
}

// Aufnahme für die Platte: feste Bildrate nach der Uhr, Bild und Ton aus einem Guss. RemoteLink selbst ist nicht
// im Ton, und sein Hinweis „Aufnahme“ nicht im Bild; die übrigen Fenster der App bleiben sichtbar.
//   Codec 5: fertig zum Start (Bildrate im Merker, Breite, Höhe)   6/7: Kopfdaten für H.264/H.265
//   Codec 1/2: Nummer des Bildes (4) und Bild mit Längenangaben     3: Ton wie oben
final class Recorder: NSObject, SCStreamOutput, SCStreamDelegate {
  let wish: Wish, fps: Int, sound = Sound()
  var stream: SCStream?, audio: SCStream?, s: VTCompressionSession?, codec = H264, size = (0, 0)
  var last: CVPixelBuffer?, begin = 0.0, next = 0, second = -1, inside = 0, told = false, clock: DispatchSourceTimer?, shown: Set<CGWindowID> = []
  init(_ w: Wish) { wish = w; fps = w.fps == 60 ? 60 : 30 }

  func filter(_ c: SCShareableContent, _ d: SCDisplay) -> SCContentFilter {
    let apps = c.applications.filter { $0.processID == wish.pid }
    let keep = c.windows.filter { $0.owningApplication?.processID == wish.pid && $0.title != "RemoteLink: Aufnahme" }
    shown = Set(keep.map { $0.windowID })
    return SCContentFilter(display: d, excludingApplications: apps, exceptingWindows: keep)
  }
  // Auch verborgene Fenster: Sonst fehlt RemoteLink in der Liste, sobald es nur in der Menüleiste sitzt
  func content() async throws -> SCShareableContent { try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false) }
  // Der Ton braucht eine eigene Aufnahme: Ausgenommene Fenster würden den Ton von RemoteLink wieder hereinholen
  func listen(_ c: SCShareableContent, _ d: SCDisplay) async throws {
    let apps = c.applications.filter { $0.processID == wish.pid }
    let f = SCStreamConfiguration()
    f.capturesAudio = true; f.sampleRate = 48000; f.channelCount = 2
    f.width = 16; f.height = 16; f.minimumFrameInterval = CMTime(value: 1, timescale: 1)
    let s = SCStream(filter: SCContentFilter(display: d, excludingApplications: apps, exceptingWindows: []), configuration: f, delegate: self)
    try s.addStreamOutput(sound, type: .screen, sampleHandlerQueue: work)
    try s.addStreamOutput(sound, type: .audio, sampleHandlerQueue: work)
    try await s.startCapture()
    audio = s
  }

  func encoder(_ w: Int, _ h: Int) {
    codec = w > 4096 || h > 4096 ? HEVC : H264
    let type = codec == HEVC ? kCMVideoCodecType_HEVC : kCMVideoCodecType_H264
    let spec = [kVTVideoEncoderSpecification_EnableHardwareAcceleratedVideoEncoder: true] as CFDictionary
    guard VTCompressionSessionCreate(allocator: nil, width: Int32(w), height: Int32(h), codecType: type, encoderSpecification: spec,
      imageBufferAttributes: nil, compressedDataAllocator: nil, outputCallback: nil, refcon: nil, compressionSessionOut: &s) == noErr, let s else { fail("Dieser Mac kann kein Video kodieren.") }
    let set = { (k: CFString, v: Any) in _ = VTSessionSetProperty(s, key: k, value: v as CFTypeRef) }
    set(kVTCompressionPropertyKey_RealTime, true)
    set(kVTCompressionPropertyKey_AllowFrameReordering, false)
    set(kVTCompressionPropertyKey_ExpectedFrameRate, fps)
    set(kVTCompressionPropertyKey_AverageBitRate, min(130_000_000, max(6_000_000, w * h * fps * 4 / 10)))
    set(kVTCompressionPropertyKey_ProfileLevel, codec == HEVC ? kVTProfileLevel_HEVC_Main_AutoLevel : kVTProfileLevel_H264_High_AutoLevel)
    set(kVTCompressionPropertyKey_ColorPrimaries, kCVImageBufferColorPrimaries_ITU_R_709_2)
    set(kVTCompressionPropertyKey_TransferFunction, kCVImageBufferTransferFunction_ITU_R_709_2)
    set(kVTCompressionPropertyKey_YCbCrMatrix, kCVImageBufferYCbCrMatrix_ITU_R_709_2)
    guard VTCompressionSessionPrepareToEncodeFrames(s) == noErr else { fail("Dieser Mac kann kein Video kodieren.") }
  }

  func start() async {
    guard let id = display(wish) else { fail("Der Bildschirm ist nicht verfügbar.") }
    if !CGPreflightScreenCaptureAccess() {
      CGRequestScreenCaptureAccess()
      fail("Am Mac fehlt die Erlaubnis: Systemeinstellungen → Datenschutz & Sicherheit → Bildschirm- & Systemaudioaufnahme → RemoteLink einschalten und RemoteLink dort neu starten. Ist es schon eingeschaltet, den Eintrag mit „–“ entfernen und mit „+“ neu hinzufügen.")
    }
    do {
      let c = try await content()
      guard let d = c.displays.first(where: { $0.displayID == id }) else { fail("Der Bildschirm ist nicht verfügbar.") }
      let mode = CGDisplayCopyDisplayMode(id)
      let w = mode?.pixelWidth ?? d.width, h = mode?.pixelHeight ?? d.height
      let k = (wish.height ?? 0) > 0 ? min(1, Double(wish.height!) / Double(h)) : 1
      size = (Int(Double(w) * k) & ~1, Int(Double(h) * k) & ~1)
      work.sync { encoder(size.0, size.1) }
      let f = SCStreamConfiguration()
      f.width = size.0; f.height = size.1; f.showsCursor = true; f.queueDepth = 6
      f.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(fps))
      f.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
      f.colorSpaceName = CGColorSpace.sRGB
      f.colorMatrix = CGDisplayStream.yCbCrMatrix_ITU_R_709_2
      let s = SCStream(filter: filter(c, d), configuration: f, delegate: self)
      try s.addStreamOutput(self, type: .screen, sampleHandlerQueue: work)
      if wish.sound == true { try await listen(c, d) }
      try await s.startCapture()
      stream = s
      // Fenster von RemoteLink, die erst später aufgehen, sollen auch zu sehen sein
      while true {
        try? await Task.sleep(nanoseconds: 2_000_000_000)
        guard let c = try? await content(), let d = c.displays.first(where: { $0.displayID == id }) else { continue }
        let old = shown, n = filter(c, d)
        if shown != old { try? await s.updateContentFilter(n) }
      }
    } catch { fail("Bildschirmaufnahme: \(error.localizedDescription)") }
  }
  func stream(_ s: SCStream, didStopWithError e: Error) { fail("Bildschirmaufnahme beendet: \(e.localizedDescription)") }
  func stream(_ s: SCStream, didOutputSampleBuffer sb: CMSampleBuffer, of type: SCStreamOutputType) {
    guard type == .screen, let px = sb.imageBuffer,
      let a = (CMSampleBufferGetSampleAttachmentsArray(sb, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]])?.first,
      let st = a[.status] as? Int, st == SCFrameStatus.complete.rawValue else { return }
    if last == nil { packet(5, UInt8(fps), size.0, size.1, Data()) }
    last = px
  }

  func run(_ at: Double) {
    guard clock == nil else { return }
    begin = at / 1000
    clock = DispatchSource.makeTimerSource(flags: .strict, queue: work)
    clock?.schedule(deadline: .now(), repeating: 0.002, leeway: .milliseconds(1))
    clock?.setEventHandler { [weak self] in self?.tick() }
    clock?.resume()
  }
  func tick() {
    let t = Date().timeIntervalSince1970 - begin
    guard t >= 0, let px = last, let s, inside < 8 else { return }
    let i = told || next > 0 ? Int(t * Double(fps)) : 0
    guard i >= next else { return }
    next = i + 1; inside += 1
    let key = i / fps != second; second = i / fps
    let r = VTCompressionSessionEncodeFrame(s, imageBuffer: px, presentationTimeStamp: CMTime(value: Int64(i), timescale: CMTimeScale(fps)), duration: .invalid,
      frameProperties: key ? [kVTEncodeFrameOptionKey_ForceKeyFrame: true] as CFDictionary : nil, infoFlagsOut: nil) { [weak self] st, _, sb in
      work.async { self?.inside -= 1; if st == noErr, let sb { self?.write(sb, i) } }
    }
    if r != noErr { inside -= 1 }
  }
  func write(_ sb: CMSampleBuffer, _ i: Int) {
    guard let bb = CMSampleBufferGetDataBuffer(sb), let fmt = CMSampleBufferGetFormatDescription(sb) else { return }
    if !told {
      let a = CMFormatDescriptionGetExtension(fmt, extensionKey: kCMFormatDescriptionExtension_SampleDescriptionExtensionAtoms) as? [String: Any]
      guard let d = a?[codec == HEVC ? "hvcC" : "avcC"] as? Data else { fail("Der Encoder liefert keine Kopfdaten.") }
      packet(codec == HEVC ? 7 : 6, UInt8(fps), size.0, size.1, d)
      told = true
    }
    let at = CMSampleBufferGetSampleAttachmentsArray(sb, createIfNecessary: false) as? [[CFString: Any]]
    let key = !((at?.first?[kCMSampleAttachmentKey_NotSync] as? Bool) ?? false)
    let len = CMBlockBufferGetDataLength(bb)
    var raw = [UInt8](repeating: 0, count: len)
    guard CMBlockBufferCopyDataBytes(bb, atOffset: 0, dataLength: len, destination: &raw) == noErr else { return }
    var d = Data([UInt8(i >> 24 & 255), UInt8(i >> 16 & 255), UInt8(i >> 8 & 255), UInt8(i & 255)])
    d.append(contentsOf: raw)
    packet(codec, key ? 1 : 0, size.0, size.1, d)
  }
  func finish() {
    work.sync { clock?.cancel() }
    if let s { VTCompressionSessionCompleteFrames(s, untilPresentationTimeStamp: .invalid) }
    work.sync {}
    sendQueue.sync {}
    exit(0)
  }
}

setvbuf(stdout, nil, _IONBF, 0)
signal(SIGPIPE, SIG_IGN)
// "nativ <Nummer>": echte Pixel eines Bildschirms. Skaliert macOS, rechnet es intern mit anderen Größen.
if CommandLine.arguments.count == 3, CommandLine.arguments[1] == "nativ", let id = UInt32(CommandLine.arguments[2]) {
  let all = CGDisplayCopyAllDisplayModes(id, [kCGDisplayShowDuplicateLowResolutionModes: true] as CFDictionary) as? [CGDisplayMode] ?? []
  let m = all.filter { $0.ioFlags & 0x0200_0000 != 0 }.max { $0.pixelWidth * $0.pixelHeight < $1.pixelWidth * $1.pixelHeight }
  print(m.map { "\($0.pixelWidth) \($0.pixelHeight)" } ?? "")
  exit(0)
}
guard let line = readLine(), let wish = try? JSONDecoder().decode(Wish.self, from: Data(line.utf8)) else { exit(2) }
if wish.audio == true {
  let sound = Sound()
  if wish.test == true { sound.tone() } else { Task { await sound.start() } }
  Thread.detachNewThread { while let l = readLine(), l != "ende" {}; exit(0) }
  dispatchMain()
}
if wish.rec == true {
  let r = Recorder(wish)
  Task { await r.start() }
  Thread.detachNewThread {
    while let l = readLine(), l != "stopp" { if l.hasPrefix("start "), let t = Double(l.dropFirst(6)) { work.async { r.run(t) } } }
    r.finish()
  }
  dispatchMain()
}
let source = Source(wish)
if wish.test == true { source.pattern() } else { Task { await source.start() } }
Thread.detachNewThread {
  while let l = readLine() {
    if l == "ende" { break }
    work.async { if l == "ack" { source.ack() } else if l == "key" { source.wantKey = true } }
  }
  exit(0)
}
dispatchMain()
