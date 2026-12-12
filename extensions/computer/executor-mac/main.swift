// main.swift - the computer use executor of the tether on macOS (the twin of executor/executor.ps1).
// One long-lived process for the whole daemon: reads JSON lines {"id","op","args"} on stdin and answers
// {"id","ok","result"|"error","ms"} on stdout, one line per request, in order. Same protocol, same result shapes.
//
// Screen units: macOS global display coordinates in POINTS (origin at the top-left of the main display, y down; monitors left
// of or above the main one have negative origins). Every rect, point and cursor position here speaks points: CGEvent, the
// window list and ScreenCaptureKit all do, so a Retina display needs no conversion between ops. A capture is rendered at one
// pixel per point (srcWidth x srcHeight = the captured rect in points), so the agent's image-to-screen arithmetic is the same
// as on Windows; `scale` of a monitor says how many physical pixels one point has.
//
// Permissions (TCC), checked and reported, never worked around:
//  - Screen Recording for `screenshot` (and window titles in `windows`);
//  - Accessibility for every op that injects input (CGEvent posting is silently dropped without it), for the element ops
//    (elements, find, act, focus, close) and for the input tap
//    that tells the person's physical input apart from ours (`input`).
// The process macOS asks about is the app that runs the tether (the responsible process), not this binary.
//
// Requests run on a reader thread, one at a time; the main thread only spins the run loop (ScreenCaptureKit and AppKit want it).
// The mouse here is the person's real mouse: a click does NOT give the cursor back.
import AppKit
import ApplicationServices
import CoreGraphics
import CoreText
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

typealias J = [String: Any]

struct Fail: Error { let msg: String; init(_ m: String) { msg = m } }

let bootClock = DispatchTime.now()
func msSince(_ t: DispatchTime) -> Double { Double(DispatchTime.now().uptimeNanoseconds - t.uptimeNanoseconds) / 1_000_000 }
/** A number rounded to `digits` decimals that JSONSerialization writes short (a Double would come out as 144.19999999999999). */
func dec(_ v: Double, _ digits: Int) -> NSDecimalNumber { NSDecimalNumber(string: String(format: "%.\(digits)f", v)) }
func round1(_ v: Double) -> NSDecimalNumber { dec(v, 1) }
var bootMs = 0.0
let myPid = getpid()
/** Marks every event this executor posts (eventSourceUserData), so the input tap can skip it. */
let SELF_MARK: Int64 = 0x7E7E_C0DE

// ---------- arguments ----------
func isBool(_ o: Any?) -> Bool { if let n = o as? NSNumber { return CFGetTypeID(n) == CFBooleanGetTypeID() }; return false }
func num(_ a: J, _ k: String) -> Double? { if let n = a[k] as? NSNumber, !isBool(n) { return n.doubleValue }; return nil }
func numD(_ a: J, _ k: String, _ d: Double) -> Double { num(a, k) ?? d }
func int(_ a: J, _ k: String, _ d: Int) -> Int { num(a, k).map { Int($0.rounded()) } ?? d }
func str(_ a: J, _ k: String) -> String? { if let s = a[k] as? String { return s }; if let n = num(a, k) { return String(n) }; return nil }
func bool(_ a: J, _ k: String, _ d: Bool) -> Bool { isBool(a[k]) ? (a[k] as! NSNumber).boolValue : d }
func has(_ a: J, _ k: String) -> Bool { a[k] != nil && !(a[k] is NSNull) }
func sub(_ a: J, _ k: String) -> J? { a[k] as? J }
func list(_ a: J, _ k: String) -> [Any] { a[k] as? [Any] ?? [] }
func windowArg(_ a: J, _ k: String) throws -> CGWindowID {
  guard let n = num(a, k) else { throw Fail("missing arg: \(k)") }
  guard n >= 0, n <= Double(UInt32.max) else { throw Fail("invalid window \(Int64(n)): no such window") }
  return CGWindowID(n)
}
func rc(_ x: Int, _ y: Int, _ w: Int, _ h: Int) -> J { ["x": x, "y": y, "w": w, "h": h] }
func rc(_ r: CGRect) -> J { rc(Int(r.minX.rounded()), Int(r.minY.rounded()), Int(r.width.rounded()), Int(r.height.rounded())) }

// ---------- main-thread and async bridges ----------
func onMain<T>(_ f: () throws -> T) rethrows -> T { Thread.isMainThread ? try f() : try DispatchQueue.main.sync(execute: f) }

final class Box<T>: @unchecked Sendable { var v: T?; var e: Error? }

/** Waits for a completion-handler API (the reader thread blocks; the callbacks come on other queues). */
func waitFor<T>(_ what: String, _ timeout: Double = 15, _ start: (@escaping (T?, Error?) -> Void) -> Void) throws -> T {
  let sem = DispatchSemaphore(value: 0)
  let box = Box<T>()
  start { v, e in box.v = v; box.e = e; sem.signal() }
  if sem.wait(timeout: .now() + timeout) == .timedOut { throw Fail("\(what) exceeded \(Int(timeout)) s") }
  if let e = box.e { throw Fail("\(what): \(e.localizedDescription)") }
  guard let v = box.v else { throw Fail("\(what): no result") }
  return v
}

// ---------- permissions ----------
/**
 * What macOS asks the permission for: the responsible process (the app that launched this chain, or this binary itself when
 * nothing above it is an app), as an .app bundle when it lives in one. Read only, for the permission messages.
 */
let responsibleApp: String = {
  typealias Responsible = @convention(c) (pid_t) -> pid_t
  var pid = myPid
  if let sym = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "responsibility_get_pid_responsible_for_pid") {
    let r = unsafeBitCast(sym, to: Responsible.self)(myPid)
    if r > 0 { pid = r }
  }
  var buf = [CChar](repeating: 0, count: 4096)
  guard proc_pidpath(pid, &buf, UInt32(buf.count)) > 0 else { return "the app that runs the tether" }
  let path = String(cString: buf)
  if let r = path.range(of: ".app/") { return String(path[..<r.lowerBound]) + ".app" }
  return path
}()

func screenRecordingOk() -> Bool { CGPreflightScreenCaptureAccess() }
func accessibilityOk() -> Bool { AXIsProcessTrusted() }

func needScreenRecording() throws {
  if !screenRecordingOk() {
    throw Fail("macOS permission missing: Screen Recording. The person must allow \"\(responsibleApp)\" in System Settings > Privacy & Security > Screen & System Audio Recording, then restart it")
  }
}
func needAccessibility() throws {
  if !accessibilityOk() {
    throw Fail("macOS permission missing: Accessibility. The person must allow \"\(responsibleApp)\" in System Settings > Privacy & Security > Accessibility, then restart it")
  }
}

// ---------- the input tap: the person's physical input ----------
// A listen-only tap on the session sees every mouse and keyboard event; the ones this executor posts carry SELF_MARK and
// are skipped, so `idleMs` counts only the person's hands. Needs Accessibility; without it the executor goes on without it.
enum Tap {
  static let lock = NSLock()
  nonisolated(unsafe) static var state = "off"
  nonisolated(unsafe) static var last: DispatchTime? = nil

  static func start() {
    if !accessibilityOk() { state = "failed(no Accessibility permission)"; return }
    let ready = DispatchSemaphore(value: 0)
    let t = Thread {
      let types: [CGEventType] = [.mouseMoved, .leftMouseDown, .leftMouseUp, .rightMouseDown, .rightMouseUp, .otherMouseDown, .otherMouseUp,
                                  .leftMouseDragged, .rightMouseDragged, .otherMouseDragged, .scrollWheel, .keyDown, .keyUp, .flagsChanged]
      var mask: CGEventMask = 0
      for ty in types { mask |= CGEventMask(1) << CGEventMask(ty.rawValue) }
      let cb: CGEventTapCallBack = { _, type, event, _ in
        if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput { return Unmanaged.passUnretained(event) }
        if event.getIntegerValueField(.eventSourceUserData) != SELF_MARK && event.getIntegerValueField(.eventSourceUnixProcessID) != Int64(myPid) {
          Tap.lock.lock(); Tap.last = .now(); Tap.lock.unlock()
        }
        return Unmanaged.passUnretained(event)
      }
      guard let port = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .tailAppendEventTap, options: .listenOnly, eventsOfInterest: mask, callback: cb, userInfo: nil) else {
        Tap.state = "failed(could not create the event tap)"
        ready.signal()
        return
      }
      let src = CFMachPortCreateRunLoopSource(nil, port, 0)
      CFRunLoopAddSource(CFRunLoopGetCurrent(), src, .commonModes)
      CGEvent.tapEnable(tap: port, enable: true)
      Tap.state = "on"
      ready.signal()
      CFRunLoopRun()
    }
    t.name = "input-tap"
    t.start()
    _ = ready.wait(timeout: .now() + 2)
  }

  static func idleMs() -> Any {
    lock.lock(); defer { lock.unlock() }
    guard let l = last else { return NSNull() }
    return Int(msSince(l).rounded())
  }
}

// ---------- displays ----------
struct Mon { let id: CGDirectDisplayID; let bounds: CGRect; let scale: Double; let primary: Bool; let work: CGRect }

func monitors() -> [Mon] {
  var count: UInt32 = 0
  CGGetActiveDisplayList(0, nil, &count)
  var ids = [CGDirectDisplayID](repeating: 0, count: Int(count))
  CGGetActiveDisplayList(count, &ids, &count)
  ids = Array(ids.prefix(Int(count)))
  let main = CGMainDisplayID()
  // The main display first (index 0), then left to right, top to bottom: a stable order for `monitor`.
  ids.sort { a, b in
    if (a == main) != (b == main) { return a == main }
    let ra = CGDisplayBounds(a), rb = CGDisplayBounds(b)
    return ra.minX != rb.minX ? ra.minX < rb.minX : ra.minY < rb.minY
  }
  let mainH = CGDisplayBounds(main).height
  let screens: [(CGDirectDisplayID, Double, CGRect)] = onMain {
    NSScreen.screens.compactMap { s in
      guard let n = s.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber else { return nil }
      let v = s.visibleFrame   // Cocoa: y up from the bottom of the main display
      return (n.uint32Value, Double(s.backingScaleFactor), CGRect(x: v.minX, y: mainH - v.maxY, width: v.width, height: v.height))
    }
  }
  return ids.map { id in
    let b = CGDisplayBounds(id)
    var scale = 1.0
    if let m = CGDisplayCopyDisplayMode(id), m.width > 0 { scale = Double(m.pixelWidth) / Double(m.width) }
    var work = b
    if let s = screens.first(where: { $0.0 == id }) { scale = s.1; work = s.2 }
    return Mon(id: id, bounds: b, scale: scale, primary: id == main, work: work)
  }
}

func virtualRect(_ ms: [Mon]) -> CGRect { ms.reduce(CGRect.null) { $0.union($1.bounds) } }

func displays() -> J {
  let ms = monitors()
  let list: [J] = ms.enumerated().map { i, m in
    var d = rc(m.bounds)
    d["index"] = i
    d["primary"] = m.primary
    d["workArea"] = rc(m.work)
    d["dpi"] = Int((96 * m.scale).rounded())
    d["scale"] = dec(m.scale, 3)
    d["logicalW"] = Int(m.bounds.width.rounded())
    d["logicalH"] = Int(m.bounds.height.rounded())
    d["displayId"] = Int(m.id)
    return d
  }
  return ["monitors": list, "virtual": rc(virtualRect(ms)), "dpiAwareness": "macos-points"]
}

// ---------- images ----------
let sRGB = CGColorSpace(name: CGColorSpace.sRGB)!

/** An RGBA bitmap we can read back (the guard keeps these bytes). */
func canvas(_ w: Int, _ h: Int) throws -> CGContext {
  guard let c = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: sRGB,
                          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue) else {
    throw Fail("could not allocate a \(w)x\(h) image")
  }
  c.interpolationQuality = .high
  return c
}

/** Draws `img` into `c` at a rect given with y down from the top of the canvas. */
func put(_ c: CGContext, _ img: CGImage, _ x: Double, _ y: Double, _ w: Double, _ h: Double) {
  c.draw(img, in: CGRect(x: x, y: Double(c.height) - y - h, width: w, height: h))
}

func encode(_ img: CGImage, _ type: UTType, quality: Double?) throws -> Data {
  let data = NSMutableData()
  guard let dst = CGImageDestinationCreateWithData(data, type.identifier as CFString, 1, nil) else { throw Fail("no encoder for \(type.identifier)") }
  var props: [CFString: Any] = [:]
  if let q = quality { props[kCGImageDestinationLossyCompressionQuality] = q }
  CGImageDestinationAddImage(dst, img, props as CFDictionary)
  if !CGImageDestinationFinalize(dst) { throw Fail("could not encode the image") }
  return data as Data
}

func resized(_ img: CGImage, _ w: Int, _ h: Int, quality: CGInterpolationQuality = .high) throws -> CGContext {
  let c = try canvas(w, h)
  c.interpolationQuality = quality
  put(c, img, 0, 0, Double(w), Double(h))
  return c
}

// ---------- capture (ScreenCaptureKit) ----------
func shareable(onScreenOnly: Bool) throws -> SCShareableContent {
  try waitFor("listing the screen content") { done in
    SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: onScreenOnly) { c, e in done(c, e) }
  }
}

func shoot(_ filter: SCContentFilter, source: CGRect?, w: Int, h: Int) throws -> CGImage {
  let cfg = SCStreamConfiguration()
  if let s = source { cfg.sourceRect = s }
  cfg.width = max(1, w)
  cfg.height = max(1, h)
  cfg.showsCursor = false
  cfg.captureResolution = .best
  cfg.scalesToFit = false
  return try waitFor("capturing the screen") { done in
    SCScreenshotManager.captureImage(contentFilter: filter, configuration: cfg) { img, e in done(img, e) }
  }
}

/** A rect of the global screen (points), at one pixel per point; the parts that no display covers stay black. */
func grabRect(_ r: CGRect, _ ms: [Mon]) throws -> CGContext {
  let W = Int(r.width.rounded()), H = Int(r.height.rounded())
  let c = try canvas(W, H)
  c.setFillColor(CGColor(red: 0, green: 0, blue: 0, alpha: 1))
  c.fill(CGRect(x: 0, y: 0, width: W, height: H))
  let content = try shareable(onScreenOnly: true)
  for m in ms {
    let part = m.bounds.intersection(r)
    if part.isNull || part.width < 1 || part.height < 1 { continue }
    guard let d = content.displays.first(where: { $0.displayID == m.id }) else { continue }
    let filter = SCContentFilter(display: d, excludingWindows: [])
    let local = part.offsetBy(dx: -m.bounds.minX, dy: -m.bounds.minY)
    let img = try shoot(filter, source: local, w: Int(part.width.rounded()), h: Int(part.height.rounded()))
    put(c, img, Double(part.minX - r.minX), Double(part.minY - r.minY), Double(part.width), Double(part.height))
  }
  return c
}

struct Grabbed { let img: CGContext; let ox: Int; let oy: Int; let source: String; let pwOk: Bool }

/** The source pixels of what the arguments name: a window (id), a monitor, a region or the whole virtual screen. */
func grab(_ a: J) throws -> Grabbed {
  try needScreenRecording()
  let ms = monitors()
  let v = virtualRect(ms)
  let reg = sub(a, "region")
  if has(a, "window") {
    let id = try windowArg(a, "window")
    let content = try shareable(onScreenOnly: false)
    guard let w = content.windows.first(where: { $0.windowID == id }) else { throw Fail("invalid window \(id): no such window") }
    if !w.isOnScreen { throw Fail("window \(id) is not on screen (minimized, hidden or on another Space): bring it back first") }
    let f = w.frame
    let fw = Int(f.width.rounded()), fh = Int(f.height.rounded())
    if fw <= 0 || fh <= 0 { throw Fail("window has empty rect") }
    let img = try shoot(SCContentFilter(desktopIndependentWindow: w), source: nil, w: fw, h: fh)
    var c = try canvas(fw, fh)
    put(c, img, 0, 0, Double(fw), Double(fh))
    var ox = Int(f.minX.rounded()), oy = Int(f.minY.rounded())
    var source = "window"
    if let reg = reg {   // a region in screen units cuts the window capture
      let rx = max(0, int(reg, "x", ox) - ox), ry = max(0, int(reg, "y", oy) - oy)
      let rw = min(fw - rx, int(reg, "w", fw)), rh = min(fh - ry, int(reg, "h", fh))
      if rw <= 0 || rh <= 0 { throw Fail("region outside window") }
      guard let whole = c.makeImage(), let cut = whole.cropping(to: CGRect(x: rx, y: ry, width: rw, height: rh)) else { throw Fail("could not cut the region") }
      c = try canvas(rw, rh)
      put(c, cut, 0, 0, Double(rw), Double(rh))
      ox += rx; oy += ry; source = "window-region"
    }
    return Grabbed(img: c, ox: ox, oy: oy, source: source, pwOk: true)
  }
  var r = v
  var source = "screen"
  if let reg = reg {
    let want = CGRect(x: int(reg, "x", Int(v.minX)), y: int(reg, "y", Int(v.minY)), width: int(reg, "w", Int(v.width)), height: int(reg, "h", Int(v.height)))
    r = want.intersection(v)
    if r.isNull || r.width < 1 || r.height < 1 { throw Fail("region outside the virtual screen") }
    source = "region"
  } else if has(a, "monitor") {
    let mi = int(a, "monitor", 0)
    if mi < 0 || mi >= ms.count { throw Fail("no such monitor: \(mi)") }
    r = ms[mi].bounds
    source = "monitor"
  }
  return Grabbed(img: try grabRect(r, ms), ox: Int(r.minX.rounded()), oy: Int(r.minY.rounded()), source: source, pwOk: true)
}

/** The default scale of a capture: min(1, max / longest side, sqrt(maxPixels / (w * h))). Mirrors captureScale in geometry.ts. */
func scaleFor(_ w: Int, _ h: Int, _ mx: Int, _ maxPixels: Double) -> Double {
  var s = 1.0
  if mx > 0 { s = min(s, Double(mx) / Double(max(w, h))) }
  if maxPixels > 0 { s = min(s, (maxPixels / (Double(w) * Double(h))).squareRoot()) }
  return s
}

// ---------- the stale-image guard ----------
struct ShotRef { let window: CGWindowID?; let ox: Int; let oy: Int; let srcW: Int; let srcH: Int; let w: Int; let h: Int; let px: [UInt8] }
var refs: [Int: ShotRef] = [:]
var refOrder: [Int] = []
var nextRef = 1
let REF_CAP = 8

func pixels(_ c: CGContext) -> [UInt8] {
  guard let p = c.data else { return [] }
  return Array(UnsafeBufferPointer(start: p.assumingMemoryBound(to: UInt8.self), count: c.bytesPerRow * c.height))
}

func keepRef(_ window: CGWindowID?, _ ox: Int, _ oy: Int, _ srcW: Int, _ srcH: Int, _ delivered: CGContext) -> Int {
  let id = nextRef
  nextRef += 1
  refs[id] = ShotRef(window: window, ox: ox, oy: oy, srcW: srcW, srcH: srcH, w: delivered.width, h: delivered.height, px: pixels(delivered))
  refOrder.append(id)
  while refOrder.count > REF_CAP { refs.removeValue(forKey: refOrder.removeFirst()) }
  return id
}

func blockMeans(_ px: [UInt8], _ stride: Int, _ x0: Int, _ y0: Int, _ w: Int, _ h: Int, _ nb: Int) -> [Double] {
  var m = [Double](repeating: 0, count: nb * nb * 3)
  for bj in 0..<nb {
    for bi in 0..<nb {
      let xa = x0 + bi * w / nb, ya = y0 + bj * h / nb
      var xb = x0 + (bi + 1) * w / nb, yb = y0 + (bj + 1) * h / nb
      if xb <= xa { xb = xa + 1 }
      if yb <= ya { yb = ya + 1 }
      var sr = 0.0, sg = 0.0, sb = 0.0, n = 0.0
      for y in ya..<yb {
        let o = y * stride
        for x in xa..<xb { let p = o + x * 4; if p + 2 < px.count { sr += Double(px[p]); sg += Double(px[p + 1]); sb += Double(px[p + 2]); n += 1 } }
      }
      let i = (bj * nb + bi) * 3
      if n > 0 { m[i] = sr / n; m[i + 1] = sg / n; m[i + 2] = sb / n }
    }
  }
  return m
}

/**
 * Refuses when the small area around the point (64x64 of the capture's image, compared in 8x8 block means so that scaling and
 * the caret do not matter) no longer looks like what the model saw. A capture older than the last REF_CAP passes.
 */
func guardShot(_ a: J) throws {
  guard let g = sub(a, "guard"), let r = refs[int(g, "ref", 0)] else { return }
  let cw = min(64, r.w), ch = min(64, r.h)
  let cx0 = max(0, min(r.w - cw, Int(numD(g, "x", 0).rounded()) - cw / 2)), cy0 = max(0, min(r.h - ch, Int(numD(g, "y", 0).rounded()) - ch / 2))
  let sx0 = Int((Double(cx0) * Double(r.srcW) / Double(r.w)).rounded(.down)), sx1 = min(r.srcW, Int((Double(cx0 + cw) * Double(r.srcW) / Double(r.w)).rounded(.up)))
  let sy0 = Int((Double(cy0) * Double(r.srcH) / Double(r.h)).rounded(.down)), sy1 = min(r.srcH, Int((Double(cy0 + ch) * Double(r.srcH) / Double(r.h)).rounded(.up)))
  var ga: J = ["region": rc(r.ox + sx0, r.oy + sy0, max(1, sx1 - sx0), max(1, sy1 - sy0))]
  if let w = r.window { ga["window"] = Int(w) }
  let fresh: Grabbed
  do { fresh = try grab(ga) } catch let e as Fail { throw Fail("refused: the screen changed since the capture (\(e.msg))") }
  let nb = max(1, min(8, min(cw, ch)))
  let now = blockMeans(pixels(fresh.img), fresh.img.bytesPerRow, 0, 0, fresh.img.width, fresh.img.height, nb)
  let was = blockMeans(r.px, r.w * 4, cx0, cy0, cw, ch, nb)
  var changed = 0
  var sum = 0.0
  for b in 0..<(nb * nb) {
    let d = max(abs(now[b * 3] - was[b * 3]), abs(now[b * 3 + 1] - was[b * 3 + 1]), abs(now[b * 3 + 2] - was[b * 3 + 2]))
    sum += d
    if d > 20 { changed += 1 }
  }
  if changed >= 2 || sum / Double(nb * nb) > 6 {
    throw Fail("refused: the screen changed around the point since the capture (\(changed) of \(nb * nb) blocks differ)")
  }
}

// ---------- marks (set-of-marks) ----------
let markPalette: [(CGFloat, CGFloat, CGFloat)] = [(230, 40, 40), (20, 110, 230), (20, 150, 60), (200, 90, 0), (150, 40, 190)]

/** Numbered boxes over the elements: rects come in screen units, the label is the mark's `n`. */
func drawMarks(_ c: CGContext, _ marks: [Any], _ ox: Int, _ oy: Int, _ srcW: Int, _ srcH: Int) {
  if marks.isEmpty { return }
  let kx = Double(c.width) / Double(srcW), ky = Double(c.height) / Double(srcH)
  let H = Double(c.height)
  let font = CTFontCreateWithName("Helvetica-Bold" as CFString, 9, nil)
  var k = 0
  c.saveGState()
  c.setShouldAntialias(false)
  for o in marks {
    guard let m = o as? J else { continue }
    let x = Int((Double(int(m, "x", 0) - ox) * kx).rounded()), y = Int((Double(int(m, "y", 0) - oy) * ky).rounded())
    let w = max(2, Int((Double(int(m, "w", 0)) * kx).rounded())), h = max(2, Int((Double(int(m, "h", 0)) * ky).rounded()))
    if x >= c.width || y >= c.height || x + w <= 0 || y + h <= 0 { continue }
    let p = markPalette[k % markPalette.count]
    k += 1
    let color = CGColor(srgbRed: p.0 / 255, green: p.1 / 255, blue: p.2 / 255, alpha: 1)
    c.setStrokeColor(color)
    c.setLineWidth(2)
    c.stroke(CGRect(x: Double(x), y: H - Double(y) - Double(h), width: Double(w), height: Double(h)))
    let label = String(int(m, "n", 0))
    let attr = NSAttributedString(string: label, attributes: [
      NSAttributedString.Key(kCTFontAttributeName as String): font,
      NSAttributedString.Key(kCTForegroundColorAttributeName as String): CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 1),
    ])
    let line = CTLineCreateWithAttributedString(attr)
    let tw = CTLineGetTypographicBounds(line, nil, nil, nil)
    let lw = Int(tw.rounded(.up)) + 2, lh = 11, lx = max(0, x), ly = max(0, y - lh)
    c.setFillColor(color)
    c.fill(CGRect(x: Double(lx), y: H - Double(ly) - Double(lh), width: Double(lw), height: Double(lh)))
    c.setShouldAntialias(true)
    c.textPosition = CGPoint(x: Double(lx) + 1, y: H - Double(ly) - Double(lh) + 2.5)
    CTLineDraw(line, c)
    c.setShouldAntialias(false)
  }
  c.restoreGState()
}

// ---------- screenshot ----------
func screenshot(_ a: J) throws -> J {
  var format = (str(a, "format") ?? "jpeg").lowercased()
  let mx = int(a, "max", 1568)
  let maxPixels = numD(a, "maxPixels", 1_150_000)
  let quality = min(100, max(1, int(a, "quality", 80)))
  let wantData = bool(a, "data", true)
  let t = DispatchTime.now()
  let g = try grab(a)
  let capMs = msSince(t)
  let bw = g.img.width, bh = g.img.height
  var scale = scaleFor(bw, bh, mx, maxPixels)
  guard let src = g.img.makeImage() else { throw Fail("could not read the capture") }
  var outp = g.img
  if scale < 1 {
    let nw = max(1, Int((Double(bw) * scale).rounded())), nh = max(1, Int((Double(bh) * scale).rounded()))
    outp = try resized(src, nw, nh)
  } else { scale = 1 }
  // The native capture as PNG, for the daemon's record (docs and the large replay); before the marks.
  var original: Any = NSNull()
  if bool(a, "original", false) { original = try encode(src, .png, quality: nil).base64EncodedString() }
  // The guard keeps the pixels as delivered, before the marks (a mark is not on the screen).
  let refId = keepRef(has(a, "window") ? try windowArg(a, "window") : nil, g.ox, g.oy, bw, bh, outp)
  drawMarks(outp, list(a, "marks"), g.ox, g.oy, bw, bh)
  guard let out = outp.makeImage() else { throw Fail("could not render the image") }
  let mime: String
  let bytes: Data
  if format == "png" { mime = "image/png"; bytes = try encode(out, .png, quality: nil) }
  else { format = "jpeg"; mime = "image/jpeg"; bytes = try encode(out, .jpeg, quality: Double(quality) / 100) }
  let ow = outp.width, oh = outp.height
  // A small JPEG of the delivered image (marks included) for the daemon's record of what the agent saw.
  var thumb: Any = NSNull()
  let thumbSide = int(a, "thumb", 0)
  if thumbSide > 0 {
    let ts = min(1.0, Double(thumbSide) / Double(max(ow, oh)))
    let tw = max(1, Int((Double(ow) * ts).rounded())), th = max(1, Int((Double(oh) * ts).rounded()))
    let tc = try resized(out, tw, th, quality: .medium)
    if let ti = tc.makeImage() { thumb = try encode(ti, .jpeg, quality: 0.6).base64EncodedString() }
  }
  return [
    "format": format, "mime": mime, "width": ow, "height": oh, "srcWidth": bw, "srcHeight": bh, "scale": dec(scale, 5),
    "origin": ["x": g.ox, "y": g.oy], "source": g.source, "pwOk": g.pwOk, "ref": refId,
    "bytes": bytes.count, "captureMs": round1(capMs), "totalMs": round1(msSince(t)),
    "base64": wantData ? bytes.base64EncodedString() as Any : NSNull(), "thumb": thumb, "original": original,
  ]
}

// ---------- windows ----------
struct Win { let id: CGWindowID; let title: String; let pid: Int; let owner: String; let bounds: CGRect; let layer: Int; let onScreen: Bool; let alpha: Double; let z: Int }

func windowList(all: Bool) -> [Win] {
  let opts: CGWindowListOption = all ? [.optionAll] : [.optionOnScreenOnly, .excludeDesktopElements]
  guard let raw = CGWindowListCopyWindowInfo(opts, kCGNullWindowID) as? [J] else { return [] }
  var z = 0
  return raw.compactMap { d in
    z += 1
    guard let id = (d[kCGWindowNumber as String] as? NSNumber)?.uint32Value else { return nil }
    var b = CGRect.zero
    if let bd = d[kCGWindowBounds as String] as? NSDictionary, let r = CGRect(dictionaryRepresentation: bd as CFDictionary) { b = r }
    return Win(id: id, title: d[kCGWindowName as String] as? String ?? "", pid: (d[kCGWindowOwnerPID as String] as? NSNumber)?.intValue ?? 0,
               owner: d[kCGWindowOwnerName as String] as? String ?? "?", bounds: b, layer: (d[kCGWindowLayer as String] as? NSNumber)?.intValue ?? 0,
               onScreen: (d[kCGWindowIsOnscreen as String] as? NSNumber)?.boolValue ?? false, alpha: (d[kCGWindowAlpha as String] as? NSNumber)?.doubleValue ?? 1, z: z)
  }
}

func frontPid() -> Int { onMain { Int(NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0) } }

/** The front window of the frontmost app: { window, title }. */
func foreground() -> J {
  let pid = frontPid()
  let w = windowList(all: false).first { $0.pid == pid && $0.layer == 0 }
  return ["window": Int(w?.id ?? 0), "title": w?.title ?? ""]
}

/** The top-level window under a point (the first normal window, front to back, whose frame contains it). */
func windowAt(_ x: Int, _ y: Int) -> CGWindowID {
  let p = CGPoint(x: Double(x) + 0.5, y: Double(y) + 0.5)
  return windowList(all: false).first { $0.layer == 0 && $0.alpha > 0 && $0.bounds.contains(p) }?.id ?? 0
}

func windows(_ a: J) -> J {
  let all = bool(a, "all", false)
  let tf = str(a, "title")?.lowercased()
  let fg = foreground()["window"] as? Int ?? 0
  var bundles: [Int: String] = [:]
  let out: [J] = windowList(all: all).compactMap { w in
    if !all && (w.layer != 0 || w.alpha <= 0 || w.bounds.width < 2 || w.bounds.height < 2) { return nil }
    if let tf = tf, !w.title.lowercased().contains(tf) { return nil }
    if bundles[w.pid] == nil { bundles[w.pid] = onMain { NSRunningApplication(processIdentifier: pid_t(w.pid))?.bundleIdentifier ?? "" } }
    return ["window": Int(w.id), "title": w.title, "class": bundles[w.pid] ?? "", "pid": w.pid, "process": w.owner,
            "rect": rc(w.bounds), "frame": rc(w.bounds), "visible": w.onScreen, "minimized": !w.onScreen,
            "cloaked": false, "foreground": Int(w.id) == fg, "z": w.z]
  }
  return ["windows": out, "count": out.count]
}

// ---------- keys (macOS virtual key codes, ANSI layout) ----------
let keyMap: [String: UInt16] = {
  var m: [String: UInt16] = [:]
  func add(_ vk: UInt16, _ names: String) { for n in names.split(separator: " ") { m[String(n)] = vk } }
  add(59, "ctrl control"); add(56, "shift"); add(58, "alt option menu"); add(55, "win windows meta super cmd command")
  add(36, "enter return"); add(48, "tab"); add(53, "esc escape"); add(49, "space spacebar")
  add(51, "backspace bksp"); add(117, "delete del"); add(114, "insert ins help")
  add(115, "home"); add(119, "end"); add(116, "pageup pgup prior"); add(121, "pagedown pgdn next")
  add(123, "left"); add(126, "up"); add(124, "right"); add(125, "down")
  add(57, "capslock caps"); add(71, "numlock clear")
  add(72, "volumeup"); add(73, "volumedown"); add(74, "mute")
  add(41, "; semicolon"); add(24, "= equal plus"); add(43, ", comma"); add(27, "- minus")
  add(47, ". period"); add(44, "/ slash"); add(50, "` backtick grave"); add(33, "[ lbracket")
  add(42, "\\ backslash"); add(30, "] rbracket"); add(39, "' quote")
  add(67, "multiply"); add(69, "add"); add(78, "subtract"); add(65, "decimal"); add(75, "divide")
  let letters: [(String, UInt16)] = [("a", 0), ("s", 1), ("d", 2), ("f", 3), ("h", 4), ("g", 5), ("z", 6), ("x", 7), ("c", 8), ("v", 9), ("b", 11), ("q", 12),
    ("w", 13), ("e", 14), ("r", 15), ("y", 16), ("t", 17), ("o", 31), ("u", 32), ("i", 34), ("p", 35), ("l", 37), ("j", 38), ("k", 40), ("n", 45), ("m", 46)]
  for (n, vk) in letters { m[n] = vk }
  let digits: [UInt16] = [29, 18, 19, 20, 21, 23, 22, 26, 28, 25]
  let pad: [UInt16] = [82, 83, 84, 85, 86, 87, 88, 89, 91, 92]
  for i in 0..<10 { m[String(i)] = digits[i]; m["numpad\(i)"] = pad[i] }
  let fkeys: [UInt16] = [122, 120, 99, 118, 96, 97, 98, 100, 101, 109, 103, 111, 105, 107, 113, 106, 64, 79, 80, 90]
  for i in 0..<fkeys.count { m["f\(i + 1)"] = fkeys[i] }
  return m
}()
/** Windows key names with no key on a Mac keyboard: refused with a clear word instead of "unknown key". */
let noMacKey: Set<String> = ["scrolllock", "printscreen", "prtsc", "pause", "break", "apps", "contextmenu", "medianext", "mediaprev", "mediaplay", "f21", "f22", "f23", "f24"]
let modFlag: [UInt16: CGEventFlags] = [59: .maskControl, 56: .maskShift, 58: .maskAlternate, 55: .maskCommand]
func isMod(_ vk: UInt16) -> Bool { modFlag[vk] != nil }

func parseKeys(_ s0: String) throws -> [UInt16] {
  var s = s0.trimmingCharacters(in: .whitespaces)
  if s == "+" { s = "plus" } else if s.hasSuffix("++") { s = String(s.dropLast()) + "plus" }
  var l: [UInt16] = []
  for raw in s.split(separator: "+", omittingEmptySubsequences: false) {
    let n = raw.trimmingCharacters(in: .whitespaces).lowercased()
    if n.isEmpty { continue }
    if noMacKey.contains(n) { throw Fail("key not available on macOS: \(n)") }
    guard let vk = keyMap[n] else { throw Fail("unknown key: \(raw.trimmingCharacters(in: .whitespaces))") }
    l.append(vk)
  }
  if l.isEmpty { throw Fail("no keys") }
  return l
}

func modsOf(_ a: J) throws -> [UInt16] {
  var l: [UInt16] = []
  for o in list(a, "modifiers") {
    let n = "\(o)".trimmingCharacters(in: .whitespaces).lowercased()
    guard let vk = keyMap[n], isMod(vk) else { throw Fail("unknown modifier: \(n)") }
    if !l.contains(vk) { l.append(vk) }
  }
  return l
}
func flagsOf(_ mods: [UInt16]) -> CGEventFlags { mods.reduce(CGEventFlags()) { $0.union(modFlag[$1] ?? []) } }

// ---------- input ----------
// Our own event source: a private state, so the person's held keys do not leak into what we post and ours do not stick.
let evSource = CGEventSource(stateID: .privateState)

func post(_ e: CGEvent?) throws {
  guard let e = e else { throw Fail("could not create the input event") }
  e.setIntegerValueField(.eventSourceUserData, value: SELF_MARK)
  e.post(tap: .cghidEventTap)
}
func pause(_ ms: Int) { if ms > 0 { usleep(useconds_t(ms * 1000)) } }

func cursor() -> J {
  let p = CGEvent(source: nil)?.location ?? .zero
  return ["x": Int(p.x.rounded(.down)), "y": Int(p.y.rounded(.down))]
}

struct Btn { let down: CGEventType; let up: CGEventType; let drag: CGEventType; let button: CGMouseButton; let number: Int64 }
func btn(_ name: String) throws -> Btn {
  switch name {
  case "left": return Btn(down: .leftMouseDown, up: .leftMouseUp, drag: .leftMouseDragged, button: .left, number: 0)
  case "right": return Btn(down: .rightMouseDown, up: .rightMouseUp, drag: .rightMouseDragged, button: .right, number: 1)
  case "middle": return Btn(down: .otherMouseDown, up: .otherMouseUp, drag: .otherMouseDragged, button: .center, number: 2)
  case "back": return Btn(down: .otherMouseDown, up: .otherMouseUp, drag: .otherMouseDragged, button: CGMouseButton(rawValue: 3)!, number: 3)
  case "forward": return Btn(down: .otherMouseDown, up: .otherMouseUp, drag: .otherMouseDragged, button: CGMouseButton(rawValue: 4)!, number: 4)
  default: throw Fail("unknown button: \(name) (left|right|middle|back|forward)")
  }
}

func pointOk(_ x: Int, _ y: Int) throws {
  let p = CGPoint(x: Double(x) + 0.5, y: Double(y) + 0.5)
  if !monitors().contains(where: { $0.bounds.contains(p) }) { throw Fail("point (\(x),\(y)) outside the virtual screen") }
}
func expectAt(_ a: J, _ x: Int, _ y: Int, _ when: String) throws {
  if has(a, "expect"), windowAt(x, y) != (try windowArg(a, "expect")) { throw Fail("refused: the window under the point is not the expected one\(when)") }
}

func mouse(_ type: CGEventType, _ x: Int, _ y: Int, _ b: Btn, flags: CGEventFlags = [], clicks: Int64 = 0) throws {
  let e = CGEvent(mouseEventSource: evSource, mouseType: type, mouseCursorPosition: CGPoint(x: x, y: y), mouseButton: b.button)
  e?.flags = flags
  if b.number > 2 { e?.setIntegerValueField(.mouseEventButtonNumber, value: b.number) }
  if clicks > 0 { e?.setIntegerValueField(.mouseEventClickState, value: clicks) }
  try post(e)
}
func moveTo(_ x: Int, _ y: Int, flags: CGEventFlags = []) throws {
  try mouse(.mouseMoved, x, y, try btn("left"), flags: flags)
}
func keyEvent(_ vk: UInt16, _ down: Bool, _ flags: CGEventFlags) throws {
  let e = CGEvent(keyboardEventSource: evSource, virtualKey: vk, keyDown: down)
  e?.flags = flags
  try post(e)
}

func click(_ a: J) throws -> J {
  let x = int(a, "x", 0), y = int(a, "y", 0)
  let name = (str(a, "button") ?? "left").lowercased()
  let times = min(3, max(1, int(a, "times", 1)))
  let b = try btn(name)
  let flags = flagsOf(try modsOf(a))
  try pointOk(x, y); try expectAt(a, x, y, ""); try guardShot(a); try needAccessibility()
  let t = DispatchTime.now()
  try moveTo(x, y, flags: flags); pause(25)
  try expectAt(a, x, y, " (it changed before the click)")
  for i in 1...times {
    try mouse(b.down, x, y, b, flags: flags, clicks: Int64(i)); pause(15)
    try mouse(b.up, x, y, b, flags: flags, clicks: Int64(i))
    if i < times { pause(60) }
  }
  pause(40)
  return ["x": x, "y": y, "button": name, "times": times, "cursor": cursor(), "ms": Int(msSince(t).rounded())]
}

func move(_ a: J) throws -> J {
  let x = int(a, "x", 0), y = int(a, "y", 0)
  try pointOk(x, y); try guardShot(a); try needAccessibility()
  try moveTo(x, y); pause(15)
  return ["cursor": cursor()]
}

func mouseButton(_ a: J, _ pressed: Bool) throws -> J {
  let name = (str(a, "button") ?? "left").lowercased()
  let b = try btn(name)
  try needAccessibility()
  var x: Int, y: Int
  if has(a, "x") && has(a, "y") {
    x = int(a, "x", 0); y = int(a, "y", 0)
    try pointOk(x, y); try guardShot(a)
    try moveTo(x, y); pause(15)
  } else { let c = cursor(); x = c["x"] as! Int; y = c["y"] as! Int }
  try mouse(pressed ? b.down : b.up, x, y, b, clicks: 1)
  return ["button": name, "pressed": pressed, "cursor": cursor()]
}

func drag(_ a: J) throws -> J {
  let raw = list(a, "path")
  if raw.count < 2 { throw Fail("drag needs a path of at least 2 points") }
  if raw.count > 256 { throw Fail("drag path has more than 256 points") }
  var pts: [(Int, Int)] = []
  for o in raw {
    guard let p = o as? J else { throw Fail("path point must be {x,y}") }
    let px = int(p, "x", 0), py = int(p, "y", 0)
    try pointOk(px, py)
    pts.append((px, py))
  }
  try guardShot(a); try needAccessibility()
  let name = (str(a, "button") ?? "left").lowercased()
  let b = try btn(name)
  let stepMs = max(1, int(a, "stepMs", 6))
  let flags = flagsOf(try modsOf(a))
  let t = DispatchTime.now()
  var pressed = false
  var last = pts[0]
  defer { if pressed { try? mouse(b.up, last.0, last.1, b, flags: flags, clicks: 1) } }
  try moveTo(pts[0].0, pts[0].1, flags: flags); pause(30)
  try mouse(b.down, pts[0].0, pts[0].1, b, flags: flags, clicks: 1); pressed = true; pause(30)
  for i in 1..<pts.count {
    let (fx, fy) = pts[i - 1], (tx, ty) = pts[i]
    let dist = (Double(tx - fx) * Double(tx - fx) + Double(ty - fy) * Double(ty - fy)).squareRoot()
    let steps = max(1, Int((dist / 24).rounded(.up)))
    for s in 1...steps {
      last = (fx + Int((Double(tx - fx) * Double(s) / Double(steps)).rounded()), fy + Int((Double(ty - fy) * Double(s) / Double(steps)).rounded()))
      try mouse(b.drag, last.0, last.1, b, flags: flags, clicks: 1)
      pause(stepMs)
    }
  }
  pause(40)
  return ["button": name, "points": pts.count, "cursor": cursor(), "ms": Int(msSince(t).rounded())]
}

/** dy > 0 scrolls down, dx > 0 scrolls right; the unit is one wheel notch (three lines, as Windows does by default). */
func scroll(_ a: J) throws -> J {
  let dx = int(a, "dx", 0), dy = int(a, "dy", 0)
  if abs(dx) > 200 || abs(dy) > 200 { throw Fail("scroll is limited to 200 notches per axis") }
  try needAccessibility()
  if has(a, "x") && has(a, "y") {
    let x = int(a, "x", 0), y = int(a, "y", 0)
    try pointOk(x, y); try guardShot(a)
    try moveTo(x, y); pause(20)
  }
  let flags = flagsOf(try modsOf(a))
  for _ in 0..<abs(dy) {
    let e = CGEvent(scrollWheelEvent2Source: evSource, units: .line, wheelCount: 1, wheel1: Int32(dy > 0 ? -3 : 3), wheel2: 0, wheel3: 0)
    e?.flags = flags
    try post(e)
  }
  for _ in 0..<abs(dx) {
    let e = CGEvent(scrollWheelEvent2Source: evSource, units: .line, wheelCount: 2, wheel1: 0, wheel2: Int32(dx > 0 ? -3 : 3), wheel3: 0)
    e?.flags = flags
    try post(e)
  }
  pause(30)
  return ["dx": dx, "dy": dy, "cursor": cursor()]
}

/** Keyboard actions refuse when `expect` names a window that is not the one in front, and say which one is. */
func requireForeground(_ a: J) throws -> J {
  let f = foreground()
  if has(a, "expect"), (f["window"] as? Int ?? 0) != Int(try windowArg(a, "expect")) {
    throw Fail("refused: foreground window is not the expected one (in front: window \(f["window"] ?? 0) \"\(f["title"] ?? "")\")")
  }
  return f
}

func typeText(_ a: J) throws -> J {
  let text = str(a, "text") ?? ""
  let delay = int(a, "delayMs", 0)
  _ = try requireForeground(a)
  try needAccessibility()
  var sent = 0
  var units = Array(text.utf16)
  var i = 0
  while i < units.count {
    let u = units[i]
    if u == 13 { i += 1; continue }   // \r
    if u == 10 || u == 9 {
      let vk: UInt16 = u == 10 ? 36 : 48
      try keyEvent(vk, true, []); try keyEvent(vk, false, [])
      sent += 1; i += 1
    } else {
      // One unicode string per key event; a surrogate pair goes whole (and counts two units, as on Windows).
      let n = (UTF16.isLeadSurrogate(u) && i + 1 < units.count) ? 2 : 1
      for down in [true, false] {
        let e = CGEvent(keyboardEventSource: evSource, virtualKey: 0, keyDown: down)
        e?.flags = []
        units.withUnsafeMutableBufferPointer { b in e?.keyboardSetUnicodeString(stringLength: n, unicodeString: b.baseAddress! + i) }
        try post(e)
      }
      sent += n; i += n
    }
    if delay > 0 { pause(delay) }
  }
  return ["chars": sent]
}

func key(_ a: J) throws -> J {
  let keys = try parseKeys(str(a, "keys") ?? "")
  let onlyDown = bool(a, "down", false), onlyUp = bool(a, "up", false), dry = bool(a, "dry", false)
  if onlyDown && onlyUp { throw Fail("key: down and up are exclusive") }
  let repeatN = min(200, max(1, int(a, "repeat", 1)))
  let hold = min(30.0, max(0.0, numD(a, "hold", 0)))
  let fg = try requireForeground(a)
  // The plan: (vk, down, flags after the event). Posted in order; `dry` returns it instead.
  var planned: [(UInt16, Bool, CGEventFlags)] = []
  var held = CGEventFlags()
  func plan(_ vks: [UInt16], up: Bool, into l: inout [(UInt16, Bool, CGEventFlags)]) {
    for vk in (up ? vks.reversed() : vks) {
      if let f = modFlag[vk] { if up { held.remove(f) } else { held.insert(f) } }
      l.append((vk, !up, held))
    }
  }
  let describe = { (l: [(UInt16, Bool, CGEventFlags)]) -> [J] in l.map { ["vk": Int($0.0), "scan": 0, "flags": $0.1 ? 0 : 2] } }
  if !dry { try needAccessibility() }
  let send = { (l: [(UInt16, Bool, CGEventFlags)]) throws in for e in l { try keyEvent(e.0, e.1, e.2) } }
  if onlyDown || onlyUp {
    var one: [(UInt16, Bool, CGEventFlags)] = []
    plan(keys, up: onlyUp, into: &one)
    if dry { return ["events": describe(one)] }
    try send(one)
    return [onlyDown ? "down" : "up": keys.count, "foreground": fg]
  }
  let mods = keys.filter(isMod), mains = keys.filter { !isMod($0) }
  var modsHeld = false
  do {
    if mains.isEmpty {
      var d: [(UInt16, Bool, CGEventFlags)] = [], u: [(UInt16, Bool, CGEventFlags)] = []
      plan(mods, up: false, into: &d); plan(mods, up: true, into: &u)
      planned = d + u
      if !dry { modsHeld = true; try send(d); pause(hold > 0 ? Int(hold * 1000) : 30); try send(u); modsHeld = false }
    } else {
      for r in 0..<repeatN {
        var ev: [(UInt16, Bool, CGEventFlags)] = []
        if r == 0 { plan(mods, up: false, into: &ev) }
        plan(mains, up: false, into: &ev)
        if hold > 0 { planned += ev; if !dry { modsHeld = !mods.isEmpty; try send(ev); pause(Int(hold * 1000)) }; ev = [] }
        plan(mains, up: true, into: &ev)
        if r == repeatN - 1 { plan(mods, up: true, into: &ev) }
        planned += ev
        if !dry { modsHeld = !mods.isEmpty && r < repeatN - 1; try send(ev); if r < repeatN - 1 { pause(30) } }
      }
    }
  } catch {
    if modsHeld { for vk in mods.reversed() { try? keyEvent(vk, false, []) } }
    throw error
  }
  if dry { return ["events": describe(planned)] }
  return ["keys": keys.count, "repeat": repeatN, "hold": dec(hold, 3), "foreground": fg]
}

// ---------- accessibility (AXUIElement: the UI Automation of macOS) ----------
// Every element op speaks the vocabulary of executor.ps1: `role` is a UI Automation control type name (Button, Edit, MenuItem,
// CheckBox, ListItem, TabItem, Text...), `patterns` are UIA pattern names (Invoke, Value, Toggle, SelectionItem,
// ExpandCollapse, ScrollItem...), `toggle`/`expanded` use the UIA state names. The raw AX role (and subrole) goes in `class`.
// Ids are "eN", stable per element for the life of the executor (an AXUIElement is CFEqual to itself across reads).

/** The window id (CGWindowID) behind an AX window: the private call every window manager uses; 0 when unknown. */
let axGetWindow: (@convention(c) (AXUIElement, UnsafeMutablePointer<CGWindowID>) -> AXError)? = {
  guard let s = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "_AXUIElementGetWindow") else { return nil }
  return unsafeBitCast(s, to: (@convention(c) (AXUIElement, UnsafeMutablePointer<CGWindowID>) -> AXError).self)
}()
func windowIdOf(_ el: AXUIElement) -> CGWindowID {
  var id: CGWindowID = 0
  if let f = axGetWindow, f(el, &id) == .success { return id }
  return 0
}

let GONE = "the element is gone (the window changed): run elements again"

func axAttr(_ el: AXUIElement, _ name: String) -> AnyObject? {
  var v: CFTypeRef?
  return AXUIElementCopyAttributeValue(el, name as CFString, &v) == .success ? v : nil
}
func axSettable(_ el: AXUIElement, _ name: String) -> Bool {
  var b: DarwinBoolean = false
  return AXUIElementIsAttributeSettable(el, name as CFString, &b) == .success && b.boolValue
}
func axActions(_ el: AXUIElement) -> [String] {
  var names: CFArray?
  return AXUIElementCopyActionNames(el, &names) == .success ? (names as? [String] ?? []) : []
}
func axSet(_ el: AXUIElement, _ name: String, _ v: AnyObject) throws {
  let r = AXUIElementSetAttributeValue(el, name as CFString, v)
  if r == .invalidUIElement { throw Fail(GONE) }
  if r != .success { throw Fail("could not set \(name) (AXError \(r.rawValue))") }
}
func axDo(_ el: AXUIElement, _ action: String) throws {
  let r = AXUIElementPerformAction(el, action as CFString)
  if r == .invalidUIElement { throw Fail(GONE) }
  if r != .success { throw Fail("\(action) failed (AXError \(r.rawValue))") }
}

/** Many attributes in one round trip to the app; the ones the element lacks are left out. */
func axFetch(_ el: AXUIElement, _ names: [String]) throws -> [String: AnyObject] {
  var out: CFArray?
  let r = AXUIElementCopyMultipleAttributeValues(el, names as CFArray, AXCopyMultipleAttributeOptions(rawValue: 0), &out)
  if r == .invalidUIElement { throw Fail(GONE) }
  if r == .cannotComplete { throw Fail("the app does not answer accessibility requests (busy, hung or a modal dialog open)") }
  guard r == .success, let arr = out as? [AnyObject] else { return [:] }
  var d: [String: AnyObject] = [:]
  for (i, v) in arr.enumerated() where i < names.count {
    if v is NSNull { continue }
    if CFGetTypeID(v) == AXValueGetTypeID() && AXValueGetType(v as! AXValue) == .axError { continue }
    d[names[i]] = v
  }
  return d
}

func axString(_ v: AnyObject?) -> String? {
  guard let v = v else { return nil }
  if let s = v as? String { return s }
  if let a = v as? NSAttributedString { return a.string }
  if let n = v as? NSNumber { return isBool(n) ? (n.boolValue ? "1" : "0") : n.stringValue }
  if let u = v as? URL { return u.absoluteString }
  return nil
}
func axRect(_ pos: AnyObject?, _ size: AnyObject?) -> CGRect? {
  guard let pos = pos, let size = size, CFGetTypeID(pos) == AXValueGetTypeID(), CFGetTypeID(size) == AXValueGetTypeID() else { return nil }
  var p = CGPoint.zero, s = CGSize.zero
  guard AXValueGetValue(pos as! AXValue, .cgPoint, &p), AXValueGetValue(size as! AXValue, .cgSize, &s) else { return nil }
  return CGRect(origin: p, size: s)
}
func axFrame(_ el: AXUIElement) -> CGRect? { axRect(axAttr(el, kAXPositionAttribute), axAttr(el, kAXSizeAttribute)) }

/** AX role (and subrole) -> the UI Automation control type name executor.ps1 reports. */
func uiaRole(_ role: String, _ sub: String) -> String {
  switch sub {
  case "AXTabButton": return "TabItem"
  case "AXOutlineRow": return "TreeItem"
  case "AXSearchField", "AXSecureTextField": return "Edit"
  case "AXDialog", "AXSystemDialog", "AXFloatingWindow", "AXStandardWindow": if role == "AXWindow" { return "Window" }
  default: break
  }
  switch role {
  case "AXWindow", "AXSheet", "AXDrawer": return "Window"
  case "AXButton", "AXMenuButton", "AXColorWell", "AXDisclosureTriangle": return "Button"
  case "AXPopUpButton", "AXComboBox": return "ComboBox"
  case "AXCheckBox": return "CheckBox"
  case "AXRadioButton": return "RadioButton"
  case "AXTextField", "AXSecureTextField", "AXTextArea", "AXDateField", "AXTimeField": return "Edit"
  case "AXStaticText", "AXHeading", "AXListMarker": return "Text"
  case "AXImage": return "Image"
  case "AXLink": return "Hyperlink"
  case "AXList": return "List"
  case "AXRow", "AXDockItem": return "ListItem"
  case "AXCell": return "DataItem"
  case "AXTable", "AXGrid": return "Table"
  case "AXOutline", "AXBrowser": return "Tree"
  case "AXColumn": return "Header"
  case "AXMenuBar": return "MenuBar"
  case "AXMenuBarItem", "AXMenuItem": return "MenuItem"
  case "AXMenu": return "Menu"
  case "AXToolbar": return "ToolBar"
  case "AXTabGroup": return "Tab"
  case "AXGroup", "AXRadioGroup", "AXGenericElement", "AXSplitGroup": return "Group"
  case "AXScrollArea", "AXLayoutArea", "AXMatte", "AXRuler": return "Pane"
  case "AXScrollBar": return "ScrollBar"
  case "AXSlider": return "Slider"
  case "AXIncrementor", "AXStepper": return "Spinner"
  case "AXProgressIndicator", "AXBusyIndicator", "AXLevelIndicator", "AXRelevanceIndicator": return "ProgressBar"
  case "AXSplitter": return "Separator"
  case "AXValueIndicator", "AXGrowArea": return "Thumb"
  case "AXWebArea": return "Document"
  case "AXHelpTag": return "ToolTip"
  default: return "Custom"
  }
}
/** The role names `find` accepts: the UIA control types (any case), or a raw AX role ("AXTextArea"). */
let uiaRoles: [String] = ["AppBar", "Button", "Calendar", "CheckBox", "ComboBox", "Custom", "DataGrid", "DataItem", "Document", "Edit", "Group",
  "Header", "HeaderItem", "Hyperlink", "Image", "List", "ListItem", "Menu", "MenuBar", "MenuItem", "Pane", "ProgressBar", "RadioButton",
  "ScrollBar", "SemanticZoom", "Separator", "Slider", "Spinner", "SplitButton", "StatusBar", "Tab", "TabItem", "Table", "Text", "Thumb",
  "TitleBar", "ToolBar", "ToolTip", "Tree", "TreeItem", "Window"]
func roleArg(_ role: String) throws -> (uia: String?, ax: String?) {
  let r = role.trimmingCharacters(in: .whitespaces)
  if r.hasPrefix("AX") { return (nil, r) }
  if let u = uiaRoles.first(where: { $0.lowercased() == r.lowercased() }) { return (u, nil) }
  throw Fail("unknown role '\(r)' (Button, Edit, MenuItem, CheckBox, ListItem, TabItem, Text, ... or a raw AX role like AXTextArea)")
}

// The element cache: id <-> element, bounded (a long-lived executor must not keep every element it ever saw).
final class AXKey: Hashable {
  let el: AXUIElement
  init(_ e: AXUIElement) { el = e }
  func hash(into h: inout Hasher) { h.combine(CFHash(el)) }
  static func == (a: AXKey, b: AXKey) -> Bool { CFEqual(a.el, b.el) }
}
enum AXIds {
  static let lock = NSLock()
  nonisolated(unsafe) static var byId: [String: AXUIElement] = [:]
  nonisolated(unsafe) static var idOf: [AXKey: String] = [:]
  nonisolated(unsafe) static var next = 1
  static func id(_ el: AXUIElement) -> String {
    lock.lock(); defer { lock.unlock() }
    let k = AXKey(el)
    if let id = idOf[k] { return id }
    let id = "e\(next)"
    next += 1
    idOf[k] = id
    byId[id] = el
    return id
  }
  static func el(_ id: String) -> AXUIElement? { lock.lock(); defer { lock.unlock() }; return byId[id] }
  static func trim() { lock.lock(); if byId.count > 20000 { byId.removeAll(); idOf.removeAll() }; lock.unlock() }
}

/** Runs an AX walk on its own thread with a deadline: a hung app or a modal dialog must not hang the request loop. */
func onWorker<T>(_ timeoutMs: Int, _ f: @escaping () throws -> T) throws -> T {
  let sem = DispatchSemaphore(value: 0)
  let box = Box<T>()
  let t = Thread { do { box.v = try f() } catch { box.e = error }; sem.signal() }
  t.stackSize = 8 << 20
  t.start()
  if sem.wait(timeout: .now() + .milliseconds(max(1, timeoutMs))) == .timedOut {
    throw Fail("operation exceeded \(timeoutMs) ms (target app hung or modal dialog open)")
  }
  if let e = box.e { throw e }
  guard let v = box.v else { throw Fail("no result") }
  return v
}

/**
 * Chromium and Electron build their accessibility tree only for a client that asks: AXManualAccessibility (Electron, and
 * Chromium) or AXEnhancedUserInterface (Chrome and its kin) on the application element. Once per process; true when it was
 * turned on just now (the tree may still be a bare shell for a moment).
 */
var axOnPids = Set<pid_t>()
let axOnLock = NSLock()
func chromiumLike(_ pid: pid_t) -> Bool {
  guard let url = onMain({ NSRunningApplication(processIdentifier: pid)?.bundleURL }) else { return false }
  let fw = (try? FileManager.default.contentsOfDirectory(atPath: url.appendingPathComponent("Contents/Frameworks").path)) ?? []
  return fw.contains { n in ["Electron", "Chrom", "Edge", "Brave", "Vivaldi", "Opera"].contains { n.contains($0) } }
}
func enableTree(_ pid: pid_t) -> Bool {
  axOnLock.lock()
  let fresh = axOnPids.insert(pid).inserted
  axOnLock.unlock()
  if !fresh { return false }
  let app = AXUIElementCreateApplication(pid)
  let manual = AXUIElementSetAttributeValue(app, "AXManualAccessibility" as CFString, kCFBooleanTrue) == .success
  if chromiumLike(pid) {
    if !manual { _ = AXUIElementSetAttributeValue(app, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue) }
    return true
  }
  return false
}

/** The AX window of a window id, with its entry in the window list. */
func axWindow(_ id: CGWindowID) throws -> (AXUIElement, Win) {
  guard let w = windowList(all: true).first(where: { $0.id == id }) else { throw Fail("invalid window \(id): no such window") }
  let app = AXUIElementCreateApplication(pid_t(w.pid))
  let wins = axAttr(app, kAXWindowsAttribute) as? [AXUIElement] ?? []
  if let el = wins.first(where: { windowIdOf($0) == id }) { return (el, w) }
  if let el = wins.first(where: { axFrame($0).map { $0.equalTo(w.bounds) } ?? false }) { return (el, w) }
  throw Fail("window \(id) (\(w.owner)) has no accessibility element (not a standard window, or on another Space)")
}

/** The window an op names, or the focused window of the frontmost app. */
func targetWindow(_ a: J) throws -> (AXUIElement, CGWindowID, pid_t) {
  if has(a, "window") {
    let id = try windowArg(a, "window")
    let (el, w) = try axWindow(id)
    return (el, id, pid_t(w.pid))
  }
  let pid = pid_t(frontPid())
  if pid == 0 { throw Fail("no foreground window") }
  let app = AXUIElementCreateApplication(pid)
  if let v = axAttr(app, kAXFocusedWindowAttribute), CFGetTypeID(v) == AXUIElementGetTypeID() {
    let el = v as! AXUIElement
    return (el, windowIdOf(el), pid)
  }
  let fg = foreground()["window"] as? Int ?? 0
  if fg == 0 { throw Fail("no foreground window") }
  let (el, _) = try axWindow(CGWindowID(fg))
  return (el, CGWindowID(fg), pid)
}

let NODE_ATTRS: [String] = [kAXRoleAttribute, kAXSubroleAttribute, kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute,
  kAXPositionAttribute, kAXSizeAttribute, kAXEnabledAttribute, kAXFocusedAttribute, kAXIdentifierAttribute, kAXSelectedAttribute,
  kAXExpandedAttribute, "AXDisclosing", kAXChildrenAttribute, kAXTitleUIElementAttribute]

struct Walk { var count = 0; var cut = 0; let maxDepth: Int; let maxNodes: Int }

/** One element as executor.ps1 reports it (UIA vocabulary), and its AX children for the walk. */
func describe(_ el: AXUIElement, clip: CGRect, screen: CGRect) throws -> (J, [AXUIElement], CGRect, String, String) {
  let f = try axFetch(el, NODE_ATTRS)
  let role = f[kAXRoleAttribute] as? String ?? "AXUnknown", subrole = f[kAXSubroleAttribute] as? String ?? ""
  let uia = uiaRole(role, subrole)
  var d: J = ["id": AXIds.id(el), "role": uia]
  // Name: the title, else the description, else the text of a static text, else the title of the element that labels it.
  var name = (f[kAXTitleAttribute] as? String) ?? ""
  if name.isEmpty { name = (f[kAXDescriptionAttribute] as? String) ?? "" }
  if name.isEmpty && role == "AXStaticText" { name = axString(f[kAXValueAttribute]) ?? "" }
  if name.isEmpty, let t = f[kAXTitleUIElementAttribute], CFGetTypeID(t) == AXUIElementGetTypeID() {
    let lab = t as! AXUIElement
    name = (axAttr(lab, kAXTitleAttribute) as? String) ?? axString(axAttr(lab, kAXValueAttribute)) ?? ""
  }
  d["name"] = name
  d["automationId"] = (f[kAXIdentifierAttribute] as? String) ?? ""
  d["class"] = subrole.isEmpty ? role : "\(role)/\(subrole)"
  let frame = axRect(f[kAXPositionAttribute], f[kAXSizeAttribute])
  if let r = frame { d["rect"] = rc(r) }
  let enabled = (f[kAXEnabledAttribute] as? NSNumber)?.boolValue ?? true
  d["enabled"] = enabled
  var offscreen = true
  if let r = frame, r.width > 0, r.height > 0 { offscreen = !r.intersects(clip) || !r.intersects(screen) }
  d["offscreen"] = offscreen
  if (f[kAXFocusedAttribute] as? NSNumber)?.boolValue == true { d["focused"] = true }
  // Patterns, from the element's actions and settable attributes.
  let acts = axActions(el)
  let value = f[kAXValueAttribute]
  let numeric = (value as? NSNumber).map { !isBool($0) } ?? false
  var pats: [String] = []
  let isToggle = role == "AXCheckBox"
  let isSelItem = role == "AXRadioButton" || ((role == "AXRow" || role == "AXCell") && f[kAXSelectedAttribute] != nil)
  let isExpand = role == "AXDisclosureTriangle" || role == "AXPopUpButton" || role == "AXComboBox" || f["AXDisclosing"] != nil || f[kAXExpandedAttribute] != nil
  if acts.contains(kAXPressAction as String) && !isToggle && role != "AXRadioButton" && role != "AXDisclosureTriangle" { pats.append("Invoke") }
  let valueSettable = axSettable(el, kAXValueAttribute)
  if valueSettable && !numeric && !isToggle && role != "AXRadioButton" && role != "AXDisclosureTriangle" { pats.append("Value") }
  if isToggle { pats.append("Toggle") }
  if isExpand { pats.append("ExpandCollapse") }
  if isSelItem { pats.append("SelectionItem") }
  if role == "AXScrollArea" { pats.append("Scroll") }
  if acts.contains("AXScrollToVisible") { pats.append("ScrollItem") }
  if numeric && ["AXSlider", "AXScrollBar", "AXIncrementor", "AXProgressIndicator", "AXLevelIndicator", "AXValueIndicator"].contains(role) { pats.append("RangeValue") }
  if role == "AXTextArea" || role == "AXTextField" || role == "AXWebArea" { pats.append("Text") }
  if uia == "Window" { pats.append("Window") }
  d["patterns"] = pats
  let password = role == "AXSecureTextField" || subrole == "AXSecureTextField"
  if password { d["password"] = true }
  else if pats.contains("Value") || pats.contains("RangeValue") || uia == "Edit" { if let s = axString(value) { d["value"] = s } }
  if isToggle { let n = (value as? NSNumber)?.intValue ?? 0; d["toggle"] = n == 1 ? "On" : n == 2 ? "Indeterminate" : "Off" }
  if isSelItem {
    if let s = f[kAXSelectedAttribute] as? NSNumber { d["selected"] = s.boolValue }
    else if role == "AXRadioButton" { d["selected"] = ((value as? NSNumber)?.intValue ?? 0) == 1 }
  }
  if isExpand {
    var open: Bool? = (f["AXDisclosing"] as? NSNumber)?.boolValue ?? (f[kAXExpandedAttribute] as? NSNumber)?.boolValue
    if open == nil && role == "AXDisclosureTriangle" { open = ((value as? NSNumber)?.intValue ?? 0) == 1 }
    d["expanded"] = (open ?? false) ? "Expanded" : "Collapsed"
  }
  // What the children are clipped by: scroll areas and windows cut what lies outside them.
  var inner = clip
  if let r = frame, role == "AXScrollArea" || uia == "Window" { inner = clip.intersection(r) }
  let kids = f[kAXChildrenAttribute] as? [AXUIElement] ?? []
  return (d, kids, inner, role, uia)
}

func node(_ el: AXUIElement, _ depth: Int, _ w: inout Walk, clip: CGRect, screen: CGRect) throws -> J {
  w.count += 1
  var (d, kids, inner, _, _) = try describe(el, clip: clip, screen: screen)
  if depth < w.maxDepth {
    var out: [J] = []
    for k in kids {
      if w.count >= w.maxNodes { w.cut += 1; break }
      do { out.append(try node(k, depth + 1, &w, clip: inner, screen: screen)) }
      catch let e as Fail where e.msg == GONE { continue }   // a child that vanished mid-walk is skipped, not fatal
    }
    if !out.isEmpty { d["children"] = out }
  } else if !kids.isEmpty { d["hasMore"] = true }
  return d
}

func elements(_ a: J) throws -> J {
  let maxDepth = int(a, "maxDepth", 5), maxNodes = int(a, "maxNodes", 400)
  try needAccessibility()
  AXIds.trim()
  let root: AXUIElement
  var win: CGWindowID = 0
  var fresh = false
  if has(a, "id") {
    guard let e = AXIds.el(str(a, "id") ?? "") else { throw Fail("unknown id") }
    root = e
  } else {
    let (el, id, pid) = try targetWindow(a)
    root = el; win = id
    fresh = enableTree(pid)
  }
  let screen = virtualRect(monitors())
  let clip = axFrame(root) ?? screen
  return try onWorker(int(a, "timeoutMs", 10000)) {
    var w = Walk(maxDepth: maxDepth, maxNodes: maxNodes)
    var tree = try node(root, 0, &w, clip: clip, screen: screen)
    // A Chromium window answers the first query with a bare shell while its tree is being built: ask once more.
    if fresh && w.count <= 6 {
      usleep(800_000)
      w = Walk(maxDepth: maxDepth, maxNodes: maxNodes)
      tree = try node(root, 0, &w, clip: clip, screen: screen)
    }
    return ["root": tree, "window": Int(win), "count": w.count, "truncated": w.cut > 0] as J
  }
}

/** The first element of a window (or the foreground one) whose name contains `name` and/or has the role `role`, in tree order. */
func find(_ a: J) throws -> J {
  let name = str(a, "name")?.lowercased(), role = try str(a, "role").map(roleArg)
  if name == nil && role == nil { throw Fail("find needs a name or a role") }
  try needAccessibility()
  let (root, win, pid) = try targetWindow(a)
  _ = enableTree(pid)
  let screen = virtualRect(monitors())
  let clip0 = axFrame(root) ?? screen
  return try onWorker(int(a, "timeoutMs", 8000)) {
    var checked = 0
    // Depth first in document order (what a person reads top to bottom), bounded.
    var stack: [(AXUIElement, CGRect)] = []
    let (_, rootKids, rootClip, _, _) = try describe(root, clip: clip0, screen: screen)
    for k in rootKids.reversed() { stack.append((k, rootClip)) }
    while let (el, clip) = stack.popLast() {
      if checked >= 20000 { break }
      guard let (d, kids, inner, axRole, uia) = try? describe(el, clip: clip, screen: screen) else { continue }
      checked += 1
      var match = true
      if let r = role { match = r.uia != nil ? uia == r.uia : axRole == r.ax }
      if match, let n = name { match = ((d["name"] as? String) ?? "").lowercased().contains(n) }
      if match {
        var e = d
        if !kids.isEmpty { e["hasMore"] = true }
        return ["found": true, "window": Int(win), "checked": checked, "element": e] as J
      }
      for k in kids.reversed() { stack.append((k, inner)) }
    }
    return ["found": false, "window": Int(win), "checked": checked] as J
  }
}

func act(_ a: J) throws -> J {
  let id = str(a, "id") ?? ""
  guard let el = AXIds.el(id) else { throw Fail("unknown id '\(id)': run elements first") }
  let action = (str(a, "action") ?? "invoke").lowercased(), val = str(a, "value") ?? ""
  try needAccessibility()
  let state: Any = try onWorker(int(a, "timeoutMs", 4000)) { () throws -> Any in
    let role = axAttr(el, kAXRoleAttribute) as? String ?? ""
    if role.isEmpty && axAttr(el, kAXSubroleAttribute) == nil && axFrame(el) == nil { throw Fail(GONE) }
    let acts = axActions(el)
    func need(_ ok: Bool, _ what: String) throws { if !ok { throw Fail("this element does not support '\(what)' (see its actions in elements)") } }
    switch action {
    case "invoke":
      try need(acts.contains(kAXPressAction as String), "invoke")
      try axDo(el, kAXPressAction)
      return NSNull()
    case "set":
      try need(axAttr(el, kAXValueAttribute) != nil || axSettable(el, kAXValueAttribute), "set_value")
      if !axSettable(el, kAXValueAttribute) { throw Fail("this element is read-only") }
      let cur = axAttr(el, kAXValueAttribute)
      if let n = cur as? NSNumber, !isBool(n) {
        guard let x = Double(val.trimmingCharacters(in: .whitespaces)) else { throw Fail("this element takes a number") }
        try axSet(el, kAXValueAttribute, NSNumber(value: x))
      } else { try axSet(el, kAXValueAttribute, val as CFString) }
      let password = role == "AXSecureTextField" || (axAttr(el, kAXSubroleAttribute) as? String) == "AXSecureTextField"
      return password ? NSNull() : (axString(axAttr(el, kAXValueAttribute)) as Any? ?? NSNull())
    case "toggle":
      try need(role == "AXCheckBox" && acts.contains(kAXPressAction as String), "toggle")
      try axDo(el, kAXPressAction)
      usleep(30_000)
      let n = (axAttr(el, kAXValueAttribute) as? NSNumber)?.intValue ?? 0
      return n == 1 ? "On" : n == 2 ? "Indeterminate" : "Off"
    case "select":
      if role == "AXRadioButton" { try need(acts.contains(kAXPressAction as String), "select"); try axDo(el, kAXPressAction) }
      else { try need(axSettable(el, kAXSelectedAttribute), "select"); try axSet(el, kAXSelectedAttribute, kCFBooleanTrue) }
      usleep(30_000)
      let sel = (axAttr(el, kAXSelectedAttribute) as? NSNumber)?.boolValue ?? (((axAttr(el, kAXValueAttribute) as? NSNumber)?.intValue ?? 0) == 1)
      return sel ? "selected" : "not selected"
    case "expand", "collapse":
      let want = action == "expand"
      if axSettable(el, "AXDisclosing") { try axSet(el, "AXDisclosing", want as CFBoolean) }
      else if axSettable(el, kAXExpandedAttribute) { try axSet(el, kAXExpandedAttribute, want as CFBoolean) }
      else if role == "AXDisclosureTriangle" {
        let open = ((axAttr(el, kAXValueAttribute) as? NSNumber)?.intValue ?? 0) == 1
        if open != want { try axDo(el, kAXPressAction) }
      } else if want && (role == "AXPopUpButton" || role == "AXComboBox" || acts.contains(kAXShowMenuAction as String)) {
        try axDo(el, acts.contains(kAXShowMenuAction as String) ? kAXShowMenuAction : kAXPressAction)
      } else if !want, let menu = (axAttr(el, kAXChildrenAttribute) as? [AXUIElement])?.first(where: { (axAttr($0, kAXRoleAttribute) as? String) == "AXMenu" }) {
        try axDo(menu, kAXCancelAction)
      } else { try need(false, action) }
      usleep(60_000)
      let open = (axAttr(el, "AXDisclosing") as? NSNumber)?.boolValue ?? (axAttr(el, kAXExpandedAttribute) as? NSNumber)?.boolValue
        ?? (role == "AXDisclosureTriangle" ? ((axAttr(el, kAXValueAttribute) as? NSNumber)?.intValue ?? 0) == 1 : want)
      return open ? "Expanded" : "Collapsed"
    case "scroll_into_view":
      try need(acts.contains("AXScrollToVisible"), "scroll_into_view")
      try axDo(el, "AXScrollToVisible")
      return NSNull()
    case "focus":
      // As UIA SetFocus: the element's window comes to the front with the element focused.
      if let w = axAttr(el, kAXWindowAttribute), CFGetTypeID(w) == AXUIElementGetTypeID() {
        var pid: pid_t = 0
        AXUIElementGetPid(el, &pid)
        _ = AXUIElementSetAttributeValue(AXUIElementCreateApplication(pid), kAXFrontmostAttribute as CFString, kCFBooleanTrue)
        _ = AXUIElementPerformAction(w as! AXUIElement, kAXRaiseAction as CFString)
      }
      if role == "AXWindow" { try axDo(el, kAXRaiseAction) } else { try axSet(el, kAXFocusedAttribute, kCFBooleanTrue) }
      return NSNull()
    default:
      throw Fail("unknown action: \(action)")
    }
  }
  usleep(60_000)
  return ["action": action, "state": state]
}

/** Brings a window to the front: un-minimizes it, makes its app frontmost and raises it. */
func focusWindow(_ a: J) throws -> J {
  let id = try windowArg(a, "window")
  try needAccessibility()
  let (el, w) = try axWindow(id)
  if (axAttr(el, kAXMinimizedAttribute) as? NSNumber)?.boolValue == true { try? axSet(el, kAXMinimizedAttribute, kCFBooleanFalse) }
  let pid = pid_t(w.pid)
  let app = AXUIElementCreateApplication(pid)
  let front = AXUIElementSetAttributeValue(app, kAXFrontmostAttribute as CFString, kCFBooleanTrue) == .success
  let activated = onMain { NSRunningApplication(processIdentifier: pid)?.activate(options: []) ?? false }
  _ = AXUIElementPerformAction(el, kAXRaiseAction as CFString)
  _ = AXUIElementSetAttributeValue(el, kAXMainAttribute as CFString, kCFBooleanTrue)
  var fg = false
  for _ in 0..<12 {
    if (foreground()["window"] as? Int ?? 0) == Int(id) { fg = true; break }
    pause(50)
  }
  return ["foreground": fg, "returned": front || activated, "attached": false]
}

/** Presses the window's close button, as a person would (the app may still ask to save: a sheet appears on the window). */
func closeWindow(_ a: J) throws -> J {
  let id = try windowArg(a, "window")
  try needAccessibility()
  let (el, _) = try axWindow(id)
  guard let b = axAttr(el, kAXCloseButtonAttribute), CFGetTypeID(b) == AXUIElementGetTypeID() else {
    return ["posted": false, "reason": "the window has no close button"]
  }
  return ["posted": AXUIElementPerformAction(b as! AXUIElement, kAXPressAction as CFString) == .success]
}

func hit(_ a: J) -> J {
  let id = windowAt(int(a, "x", 0), int(a, "y", 0))
  let title = id == 0 ? "" : (windowList(all: false).first { $0.id == id }?.title ?? "")
  return ["window": Int(id), "title": title]
}

// ---------- clipboard (NSPasteboard, on the main thread) ----------
var savedClip: [[NSPasteboard.PasteboardType: Data]]? = nil

func clipboard(_ a: J) throws -> J {
  let mode = str(a, "mode") ?? "read", text = str(a, "text") ?? ""
  return try onMain { () throws -> J in
    let pb = NSPasteboard.general
    switch mode {
    case "read":
      let t = pb.string(forType: .string)
      return ["text": t as Any? ?? NSNull(), "hasText": t != nil, "formats": (pb.types ?? []).map { $0.rawValue }]
    case "write":
      pb.clearContents()
      if !pb.setString(text, forType: .string) { throw Fail("could not write the clipboard") }
      return ["written": text.utf16.count]
    case "save":
      var items: [[NSPasteboard.PasteboardType: Data]] = []
      var copied = 0
      for it in pb.pasteboardItems ?? [] {
        var d: [NSPasteboard.PasteboardType: Data] = [:]
        for ty in it.types { if let data = it.data(forType: ty) { d[ty] = data; copied += 1 } }
        items.append(d)
      }
      savedClip = items
      return ["formats": (pb.types ?? []).map { $0.rawValue }, "copied": copied]
    case "restore":
      guard let items = savedClip else { throw Fail("nothing saved") }
      pb.clearContents()
      if !items.isEmpty {
        let objs: [NSPasteboardItem] = items.map { d in let it = NSPasteboardItem(); for (ty, data) in d { it.setData(data, forType: ty) }; return it }
        pb.writeObjects(objs)
      }
      return ["restored": items.reduce(0) { $0 + $1.count }]
    case "clear":
      pb.clearContents()
      return ["cleared": true]
    default:
      throw Fail("unknown clipboard mode: \(mode)")
    }
  }
}

// ---------- open (NSWorkspace, like the Run box) ----------
/** Words of an args string, honoring double and single quotes. */
func argWords(_ s: String) -> [String] {
  var out: [String] = [], cur = "", q: Character? = nil, any = false
  for ch in s {
    if let qq = q { if ch == qq { q = nil } else { cur.append(ch) }; continue }
    if ch == "\"" || ch == "'" { q = ch; any = true; continue }
    if ch == " " || ch == "\t" { if any || !cur.isEmpty { out.append(cur); cur = ""; any = false }; continue }
    cur.append(ch)
  }
  if any || !cur.isEmpty { out.append(cur) }
  return out
}
func expandPath(_ p: String) -> String { (p as NSString).expandingTildeInPath }
func appByName(_ name: String) -> URL? {
  let n = name.hasSuffix(".app") ? name : name + ".app"
  let fm = FileManager.default
  let home = fm.homeDirectoryForCurrentUser.path
  for dir in ["/Applications", "/System/Applications", "/System/Applications/Utilities", "/Applications/Utilities", "\(home)/Applications",
              "/System/Library/CoreServices", "/System/Library/CoreServices/Applications"] {
    let p = "\(dir)/\(n)"
    if fm.fileExists(atPath: p) { return URL(fileURLWithPath: p) }
  }
  return nil
}
func inPath(_ name: String) -> String? {
  if name.contains("/") { return FileManager.default.isExecutableFile(atPath: name) ? name : nil }
  for dir in (ProcessInfo.processInfo.environment["PATH"] ?? "/usr/bin:/bin:/usr/sbin:/sbin").split(separator: ":") {
    let p = "\(dir)/\(name)"
    var isDir: ObjCBool = false
    if FileManager.default.fileExists(atPath: p, isDirectory: &isDir), !isDir.boolValue, FileManager.default.isExecutableFile(atPath: p) { return p }
  }
  return nil
}

/**
 * Opens what `target` names, as the Run box of Windows does: an address (scheme://, mailto:), a file or folder (its default
 * app), an app (a .app path, a bundle id or an app name like "TextEdit"), or a program in PATH. For an app, `args` that are all
 * existing paths or addresses are opened WITH that app (like "notepad file.txt"); other args are its launch arguments.
 * `cwd` applies to a PATH program; `verb` has no macOS meaning and is ignored. Reports the process and the windows that appeared.
 */
func open(_ a: J) throws -> J {
  let target = (str(a, "target") ?? "").trimmingCharacters(in: .whitespaces)
  if target.isEmpty { throw Fail("open: target is required") }
  let args = str(a, "args").map(argWords) ?? []
  let waitMs = min(15000, max(0, int(a, "waitMs", 3000)))
  let before = Set(windowList(all: false).map { $0.id })
  let cfg = NSWorkspace.OpenConfiguration()
  cfg.activates = true
  var app: NSRunningApplication? = nil
  var proc: Process? = nil
  let fm = FileManager.default
  let path = expandPath(target)
  let isURL = target.range(of: "^[a-zA-Z][a-zA-Z0-9+.-]*:", options: .regularExpression) != nil && !fm.fileExists(atPath: path)
  var appURL: URL? = nil
  if isURL {
    guard let u = URL(string: target) else { throw Fail("open: not a valid address: \(target)") }
    app = try waitFor("opening \(target)") { done in NSWorkspace.shared.open(u, configuration: cfg) { r, e in done(r, e) } }
  } else if fm.fileExists(atPath: path) {
    if path.hasSuffix(".app") { appURL = URL(fileURLWithPath: path) }
    else { app = try waitFor("opening \(target)") { done in NSWorkspace.shared.open(URL(fileURLWithPath: path), configuration: cfg) { r, e in done(r, e) } } }
  } else if let u = onMain({ NSWorkspace.shared.urlForApplication(withBundleIdentifier: target) }) ?? appByName(target) {
    appURL = u
  } else if let exe = inPath(target) {
    let p = Process()
    p.executableURL = URL(fileURLWithPath: exe)
    p.arguments = args
    if let cwd = str(a, "cwd") { p.currentDirectoryURL = URL(fileURLWithPath: expandPath(cwd)) }
    p.standardInput = FileHandle.nullDevice; p.standardOutput = FileHandle.nullDevice; p.standardError = FileHandle.nullDevice
    do { try p.run() } catch { throw Fail("open: could not start \(exe): \(error.localizedDescription)") }
    proc = p
  } else {
    throw Fail("open: nothing named '\(target)' (an app, a file, an address, a bundle id or a program in PATH)")
  }
  if let au = appURL {
    let docs = args.compactMap { w -> URL? in
      if fm.fileExists(atPath: expandPath(w)) { return URL(fileURLWithPath: expandPath(w)) }
      if w.range(of: "^[a-zA-Z][a-zA-Z0-9+.-]*://", options: .regularExpression) != nil { return URL(string: w) }
      return nil
    }
    if !args.isEmpty && docs.count == args.count {
      app = try waitFor("opening with \(au.lastPathComponent)") { done in NSWorkspace.shared.open(docs, withApplicationAt: au, configuration: cfg) { r, e in done(r, e) } }
    } else {
      cfg.arguments = args
      app = try waitFor("opening \(au.lastPathComponent)") { done in NSWorkspace.shared.openApplication(at: au, configuration: cfg) { r, e in done(r, e) } }
    }
  }
  var fresh: [J] = []
  let t = DispatchTime.now()
  while waitMs > 0 {
    pause(150)
    fresh = (windows([:])["windows"] as? [J] ?? []).filter { w in !before.contains(CGWindowID(w["window"] as? Int ?? 0)) }
    if !fresh.isEmpty || msSince(t) >= Double(waitMs) { break }
  }
  if let p = proc {
    let exited = !p.isRunning
    return ["started": true, "pid": Int(p.processIdentifier), "process": p.executableURL?.lastPathComponent ?? NSNull(), "exited": exited,
            "exitCode": exited ? Int(p.terminationStatus) : NSNull(), "windows": fresh]
  }
  let info: (Int, String?, Bool) = onMain { (Int(app?.processIdentifier ?? 0), app?.localizedName, app?.isTerminated ?? false) }
  return ["started": true, "pid": info.0 > 0 ? info.0 : NSNull(), "process": info.1 ?? NSNull(), "exited": info.2, "exitCode": NSNull(), "windows": fresh]
}

// ---------- loop ----------
func dispatch(_ op: String, _ a: J, _ quit: inout Bool) throws -> Any {
  switch op {
  case "ping":
    return ["pong": true, "protocol": 1, "pid": Int(myPid), "bootMs": bootMs.rounded(), "dpi": "macos-points", "hook": Tap.state,
            "platform": "darwin", "permissions": ["screenRecording": screenRecordingOk(), "accessibility": accessibilityOk()], "responsible": responsibleApp]
  case "input": return ["hook": Tap.state, "idleMs": Tap.idleMs()]
  case "displays": return displays()
  case "screenshot": return try screenshot(a)
  case "cursor": return cursor()
  case "click": return try click(a)
  case "move": return try move(a)
  case "drag": return try drag(a)
  case "mouse_down": return try mouseButton(a, true)
  case "mouse_up": return try mouseButton(a, false)
  case "scroll": return try scroll(a)
  case "type": return try typeText(a)
  case "key": return try key(a)
  case "windows": return windows(a)
  case "elements": return try elements(a)
  case "find": return try find(a)
  case "open": return try open(a)
  case "act": return try act(a)
  case "clipboard": return try clipboard(a)
  case "focus": return try focusWindow(a)
  case "hit": return hit(a)
  case "close": return try closeWindow(a)
  case "quit": quit = true; return ["bye": true]
  default:
    throw Fail("unknown op: \(op)")
  }
}

func write(_ resp: J) {
  var data = (try? JSONSerialization.data(withJSONObject: resp, options: [.withoutEscapingSlashes])) ?? Data("{\"id\":null,\"ok\":false,\"error\":\"could not encode the answer\"}".utf8)
  data.append(0x0A)
  FileHandle.standardOutput.write(data)
}

func run() {
  while let line = readLine(strippingNewline: true) {
    if line.trimmingCharacters(in: .whitespaces).isEmpty { continue }
    let t = DispatchTime.now()
    var resp: J = [:]
    var quit = false
    var id: Any = NSNull()
    do {
      guard let req = try JSONSerialization.jsonObject(with: Data(line.utf8)) as? J else { throw Fail("request must be a JSON object") }
      id = req["id"] ?? NSNull()
      let res = try autoreleasepool { try dispatch(req["op"] as? String ?? "", sub(req, "args") ?? [:], &quit) }
      resp = ["id": id, "ok": true, "result": res]
    } catch let e as Fail {
      resp = ["id": id, "ok": false, "error": e.msg]
    } catch {
      resp = ["id": id, "ok": false, "error": "\(error)"]
    }
    resp["ms"] = round1(msSince(t))
    write(resp)
    if quit { break }
  }
  exit(0)
}

setvbuf(stdout, nil, _IOFBF, 1 << 16)
Tap.start()
bootMs = msSince(bootClock)
let reader = Thread { run() }
reader.name = "requests"
reader.stackSize = 8 << 20
reader.start()
RunLoop.main.run()
