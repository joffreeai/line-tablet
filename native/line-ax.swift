// line-ax: accessibility (AX), input-event (CGEvent) and pasteboard primitives for line-desktop.
//
// Usage: line-ax COMMAND [JSON | -]
// The arguments are one JSON object, given in argv or, with "-", on stdin.
// Prints one JSON object and exits 0 when "ok" is true, 1 otherwise.
//
// This helper only reports and acts. Every decision (is it safe, is it the right chat,
// does the text match) lives in the Node code under lib/, which CI tests without a Mac.
// It uses the raw AX API, never System Events, so a locked screen shows up as an error
// instead of a hang.

import AppKit
import ApplicationServices
import CryptoKit
import Foundation
import IOKit
import Vision

let lineBundleID = "jp.naver.line.mac"
let panelServiceBundleID = "com.apple.appkit.xpc.openAndSavePanelService"
let helperVersion = "4"

// MARK: - Output and arguments

func emit(_ object: [String: Any]) -> Never {
  var o = object
  if o["ok"] == nil { o["ok"] = true }
  let data = (try? JSONSerialization.data(withJSONObject: o, options: [.sortedKeys]))
    ?? Data(#"{"ok":false,"code":"HELPER_JSON","message":"could not encode the output"}"#.utf8)
  FileHandle.standardOutput.write(data)
  FileHandle.standardOutput.write(Data("\n".utf8))
  exit(o["ok"] as? Bool == true ? 0 : 1)
}

func fail(_ code: String, _ message: String, _ extra: [String: Any] = [:]) -> Never {
  var o = extra
  o["ok"] = false
  o["code"] = code
  o["message"] = message
  emit(o)
}

struct Args {
  let raw: [String: Any]
  func string(_ k: String) -> String? { raw[k] as? String }
  func int(_ k: String) -> Int? { (raw[k] as? NSNumber)?.intValue }
  func double(_ k: String) -> Double? { (raw[k] as? NSNumber)?.doubleValue }
  func bool(_ k: String, _ fallback: Bool = false) -> Bool { (raw[k] as? Bool) ?? fallback }
  func strings(_ k: String) -> [String] { (raw[k] as? [Any])?.compactMap { $0 as? String } ?? [] }
  func dict(_ k: String) -> [String: Any]? { raw[k] as? [String: Any] }
  func array(_ k: String) -> [Any]? { raw[k] as? [Any] }
  func need(_ k: String) -> String {
    guard let s = string(k) else { fail("USAGE", "missing argument: \(k)") }
    return s
  }
  func needDouble(_ k: String) -> Double {
    guard let d = double(k) else { fail("USAGE", "missing number: \(k)") }
    return d
  }
}

func readArgs() -> (String, Args) {
  let argv = CommandLine.arguments
  guard argv.count >= 2 else { fail("USAGE", "usage: line-ax COMMAND [JSON | -]") }
  let raw: Data
  if argv.count < 3 {
    raw = Data()
  } else if argv[2] == "-" {
    raw = FileHandle.standardInput.readDataToEndOfFile()
  } else {
    raw = Data(argv[2].utf8)
  }
  if raw.isEmpty { return (argv[1], Args(raw: [:])) }
  guard let obj = (try? JSONSerialization.jsonObject(with: raw)) as? [String: Any] else {
    fail("USAGE", "the arguments must be one JSON object")
  }
  return (argv[1], Args(raw: obj))
}

func now() -> Double { Date().timeIntervalSince1970 }

func pause(_ seconds: Double) {
  // Spinning the run loop (instead of sleeping) keeps NSWorkspace and the pasteboard current.
  RunLoop.current.run(until: Date(timeIntervalSinceNow: seconds))
}

// MARK: - AX basics

func attribute(_ e: AXUIElement, _ name: String) -> CFTypeRef? {
  var value: CFTypeRef?
  guard AXUIElementCopyAttributeValue(e, name as CFString, &value) == .success else { return nil }
  return value
}

func asElement(_ v: CFTypeRef?) -> AXUIElement? {
  guard let v = v, CFGetTypeID(v) == AXUIElementGetTypeID() else { return nil }
  return (v as! AXUIElement)
}

func elements(_ v: CFTypeRef?) -> [AXUIElement] {
  guard let v = v, CFGetTypeID(v) == CFArrayGetTypeID() else { return [] }
  return (v as! [AnyObject]).compactMap { asElement($0) }
}

func children(_ e: AXUIElement) -> [AXUIElement] { elements(attribute(e, "AXChildren")) }

func text(_ e: AXUIElement, _ name: String) -> String? {
  guard let v = attribute(e, name) else { return nil }
  if let s = v as? String { return s }
  if let a = v as? NSAttributedString { return a.string }
  return nil
}

func flag(_ e: AXUIElement, _ name: String) -> Bool? {
  guard let v = attribute(e, name) else { return nil }
  if CFGetTypeID(v) == CFBooleanGetTypeID() { return CFBooleanGetValue((v as! CFBoolean)) }
  return (v as? NSNumber)?.boolValue
}

func asAXValue(_ v: CFTypeRef?, _ type: AXValueType) -> AXValue? {
  guard let v = v, CFGetTypeID(v) == AXValueGetTypeID() else { return nil }
  let av = v as! AXValue
  return AXValueGetType(av) == type ? av : nil
}

func axPoint(_ v: CFTypeRef?) -> CGPoint? {
  guard let av = asAXValue(v, .cgPoint) else { return nil }
  var p = CGPoint.zero
  return AXValueGetValue(av, .cgPoint, &p) ? p : nil
}

func axSize(_ v: CFTypeRef?) -> CGSize? {
  guard let av = asAXValue(v, .cgSize) else { return nil }
  var s = CGSize.zero
  return AXValueGetValue(av, .cgSize, &s) ? s : nil
}

func axRect(_ v: CFTypeRef?) -> CGRect? {
  guard let av = asAXValue(v, .cgRect) else { return nil }
  var r = CGRect.zero
  return AXValueGetValue(av, .cgRect, &r) ? r : nil
}

func frame(_ e: AXUIElement) -> CGRect? {
  guard let p = axPoint(attribute(e, "AXPosition")), let s = axSize(attribute(e, "AXSize")) else { return nil }
  return CGRect(origin: p, size: s)
}

func rectJSON(_ r: CGRect) -> [String: Double] {
  ["x": Double(r.minX), "y": Double(r.minY), "w": Double(r.width), "h": Double(r.height)]
}

func pid(of e: AXUIElement) -> pid_t {
  var p: pid_t = 0
  AXUIElementGetPid(e, &p)
  return p
}

func render(_ v: CFTypeRef) -> Any {
  if let s = v as? String { return s }
  if let a = v as? NSAttributedString { return a.string }
  if CFGetTypeID(v) == CFBooleanGetTypeID() { return CFBooleanGetValue((v as! CFBoolean)) }
  if let n = v as? NSNumber { return n.doubleValue }
  if let p = axPoint(v) { return ["x": Double(p.x), "y": Double(p.y)] }
  if let s = axSize(v) { return ["w": Double(s.width), "h": Double(s.height)] }
  if let r = axRect(v) { return rectJSON(r) }
  if let u = v as? URL { return u.absoluteString }
  if CFGetTypeID(v) == CFArrayGetTypeID() { return ["count": (v as! [AnyObject]).count] }
  if let e = asElement(v) { return ["element": text(e, "AXRole") ?? "?"] }
  return String(describing: v)
}

func summary(_ e: AXUIElement, values: Bool) -> [String: Any] {
  var d: [String: Any] = ["role": text(e, "AXRole") ?? ""]
  let named: [(String, String)] = [
    ("subrole", "AXSubrole"), ("title", "AXTitle"), ("description", "AXDescription"),
    ("help", "AXHelp"), ("identifier", "AXIdentifier"), ("placeholder", "AXPlaceholderValue"),
  ]
  for (key, attr) in named {
    if let s = text(e, attr), !s.isEmpty { d[key] = s }
  }
  if values, let v = attribute(e, "AXValue") { d["value"] = render(v) }
  if let f = frame(e) { d["frame"] = rectJSON(f) }
  if flag(e, "AXEnabled") == false { d["enabled"] = false }
  if flag(e, "AXFocused") == true { d["focused"] = true }
  if flag(e, "AXSelected") == true { d["selected"] = true }
  return d
}

func regexMatch(_ pattern: String, _ s: String?) -> Bool {
  guard let s = s, let rx = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else { return false }
  return rx.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) != nil
}

// A matcher is a JSON object; every key it has must hold. Unknown keys are an error,
// so a typo cannot turn a matcher into "match everything".
let matcherKeys: Set<String> = [
  "role", "subrole", "title", "titleRe", "description", "descriptionRe", "help", "helpRe",
  "identifier", "value", "valueRe", "anyTextRe", "nth",
]

func checkMatcher(_ m: [String: Any]) {
  let unknown = Set(m.keys).subtracting(matcherKeys)
  if !unknown.isEmpty { fail("USAGE", "unknown matcher keys: \(unknown.sorted().joined(separator: ", "))") }
}

func matches(_ e: AXUIElement, _ m: [String: Any]) -> Bool {
  if let r = m["role"] as? String, text(e, "AXRole") != r { return false }
  if let r = m["subrole"] as? String, text(e, "AXSubrole") != r { return false }
  if let t = m["title"] as? String, text(e, "AXTitle") != t { return false }
  if let t = m["titleRe"] as? String, !regexMatch(t, text(e, "AXTitle")) { return false }
  if let t = m["description"] as? String, text(e, "AXDescription") != t { return false }
  if let t = m["descriptionRe"] as? String, !regexMatch(t, text(e, "AXDescription")) { return false }
  if let t = m["help"] as? String, text(e, "AXHelp") != t { return false }
  if let t = m["helpRe"] as? String, !regexMatch(t, text(e, "AXHelp")) { return false }
  if let t = m["identifier"] as? String, text(e, "AXIdentifier") != t { return false }
  if let t = m["value"] as? String, text(e, "AXValue") != t { return false }
  if let t = m["valueRe"] as? String, !regexMatch(t, text(e, "AXValue")) { return false }
  if let t = m["anyTextRe"] as? String {
    let hit = ["AXTitle", "AXDescription", "AXValue", "AXHelp"].contains { regexMatch(t, text(e, $0)) }
    if !hit { return false }
  }
  return true
}

// A path is a list of steps from a window: a child index, or a matcher plus "nth"
// (the nth child that matches; like AppleScript's "text area 1 of splitter group 1").
func resolve(_ root: AXUIElement, _ steps: [Any]) -> (AXUIElement, [Int])? {
  var cur = root
  var indices: [Int] = []
  for step in steps {
    let kids = children(cur)
    if let m = step as? [String: Any] {
      checkMatcher(m)
      let nth = (m["nth"] as? NSNumber)?.intValue ?? 0
      var seen = 0
      var found: Int? = nil
      for (i, k) in kids.enumerated() where matches(k, m) {
        if seen == nth { found = i; break }
        seen += 1
      }
      guard let i = found else { return nil }
      cur = kids[i]
      indices.append(i)
    } else if let n = step as? NSNumber {
      let i = n.intValue
      guard i >= 0, i < kids.count else { return nil }
      cur = kids[i]
      indices.append(i)
    } else {
      return nil
    }
  }
  return (cur, indices)
}

// MARK: - Apps and windows

func lineApplication() -> NSRunningApplication? {
  NSRunningApplication.runningApplications(withBundleIdentifier: lineBundleID).first
}

func appElement(_ p: pid_t) -> AXUIElement {
  let a = AXUIElementCreateApplication(p)
  AXUIElementSetMessagingTimeout(a, 3)
  return a
}

func axWindows(_ app: AXUIElement) -> [AXUIElement] { elements(attribute(app, "AXWindows")) }

func windowInfo(_ w: AXUIElement, index: Int) -> [String: Any] {
  var d = summary(w, values: false)
  d["index"] = index
  if flag(w, "AXMain") == true { d["main"] = true }
  if flag(w, "AXMinimized") == true { d["minimized"] = true }
  if flag(w, "AXModal") == true { d["modal"] = true }
  let kids = children(w)
  d["childCount"] = kids.count
  d["sheets"] = kids.filter { text($0, "AXRole") == "AXSheet" }.count
  return d
}

// Windows are numbered among the AXWindows entries whose role is AXWindow.
func realWindows(_ app: AXUIElement) -> [AXUIElement] {
  axWindows(app).filter { text($0, "AXRole") == "AXWindow" }
}

func selectWindow(_ app: AXUIElement, _ sel: [String: Any]?) -> AXUIElement? {
  let wins = realWindows(app)
  guard let sel = sel else { return asElement(attribute(app, "AXMainWindow")) ?? wins.first }
  if let i = (sel["index"] as? NSNumber)?.intValue { return i >= 0 && i < wins.count ? wins[i] : nil }
  if let t = sel["title"] as? String { return wins.first { text($0, "AXTitle") == t } }
  if let re = sel["titleRe"] as? String { return wins.first { regexMatch(re, text($0, "AXTitle")) } }
  if sel["focused"] as? Bool == true { return asElement(attribute(app, "AXFocusedWindow")) }
  if sel["main"] as? Bool == true { return asElement(attribute(app, "AXMainWindow")) }
  return nil
}

func focusedApplication() -> (pid: pid_t, bundleID: String?, name: String?)? {
  let sys = AXUIElementCreateSystemWide()
  AXUIElementSetMessagingTimeout(sys, 3)
  if let app = asElement(attribute(sys, "AXFocusedApplication")) {
    let p = pid(of: app)
    let ra = NSRunningApplication(processIdentifier: p)
    return (p, ra?.bundleIdentifier, ra?.localizedName)
  }
  if let ra = NSWorkspace.shared.frontmostApplication {
    return (ra.processIdentifier, ra.bundleIdentifier, ra.localizedName)
  }
  return nil
}

struct Target {
  let pid: pid_t
  let app: AXUIElement
  let window: AXUIElement
  let element: AXUIElement
  let path: [Int]
}

func lineTarget(_ a: Args) -> Target {
  guard AXIsProcessTrusted() else { fail("NOPERM", "Accessibility permission is off for this process") }
  guard let line = lineApplication() else { fail("NOLINE", "LINE is not running") }
  let app = appElement(line.processIdentifier)
  guard let win = selectWindow(app, a.dict("window")) else {
    fail("NO_WINDOW", "no LINE window matches", ["windows": realWindows(app).enumerated().map { windowInfo($1, index: $0) }])
  }
  guard let (el, path) = resolve(win, a.array("path") ?? []) else {
    fail("NO_ELEMENT", "no element at the given path")
  }
  return Target(pid: line.processIdentifier, app: app, window: win, element: el, path: path)
}

// MARK: - Session state

func hidIdleSeconds() -> Double? {
  let service = IOServiceGetMatchingService(kIOMainPortDefault, IOServiceMatching("IOHIDSystem"))
  guard service != 0 else { return nil }
  defer { IOObjectRelease(service) }
  guard let prop = IORegistryEntryCreateCFProperty(service, "HIDIdleTime" as CFString, kCFAllocatorDefault, 0)?.takeRetainedValue() else {
    return nil
  }
  if let n = prop as? NSNumber { return n.doubleValue / 1_000_000_000 }
  if let d = prop as? Data, d.count >= 8 {
    let v = d.withUnsafeBytes { $0.loadUnaligned(as: UInt64.self) }
    return Double(v) / 1_000_000_000
  }
  return nil
}

func probe() -> [String: Any] {
  var out: [String: Any] = ["now": now(), "helperVersion": helperVersion]
  out["accessibility"] = AXIsProcessTrusted()
  out["screenRecording"] = CGPreflightScreenCaptureAccess()
  let session = (CGSessionCopyCurrentDictionary() as? [String: Any]) ?? [:]
  out["session"] = [
    "available": !session.isEmpty,
    "locked": (session["CGSSessionScreenIsLocked"] as? NSNumber)?.boolValue ?? false,
    "onConsole": (session["kCGSSessionOnConsoleKey"] as? NSNumber)?.boolValue ?? true,
  ]
  out["display"] = ["asleep": CGDisplayIsAsleep(CGMainDisplayID()) != 0]
  out["idleSeconds"] = hidIdleSeconds() ?? -1
  if let f = focusedApplication() {
    out["frontmost"] = ["pid": Int(f.pid), "bundleId": f.bundleID ?? "", "name": f.name ?? ""]
  }
  var line: [String: Any] = ["running": false]
  if let ra = lineApplication() {
    line["running"] = true
    line["pid"] = Int(ra.processIdentifier)
    line["hidden"] = ra.isHidden
    if AXIsProcessTrusted() {
      let app = appElement(ra.processIdentifier)
      line["frontmost"] = flag(app, "AXFrontmost") ?? false
      line["windows"] = axWindows(app).enumerated().map { windowInfo($1, index: $0) }
    }
  }
  out["line"] = line
  return out
}

// MARK: - Input events

func eventSource() -> CGEventSource? { CGEventSource(stateID: .hidSystemState) }

func modifierFlags(_ names: [String]) -> CGEventFlags {
  var f: CGEventFlags = []
  for n in names {
    switch n {
    case "cmd": f.insert(.maskCommand)
    case "shift": f.insert(.maskShift)
    case "alt", "option": f.insert(.maskAlternate)
    case "ctrl", "control": f.insert(.maskControl)
    default: fail("USAGE", "unknown modifier: \(n)")
    }
  }
  return f
}

// Keyboard events go to whichever app is in front, so callers pass the pid that must be
// in front; the check happens right before the event is posted.
func requireFront(_ a: Args) {
  guard let want = a.int("requireFrontPid") else { return }
  let have = focusedApplication()?.pid ?? -1
  if Int(have) != want {
    fail("NOT_FRONT", "the expected app is not in front", ["frontPid": Int(have)])
  }
}

func postKey(_ code: CGKeyCode, _ flags: CGEventFlags) {
  let src = eventSource()
  guard let down = CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: true),
        let up = CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: false) else {
    fail("EVENT_FAILED", "could not create a key event")
  }
  down.flags = flags
  up.flags = flags
  down.post(tap: .cghidEventTap)
  usleep(40_000)
  up.post(tap: .cghidEventTap)
}

func postMouse(_ type: CGEventType, _ p: CGPoint, _ button: CGMouseButton, _ clickState: Int64, _ flags: CGEventFlags) {
  guard let e = CGEvent(mouseEventSource: eventSource(), mouseType: type, mouseCursorPosition: p, mouseButton: button) else {
    fail("EVENT_FAILED", "could not create a mouse event")
  }
  e.setIntegerValueField(.mouseEventClickState, value: clickState)
  e.flags = flags
  e.post(tap: .cghidEventTap)
}

// The bundle ID of a running app. macOS can fail to name one for a moment (27 Dec 2026: a click on
// LINE was refused as "not on LINE", with LINE's own process id), so the path of its program is
// asked next: that needs no other process to answer.
func bundleID(_ pid: pid_t) -> String {
  if let id = NSRunningApplication(processIdentifier: pid)?.bundleIdentifier { return id }
  var buffer = [CChar](repeating: 0, count: 4 * Int(MAXPATHLEN))
  guard proc_pidpath(pid, &buffer, UInt32(buffer.count)) > 0 else { return "" }
  let program = String(cString: buffer)
  guard let app = program.range(of: ".app/", options: .backwards) else { return "" }
  return Bundle(path: program[..<app.lowerBound] + ".app")?.bundleIdentifier ?? ""
}

// What is under a point: used to make sure a click lands on LINE (or its file picker).
func elementAt(_ p: CGPoint) -> AXUIElement? {
  let sys = AXUIElementCreateSystemWide()
  AXUIElementSetMessagingTimeout(sys, 3)
  var el: AXUIElement?
  guard AXUIElementCopyElementAtPosition(sys, Float(p.x), Float(p.y), &el) == .success else { return nil }
  return el
}

func hitInfo(_ p: CGPoint) -> [String: Any] {
  guard let el = elementAt(p) else { return ["found": false] }
  var d = summary(el, values: false)
  let owner = pid(of: el)
  d["found"] = true
  d["pid"] = Int(owner)
  d["bundleId"] = bundleID(owner)
  var roles: [String] = []
  var cur: AXUIElement? = asElement(attribute(el, "AXParent"))
  while let c = cur, roles.count < 12 {
    roles.append(text(c, "AXRole") ?? "?")
    cur = asElement(attribute(c, "AXParent"))
  }
  d["ancestorRoles"] = roles
  return d
}

func requireOwner(_ a: Args, _ p: CGPoint) {
  let allowed = a.strings("requireBundleIds")
  guard !allowed.isEmpty else { return }
  let hit = hitInfo(p)
  let bundle = hit["bundleId"] as? String ?? ""
  if !allowed.contains(bundle) {
    fail("NOT_LINE", "the point is not on LINE", ["hit": hit])
  }
}

// A file panel's row must still show the expected name under the point, checked right before
// a click on it ("requireText"): the element there, or the row it sits in (a few levels of its
// children), holds exactly that text as its value or title. Otherwise NOT_TARGET, and nothing
// is posted, so a list that moved cannot turn a double click into an Open of another file.
// The point is hit-tested system-wide, then inside the panel service itself (its rows may sit
// behind LINE's view of the sheet). Names are compared composed (NFC); nothing read is printed.
let panelServiceBundle = "com.apple.appkit.xpc.openAndSavePanelService"

func rowShows(_ hit: AXUIElement, _ want: String) -> (shows: Bool, inRow: Bool) {
  func shows(_ e: AXUIElement) -> Bool {
    for name in ["AXValue", "AXTitle"] {
      if let s = text(e, name), s.precomposedStringWithCanonicalMapping == want { return true }
    }
    return false
  }
  if shows(hit) { return (true, false) }
  var row: AXUIElement?
  var cur: AXUIElement? = hit
  var hops = 0
  while let c = cur, hops <= 6 {
    if text(c, "AXRole") == "AXRow" {
      row = c
      break
    }
    cur = asElement(attribute(c, "AXParent"))
    hops += 1
  }
  guard let r = row else { return (false, false) }
  var queue: [(AXUIElement, Int)] = [(r, 0)]
  var looked = 0
  while !queue.isEmpty && looked < 24 {
    let (e, depth) = queue.removeFirst()
    looked += 1
    if depth > 0 && shows(e) { return (true, true) }
    if depth < 3 { for k in children(e) { queue.append((k, depth + 1)) } }
  }
  return (false, true)
}

func panelServiceHits(_ p: CGPoint) -> [AXUIElement] {
  NSRunningApplication.runningApplications(withBundleIdentifier: panelServiceBundle).compactMap { ra in
    let app = appElement(ra.processIdentifier)
    AXUIElementSetMessagingTimeout(app, 2)
    var el: AXUIElement?
    guard AXUIElementCopyElementAtPosition(app, Float(p.x), Float(p.y), &el) == .success else { return nil }
    return el
  }
}

func requireText(_ a: Args, _ p: CGPoint) {
  guard let raw = a.string("requireText") else { return }
  let want = raw.precomposedStringWithCanonicalMapping
  var seen: [[String: Any]] = []
  let hits = [elementAt(p)].compactMap { $0 } + panelServiceHits(p)
  for hit in hits {
    let r = rowShows(hit, want)
    if r.shows { return }
    seen.append(["role": text(hit, "AXRole") ?? "", "inRow": r.inRow])
  }
  fail("NOT_TARGET", "the row under the point does not show the expected name", ["hits": seen])
}

// MARK: - Pasteboard

func pasteboardSnapshot() -> [String: Any] {
  let pb = NSPasteboard.general
  var items: [[[String]]] = []
  var hasher = SHA256()
  for item in pb.pasteboardItems ?? [] {
    var entries: [[String]] = []
    for t in item.types {
      guard let data = item.data(forType: t) else { continue }
      entries.append([t.rawValue, data.base64EncodedString()])
      hasher.update(data: Data(t.rawValue.utf8))
      hasher.update(data: data)
    }
    items.append(entries)
  }
  let digest = hasher.finalize().map { String(format: "%02x", $0) }.joined()
  return ["changeCount": pb.changeCount, "items": items, "digest": digest]
}

func pasteboardRestore(_ items: [[[String]]]) {
  let pb = NSPasteboard.general
  pb.clearContents()
  let objects: [NSPasteboardItem] = items.map { entries in
    let it = NSPasteboardItem()
    for e in entries where e.count == 2 {
      if let data = Data(base64Encoded: e[1]) { it.setData(data, forType: NSPasteboard.PasteboardType(e[0])) }
    }
    return it
  }
  if !objects.isEmpty { pb.writeObjects(objects) }
}

// MARK: - File panels (the open and save sheets served by the sandboxed panel service)
// Only whether one is open, and where. AX calls into a panel's remote view are slow (a full
// walk of one took more than 20 s on 15 Nov 2026), so this looks at window children only and
// gives up after a time budget. LINE shows its panels as sheets; a dialog window is not a
// panel. The details and the clicks go through System Events (lib/macos/panel.js).

enum PanelLook {
  case none
  case slow
  case sheet(AXUIElement)
}

func panelSheet(_ app: AXUIElement, deadline: Date) -> PanelLook {
  for w in realWindows(app) {
    if Date() > deadline { return .slow }
    for k in children(w) where text(k, "AXRole") == "AXSheet" { return .sheet(k) }
  }
  return .none
}

func waitFor(_ timeout: Double, _ check: () -> Bool) -> Bool {
  let end = Date().addingTimeInterval(timeout)
  while Date() < end {
    if check() { return true }
    pause(0.15)
  }
  return check()
}

// Path components as the file panels show them: the volume name first, then display names.
func displayChain(_ dir: String) -> [String] {
  let fm = FileManager.default
  var comps: [String] = []
  var path = (dir as NSString).standardizingPath
  var volumeRoot = "/"
  if path.hasPrefix("/Volumes/") {
    let parts = path.split(separator: "/", omittingEmptySubsequences: true)
    if parts.count >= 2 { volumeRoot = "/Volumes/" + parts[1] }
  }
  while path != volumeRoot && path != "/" && !path.isEmpty {
    comps.insert(fm.displayName(atPath: path), at: 0)
    path = (path as NSString).deletingLastPathComponent
  }
  comps.insert(fm.displayName(atPath: volumeRoot), at: 0)
  return comps
}

// MARK: - Colour search in a screenshot (finds LINE's green Add button)

func loadRGBA(_ path: String) -> (buf: [UInt8], w: Int, h: Int) {
  let url = URL(fileURLWithPath: path)
  guard let src = CGImageSourceCreateWithURL(url as CFURL, nil),
        let img = CGImageSourceCreateImageAtIndex(src, 0, nil) else { fail("IMAGE", "could not read the image") }
  let w = img.width, h = img.height
  var buf = [UInt8](repeating: 0, count: w * h * 4)
  let drawn: Bool = buf.withUnsafeMutableBytes { raw in
    guard let ctx = CGContext(data: raw.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                              space: CGColorSpace(name: CGColorSpace.sRGB)!,
                              bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
    ctx.draw(img, in: CGRect(x: 0, y: 0, width: w, height: h))
    return true
  }
  guard drawn else { fail("IMAGE", "could not draw the image") }
  return (buf, w, h)
}

func findColor(_ a: Args) -> [String: Any] {
  let (buf, w, h) = loadRGBA(a.need("png"))
  let rgb = (a.array("rgb") as? [NSNumber])?.map { $0.intValue } ?? [6, 199, 85]
  let tol = (a.array("tolerance") as? [NSNumber])?.map { $0.intValue } ?? [40, 35, 40]
  let y0 = max(0, min(h, Int(Double(h) * (a.double("topFraction") ?? 0)))), y1 = h
  var count = 0, minX = w, minY = h, maxX = -1, maxY = -1
  for y in y0..<y1 {
    for x in 0..<w {
      let i = (y * w + x) * 4
      if abs(Int(buf[i]) - rgb[0]) < tol[0] && abs(Int(buf[i + 1]) - rgb[1]) < tol[1] && abs(Int(buf[i + 2]) - rgb[2]) < tol[2] {
        count += 1
        minX = min(minX, x); maxX = max(maxX, x); minY = min(minY, y); maxY = max(maxY, y)
      }
    }
  }
  var out: [String: Any] = ["width": w, "height": h, "count": count]
  if count > 0 { out["box"] = ["x": minX, "y": minY, "w": maxX - minX + 1, "h": maxY - minY + 1] }
  return out
}

// MARK: - Shapes in a screenshot (LINE draws its header icons with no AX entry and no text)

// Connected groups of pixels that differ from the background (the most common colour), as
// boxes in image pixels. The caller decides what they are.
func findBlobs(_ a: Args) -> [String: Any] {
  let (buf, w, h) = loadRGBA(a.need("png"))
  let threshold = a.int("threshold") ?? 60
  let minPixels = a.int("minPixels") ?? 3
  let maxBlobs = a.int("maxBlobs") ?? 800
  var bins = [Int](repeating: 0, count: 4096)
  for i in stride(from: 0, to: buf.count, by: 4) {
    bins[(Int(buf[i]) >> 4) << 8 | (Int(buf[i + 1]) >> 4) << 4 | (Int(buf[i + 2]) >> 4)] += 1
  }
  let mode = bins.indices.max { bins[$0] < bins[$1] } ?? 0
  var sum = [0, 0, 0], n = 0
  for i in stride(from: 0, to: buf.count, by: 4)
  where (Int(buf[i]) >> 4) << 8 | (Int(buf[i + 1]) >> 4) << 4 | (Int(buf[i + 2]) >> 4) == mode {
    sum[0] += Int(buf[i]); sum[1] += Int(buf[i + 1]); sum[2] += Int(buf[i + 2]); n += 1
  }
  let bg = n > 0 ? sum.map { $0 / n } : [255, 255, 255]
  var fg = [Bool](repeating: false, count: w * h)
  for p in 0..<(w * h) {
    let i = p * 4
    let d = max(abs(Int(buf[i]) - bg[0]), abs(Int(buf[i + 1]) - bg[1]), abs(Int(buf[i + 2]) - bg[2]))
    fg[p] = d > threshold
  }
  var seen = [Bool](repeating: false, count: w * h)
  var blobs: [[String: Int]] = []
  var stack: [Int] = []
  for start in 0..<(w * h) where fg[start] && !seen[start] {
    seen[start] = true
    stack.append(start)
    var count = 0, minX = w, minY = h, maxX = -1, maxY = -1
    while let p = stack.popLast() {
      count += 1
      let x = p % w, y = p / w
      minX = min(minX, x); maxX = max(maxX, x); minY = min(minY, y); maxY = max(maxY, y)
      for dy in -1...1 {
        for dx in -1...1 where dx != 0 || dy != 0 {
          let nx = x + dx, ny = y + dy
          if nx < 0 || ny < 0 || nx >= w || ny >= h { continue }
          let q = ny * w + nx
          if fg[q] && !seen[q] { seen[q] = true; stack.append(q) }
        }
      }
    }
    if count >= minPixels {
      blobs.append(["x": minX, "y": minY, "w": maxX - minX + 1, "h": maxY - minY + 1, "count": count])
    }
  }
  blobs.sort { ($0["x"] ?? 0) < ($1["x"] ?? 0) }
  return ["width": w, "height": h, "background": bg, "blobs": Array(blobs.prefix(maxBlobs)), "truncated": blobs.count > maxBlobs]
}

// MARK: - Text recognition (LINE exposes no AX text for chat titles, rows or messages)

// Draws the image `scale` times larger: small text on a 1x display reads better that way.
func upscaled(_ img: CGImage, _ scale: Int) -> CGImage {
  guard scale > 1 else { return img }
  let w = img.width * scale, h = img.height * scale
  guard let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
                            space: CGColorSpace(name: CGColorSpace.sRGB)!,
                            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return img }
  ctx.interpolationQuality = .high
  ctx.draw(img, in: CGRect(x: 0, y: 0, width: w, height: h))
  return ctx.makeImage() ?? img
}

func textLines(in img: CGImage, _ a: Args) -> [VNRecognizedTextObservation] {
  let request = VNRecognizeTextRequest()
  request.recognitionLevel = .accurate
  request.usesLanguageCorrection = false
  let wanted = a.strings("languages")
  request.recognitionLanguages = wanted.isEmpty ? ["zh-Hant", "en-US"] : wanted
  do {
    try VNImageRequestHandler(cgImage: img, options: [:]).perform([request])
  } catch {
    fail("OCR_FAILED", "text recognition failed: \(error)")
  }
  return request.results ?? []
}

func recognizeText(_ a: Args) -> [String: Any] {
  let url = URL(fileURLWithPath: a.need("png"))
  guard let src = CGImageSourceCreateWithURL(url as CFURL, nil),
        let raw = CGImageSourceCreateImageAtIndex(src, 0, nil) else { fail("IMAGE", "could not read the image") }
  let img = upscaled(raw, max(1, min(4, a.int("scale") ?? 1)))
  let w = Double(img.width), h = Double(img.height)
  var lines: [[String: Any]] = []
  for obs in textLines(in: img, a) {
    guard let top = obs.topCandidates(1).first else { continue }
    let b = obs.boundingBox  // normalised, origin at the bottom left
    lines.append([
      "text": top.string,
      "confidence": Double(top.confidence),
      "box": ["x": Double(b.minX) * w, "y": (1 - Double(b.maxY)) * h, "w": Double(b.width) * w, "h": Double(b.height) * h],
    ])
  }
  return ["width": img.width, "height": img.height, "lines": lines]
}

// Reads a line drawn here, so that macOS compiles its recognition models for this build of the
// helper now: otherwise the first read of LINE's window waits for that, a minute or more.
func readyRecognition(_ a: Args) -> [String: Any] {
  let w = 480, h = 80
  guard let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
                            space: CGColorSpace(name: CGColorSpace.sRGB)!,
                            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { fail("IMAGE", "could not draw the test line") }
  ctx.setFillColor(CGColor(gray: 1, alpha: 1))
  ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
  ctx.textPosition = CGPoint(x: 20, y: 26)
  CTLineDraw(CTLineCreateWithAttributedString(NSAttributedString(string: "測試文字 Test 9:41", attributes: [.font: NSFont.systemFont(ofSize: 34)])), ctx)
  guard let img = ctx.makeImage() else { fail("IMAGE", "could not draw the test line") }
  return ["read": textLines(in: img, a).compactMap { $0.topCandidates(1).first?.string }]
}

// MARK: - Menus (LINE's menu bar, and pop-up menus that macOS draws for it)

func lineApp() -> AXUIElement {
  guard AXIsProcessTrusted() else { fail("NOPERM", "Accessibility permission is off for this process") }
  guard let ra = lineApplication() else { fail("NOLINE", "LINE is not running") }
  return appElement(ra.processIdentifier)
}

func menuItems(_ e: AXUIElement) -> [AXUIElement] {
  children(e).flatMap { text($0, "AXRole") == "AXMenu" ? children($0) : [$0] }
}

// Press a menu-bar item named by a path of title patterns, for example View > Chats.
func menuBarPress(_ a: Args) -> [String: Any] {
  let app = lineApp()
  guard let bar = asElement(attribute(app, "AXMenuBar")) else { fail("NO_MENU_ITEM", "LINE has no menu bar") }
  var cur = bar
  var titles: [String] = []
  for (i, re) in a.strings("path").enumerated() {
    let items = i == 0 ? children(cur) : menuItems(cur)
    guard let hit = items.first(where: { regexMatch(re, text($0, "AXTitle")) }) else {
      fail("NO_MENU_ITEM", "no menu item matches \(re)", ["seen": items.compactMap { text($0, "AXTitle") }.filter { !$0.isEmpty }])
    }
    titles.append(text(hit, "AXTitle") ?? "")
    cur = hit
  }
  if flag(cur, "AXEnabled") == false { fail("NO_MENU_ITEM", "the menu item is disabled", ["titles": titles]) }
  let err = AXUIElementPerformAction(cur, kAXPressAction as CFString)
  guard err == .success else { fail("AX_ACTION_FAILED", "pressing the menu item failed (AXError \(err.rawValue))") }
  return ["pressed": titles]
}

// Pop-up menus that are open now (native menus are children of the app, not windows).
func openMenus(_ app: AXUIElement) -> [AXUIElement] {
  children(app).filter { text($0, "AXRole") == "AXMenu" }
}

// MARK: - Dragging files onto LINE (send-files)
//
// LINE takes a file under its own name from a drag: on 15 Nov 2026 a file dragged from Finder
// onto the open chat opened LINE's "Send files" dialog, while a pasted file only offered "Text"
// or "Image". So this does what Finder does. It shows a small panel of its own over LINE's chat
// (non-activating: LINE stays in front), presses the mouse on it, starts a drag of the files
// from there, moves to the drop point, waits there a moment (Qt takes a drop only after a few
// drag-move events) and lets go. It reports how the drag ended and nothing else: what LINE then
// shows is read and checked by Node. It never clicks anything of LINE's.
//
// Points come in global CG coordinates (0,0 at the top left of the main display, y down), like
// every other command; the panel's frame comes in AppKit coordinates (0,0 at the bottom left of
// the main display, y up), worked out by Node (lib/drop.js). Before anything is posted, the
// window server must say that a press at the start point would go to the panel (so the panel
// really is there, whatever Node worked out) and one at the drop point to LINE's window
// (windowHit). The front of the window list is not asked: Notification Center keeps a layer that
// lets clicks through over the whole main display, and a live run stopped on it. Whatever
// happens, the mouse button is let go, the panel taken away, and the process exits: on success,
// on any error, at the time limit ("timeoutMs") and on SIGTERM, SIGINT or SIGHUP.

struct DragConfig {
  let files: [String]
  let from: CGPoint
  let to: CGPoint
  let panel: NSRect
  let linePid: pid_t
  let steps: Int
  let stepSeconds: Double
  let hoverSeconds: Double
  let startTimeout: Double
  let endTimeout: Double
  let timeout: Double
}

func cgPoint(_ d: [String: Any]?) -> CGPoint? {
  guard let x = (d?["x"] as? NSNumber)?.doubleValue, let y = (d?["y"] as? NSNumber)?.doubleValue, x.isFinite, y.isFinite else { return nil }
  return CGPoint(x: x, y: y)
}

func dragConfig(_ a: Args) -> DragConfig {
  let files = a.strings("files")
  guard !files.isEmpty, files.count <= 20 else { fail("USAGE", "drag-files needs 1 to 20 files") }
  guard let from = cgPoint(a.dict("from")), let to = cgPoint(a.dict("to")) else { fail("USAGE", "drag-files needs the points from and to") }
  guard let p = a.dict("panel"), let x = (p["x"] as? NSNumber)?.doubleValue, let y = (p["y"] as? NSNumber)?.doubleValue,
        let w = (p["w"] as? NSNumber)?.doubleValue, let h = (p["h"] as? NSNumber)?.doubleValue,
        x.isFinite, y.isFinite, w >= 16, w <= 200, h >= 16, h <= 200 else {
    fail("USAGE", "drag-files needs the panel frame (16 to 200 points a side)")
  }
  guard let pid = a.int("requireFrontPid"), pid > 0 else { fail("USAGE", "drag-files needs requireFrontPid (LINE's pid)") }
  func seconds(_ key: String, _ fallback: Double, _ lo: Double, _ hi: Double) -> Double {
    min(hi, max(lo, a.double(key) ?? fallback)) / 1000
  }
  return DragConfig(
    files: files, from: from, to: to, panel: NSRect(x: x, y: y, width: w, height: h), linePid: pid_t(pid),
    steps: max(2, min(40, a.int("steps") ?? 12)),
    stepSeconds: seconds("stepMs", 25, 5, 200),
    hoverSeconds: seconds("hoverMs", 400, 0, 3000),
    startTimeout: seconds("startTimeoutMs", 4000, 500, 20_000),
    endTimeout: seconds("endTimeoutMs", 8000, 500, 30_000),
    timeout: seconds("timeoutMs", 30_000, 5000, 90_000))
}

// Every file must be a regular file this process can read, before anything shows. Only the
// file's place in the list is reported, never its path.
func checkDragFiles(_ files: [String]) {
  let fm = FileManager.default
  for (i, f) in files.enumerated() {
    var isDir: ObjCBool = false
    guard f.hasPrefix("/"), fm.fileExists(atPath: f, isDirectory: &isDir), !isDir.boolValue, fm.isReadableFile(atPath: f) else {
      fail("FILE_MISSING", "file \(i + 1) is not a readable file", ["index": i])
    }
  }
}

// A window on screen, in CG coordinates. Only owner, layer and frame are read (no window
// titles).
struct ScreenWindow {
  let number: Int
  let pid: pid_t
  let layer: Int
  let bounds: CGRect
  let owner: String
  var json: [String: Any] { ["number": number, "pid": Int(pid), "layer": layer, "owner": owner, "frame": rectJSON(bounds)] }
}

func screenWindow(_ d: [String: Any]) -> ScreenWindow? {
  guard let b = d[kCGWindowBounds as String] as? NSDictionary, let r = CGRect(dictionaryRepresentation: b as CFDictionary) else { return nil }
  return ScreenWindow(
    number: (d[kCGWindowNumber as String] as? NSNumber)?.intValue ?? -1,
    pid: (d[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value ?? -1,
    layer: (d[kCGWindowLayer as String] as? NSNumber)?.intValue ?? 0,
    bounds: r,
    owner: d[kCGWindowOwnerName as String] as? String ?? "")
}

// The windows on screen, front to back; windows drawn fully transparent are left out. The front
// of this list is not where a click goes: windows that let clicks through are in it, such as
// Notification Center's banner layer, which covers the whole main display all the time (layer
// 23). Where a press would go is windowHit's answer.
func screenWindows() -> [ScreenWindow] {
  guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return [] }
  return list.compactMap { d in
    if let alpha = (d[kCGWindowAlpha as String] as? NSNumber)?.doubleValue, alpha <= 0 { return nil }
    return screenWindow(d)
  }
}

func windowInfo(number n: Int) -> ScreenWindow? {
  guard n > 0, let list = CGWindowListCopyWindowInfo([.optionIncludingWindow], CGWindowID(n)) as? [[String: Any]] else { return nil }
  return list.first.flatMap(screenWindow)
}

// The window a mouse press at a point (CG coordinates) would go to, as the window server answers
// it, so windows that let clicks through are passed over. Windows for which `skip` is true (the
// drag image) are passed over too. Nil when the window server names no window; callers take that
// as "not clear". Needs this process's connection to the window server (NSApplication.shared);
// `hit-selftest` checks it from another thread, the way driveDrag asks.
func windowHit(at p: CGPoint, skip: (ScreenWindow) -> Bool = { _ in false }) -> ScreenWindow? {
  let ak = NSPoint(x: p.x, y: CGDisplayBounds(CGMainDisplayID()).height - p.y)
  var below = 0
  for _ in 0..<16 {
    let n = NSWindow.windowNumber(at: ak, belowWindowWithWindowNumber: below)
    guard let w = windowInfo(number: n) else { return nil }
    if !skip(w) { return w }
    below = n
  }
  return nil
}

func frontPid() -> Int { Int(focusedApplication()?.pid ?? -1) }

// Wait on a background thread (no run loop there): poll every 30 ms.
func poll(_ seconds: Double, _ check: () -> Bool) -> Bool {
  let end = Date().addingTimeInterval(seconds)
  while Date() < end {
    if check() { return true }
    usleep(30_000)
  }
  return check()
}

// One mouse event of the drag. Unlike postMouse, it never exits: the button must be let go
// whatever happens. False when the event could not be made.
func dragMouse(_ type: CGEventType, _ p: CGPoint, from prev: CGPoint) -> Bool {
  guard let e = CGEvent(mouseEventSource: eventSource(), mouseType: type, mouseCursorPosition: p, mouseButton: .left) else { return false }
  e.setIntegerValueField(.mouseEventClickState, value: type == .mouseMoved ? 0 : 1)
  e.setIntegerValueField(.mouseEventDeltaX, value: Int64((p.x - prev.x).rounded()))
  e.setIntegerValueField(.mouseEventDeltaY, value: Int64((p.y - prev.y).rounded()))
  e.post(tap: .cghidEventTap)
  return true
}

func operationName(_ op: NSDragOperation) -> String {
  if op.isEmpty { return "none" }
  let named: [(NSDragOperation, String)] = [(.copy, "copy"), (.link, "link"), (.generic, "generic"), (.private, "private"), (.move, "move"), (.delete, "delete")]
  let names = named.filter { op.contains($0.0) }.map { $0.1 }
  return names.isEmpty ? "other" : names.joined(separator: "+")
}

struct DragState {
  var panelNumber = -1
  var sawMouseDown = false
  var began = false
  var ended = false
  var operation: NSDragOperation = []
  var endedAt: NSPoint? = nil
  var buttonDown = false
  var last = CGPoint.zero
  var finished = false
}

// The drag in progress: its state (written by the main thread and the thread that posts the
// events, so behind a lock), and the one way out.
final class DragRun {
  private let lock = NSLock()
  private var state = DragState()
  let config: DragConfig
  let started = Date()
  let mainHeight: CGFloat
  var panel: NSPanel?

  init(_ config: DragConfig) {
    self.config = config
    mainHeight = CGDisplayBounds(CGMainDisplayID()).height
    state.last = CGEvent(source: nil)?.location ?? .zero
  }

  func read() -> DragState {
    lock.lock()
    defer { lock.unlock() }
    return state
  }

  func change(_ f: (inout DragState) -> Void) {
    lock.lock()
    f(&state)
    lock.unlock()
  }

  // Post one event, and remember where the pointer is and whether the button is down. Under
  // the lock, so a run that is finishing posts nothing more but the final let-go: the button
  // can never be pressed after it was let go for good.
  @discardableResult
  func post(_ type: CGEventType, _ p: CGPoint, final: Bool = false) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    if state.finished && !final { return false }
    let ok = dragMouse(type, p, from: state.last)
    state.last = p
    if ok && type == .leftMouseDown { state.buttonDown = true }
    if ok && type == .leftMouseUp { state.buttonDown = false }
    return ok
  }

  // Let go of the button where the pointer is, if it is down (twice if the first event could
  // not be made).
  func letGo() {
    let s = read()
    guard s.buttonDown else { return }
    if !post(.leftMouseUp, s.last, final: true) {
      usleep(50_000)
      post(.leftMouseUp, s.last, final: true)
    }
  }

  func report() -> [String: Any] {
    let s = read()
    var out: [String: Any] = [
      "began": s.began, "ended": s.ended, "operation": operationName(s.operation), "accepted": s.ended && !s.operation.isEmpty,
      "ms": Int(Date().timeIntervalSince(started) * 1000),
    ]
    if let p = s.endedAt { out["endedAt"] = ["x": Double(p.x), "y": Double(mainHeight - p.y)] }
    return out
  }

  func closePanel() {
    let close = { self.panel?.orderOut(nil) }
    if Thread.isMainThread {
      close()
      return
    }
    let done = DispatchSemaphore(value: 0)
    DispatchQueue.main.async {
      close()
      done.signal()
    }
    _ = done.wait(timeout: .now() + 1)
  }

  // The one way out, from any thread: let go of the button, take the panel away, print the
  // result and exit. A second caller waits for the first one's exit.
  func finish(_ out: [String: Any]) -> Never {
    var first = false
    change { s in
      if !s.finished {
        s.finished = true
        first = true
      }
    }
    if !first {
      while true { sleep(60) }
    }
    letGo()
    closePanel()
    emit(out)
  }

  func stop(_ code: String, _ message: String, _ extra: [String: Any] = [:]) -> Never {
    var out = report().merging(extra) { _, new in new }
    out["ok"] = false
    out["code"] = code
    out["message"] = message
    finish(out)
  }
}

// A panel that never becomes key or main: LINE keeps the keyboard and stays in front.
final class DragPanel: NSPanel {
  override var canBecomeKey: Bool { false }
  override var canBecomeMain: Bool { false }
}

// The panel's only view: it shows the first file's icon, and on the mouse press starts a drag
// of the files (one item per file, as Finder drags them), offering only a copy.
final class DragSourceView: NSView, NSDraggingSource {
  let urls: [URL]
  let icon: NSImage
  let run: DragRun

  init(frame: NSRect, urls: [URL], icon: NSImage, run: DragRun) {
    self.urls = urls
    self.icon = icon
    self.run = run
    super.init(frame: frame)
  }

  required init?(coder: NSCoder) { nil }

  // A press on a window of an app that is not active reaches the view, and does not bring the
  // app forward.
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  override func shouldDelayWindowOrdering(for event: NSEvent) -> Bool { true }

  override func draw(_ dirtyRect: NSRect) {
    NSColor.windowBackgroundColor.setFill()
    bounds.fill()
    icon.draw(in: bounds.insetBy(dx: 4, dy: 4))
  }

  override func mouseDown(with event: NSEvent) {
    NSApp.preventWindowOrdering()
    var first = false
    run.change { s in
      if !s.sawMouseDown {
        s.sawMouseDown = true
        first = true
      }
    }
    guard first else { return }
    let items = urls.map { url -> NSDraggingItem in
      let item = NSDraggingItem(pasteboardWriter: url as NSURL)
      item.setDraggingFrame(bounds.insetBy(dx: 4, dy: 4), contents: icon)
      return item
    }
    let session = beginDraggingSession(with: items, event: event, source: self)
    session.animatesToStartingPositionsOnCancelOrFail = false
    session.draggingFormation = .pile
  }

  // A copy for other apps; nothing for this process, so a drop back on the panel takes nothing.
  func draggingSession(_ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext) -> NSDragOperation {
    context == .outsideApplication ? .copy : []
  }

  func draggingSession(_ session: NSDraggingSession, willBeginAt screenPoint: NSPoint) {
    run.change { $0.began = true }
  }

  func draggingSession(_ session: NSDraggingSession, endedAt screenPoint: NSPoint, operation: NSDragOperation) {
    run.change { s in
      s.ended = true
      s.operation = operation
      s.endedAt = screenPoint
    }
  }

  // A modifier key that happens to be down cannot turn the copy into a move or a link.
  func ignoreModifierKeys(for session: NSDraggingSession) -> Bool { true }
}

// The mouse events, on a thread of their own while the main thread runs the drag.
func driveDrag(_ run: DragRun) -> Never {
  let c = run.config
  let line = Int(c.linePid)
  // 1. Nothing is posted until a press at the start point would go to the panel, one at the drop
  //    point to LINE's window, and LINE is still in front. The window server answers both
  //    (windowHit), so windows that let clicks through do not count.
  let panelNumber = run.read().panelNumber
  guard poll(c.startTimeout, { windowHit(at: c.from)?.number == panelNumber }) else {
    let w: Any = windowHit(at: c.from)?.json ?? NSNull()
    run.stop("DRAG_COVERED", "a press at the start point would not go to the drag panel; nothing was posted", ["at": "from", "window": w])
  }
  let atTo = windowHit(at: c.to)
  guard atTo.map({ Int($0.pid) }) == line else {
    let w: Any = atTo?.json ?? NSNull()
    run.stop("DRAG_COVERED", "a press at the drop point would not go to LINE's window; nothing was posted", ["at": "to", "window": w])
  }
  let front = frontPid()
  guard front == line else { run.stop("NOT_FRONT", "LINE is not in front; nothing was posted", ["frontPid": front]) }

  // 2. Press on the panel. The drag starts from the press; should it wait for a first move,
  //    a nudge of a few points still lands on the panel.
  run.post(.mouseMoved, c.from)
  usleep(80_000)
  guard run.post(.leftMouseDown, c.from) else { run.stop("EVENT_FAILED", "could not create a mouse event; nothing was posted") }
  guard poll(c.startTimeout, { run.read().sawMouseDown }) else {
    run.stop("DRAG_NOT_STARTED", "the panel did not get the mouse press; the button was let go", ["stage": "press"])
  }
  if !poll(0.4, { run.read().began }) {
    run.post(.leftMouseDragged, CGPoint(x: c.from.x + 4, y: c.from.y))
    guard poll(c.startTimeout, { run.read().began }) else {
      run.stop("DRAG_NOT_STARTED", "the drag did not start; the button was let go on the panel", ["stage": "session"])
    }
  }

  // 3. To the drop point in steps, then a moment there with moves of a point (Qt takes a drop
  //    only after a few drag-move events), ending exactly on the drop point.
  let start = run.read().last
  for i in 1...c.steps {
    if run.read().ended { break }
    let t = CGFloat(i) / CGFloat(c.steps)
    run.post(.leftMouseDragged, CGPoint(x: start.x + (c.to.x - start.x) * t, y: start.y + (c.to.y - start.y) * t))
    usleep(useconds_t(c.stepSeconds * 1_000_000))
  }
  let wiggle = [CGPoint(x: 1, y: 0), CGPoint(x: 1, y: 1), CGPoint(x: 0, y: 1), CGPoint(x: 0, y: 0)]
  let hoverEnd = Date().addingTimeInterval(c.hoverSeconds)
  var k = 0
  while Date() < hoverEnd && !run.read().ended {
    let d = wiggle[k % wiggle.count]
    run.post(.leftMouseDragged, CGPoint(x: c.to.x + d.x, y: c.to.y + d.y))
    k += 1
    usleep(60_000)
  }
  if !run.read().ended {
    run.post(.leftMouseDragged, c.to)
    usleep(40_000)
  }

  // 4. Let go on the drop point only with LINE in front and a press there still going to LINE's
  //    window (this process's own windows, such as the drag image, and anything at the dragging
  //    level passed over). Otherwise the drag goes back to the panel and is let go there: the
  //    panel takes nothing, so nothing is dropped anywhere.
  let frontNow = frontPid()
  let me = getpid()
  let draggingLevel = Int(CGWindowLevelForKey(.draggingWindow))
  let under = windowHit(at: c.to, skip: { $0.pid == me || $0.layer >= draggingLevel })
  if !run.read().ended && (frontNow != line || under.map({ Int($0.pid) }) != line) {
    let here = run.read().last
    for i in 1...c.steps {
      let t = CGFloat(i) / CGFloat(c.steps)
      run.post(.leftMouseDragged, CGPoint(x: here.x + (c.from.x - here.x) * t, y: here.y + (c.from.y - here.y) * t))
      usleep(useconds_t(c.stepSeconds * 1_000_000))
    }
    run.post(.leftMouseUp, c.from)
    _ = poll(c.endTimeout, { run.read().ended })
    let w: Any = under?.json ?? NSNull()
    run.stop("DRAG_ABORTED", "LINE was not in front, or a press at the drop point would not go to LINE's window, so the drag was let go on the panel", ["frontPid": frontNow, "under": w])
  }
  run.post(.leftMouseUp, run.read().ended ? run.read().last : c.to)
  guard poll(c.endTimeout, { run.read().ended }) else {
    run.stop("DRAG_NOT_ENDED", "the button was let go on the drop point, but the drag did not end in time")
  }
  run.finish(run.report())
}

final class DragAppDelegate: NSObject, NSApplicationDelegate {
  let run: DragRun

  init(_ run: DragRun) {
    self.run = run
  }

  func applicationDidFinishLaunching(_ notification: Notification) {
    let c = run.config
    let icon = NSWorkspace.shared.icon(forFile: c.files[0])
    icon.size = NSSize(width: 48, height: 48)
    let panel = DragPanel(contentRect: c.panel, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    panel.isReleasedWhenClosed = false
    panel.isFloatingPanel = true
    panel.level = .floating
    panel.hidesOnDeactivate = false
    panel.becomesKeyOnlyIfNeeded = true
    panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient, .ignoresCycle]
    panel.animationBehavior = .none
    panel.isOpaque = true
    panel.backgroundColor = .windowBackgroundColor
    panel.ignoresMouseEvents = false
    panel.contentView = DragSourceView(
      frame: NSRect(origin: .zero, size: c.panel.size), urls: c.files.map { URL(fileURLWithPath: $0) }, icon: icon, run: run)
    panel.setFrame(c.panel, display: true)
    panel.orderFrontRegardless()
    run.panel = panel
    let number = panel.windowNumber
    run.change { $0.panelNumber = number }
    let r = run
    Thread.detachNewThread { driveDrag(r) }
  }
}

func dragFiles(_ a: Args) -> Never {
  let c = dragConfig(a)
  checkDragFiles(c.files)
  guard AXIsProcessTrusted() else { fail("NOPERM", "Accessibility permission is off for this process") }
  // Nothing shows unless LINE is in front and both points are on LINE.
  requireFront(a)
  requireOwner(a, c.from)
  requireOwner(a, c.to)
  let run = DragRun(c)
  // Node's conversion, checked here with this process's own: the panel covers the start point
  // and keeps clear of the drop point.
  let fromAK = NSPoint(x: c.from.x, y: run.mainHeight - c.from.y)
  let toAK = NSPoint(x: c.to.x, y: run.mainHeight - c.to.y)
  guard c.panel.contains(fromAK) else {
    fail("USAGE", "the panel frame does not cover the start point", ["panel": rectJSON(c.panel), "start": ["x": Double(fromAK.x), "y": Double(fromAK.y)]])
  }
  guard !c.panel.insetBy(dx: -4, dy: -4).contains(toAK) else { fail("USAGE", "the panel frame would cover the drop point") }

  var sources: [DispatchSourceSignal] = []
  for s in [SIGTERM, SIGINT, SIGHUP] {
    signal(s, SIG_IGN)
    let src = DispatchSource.makeSignalSource(signal: s, queue: .global())
    src.setEventHandler { run.stop("INTERRUPTED", "stopped by a signal; the mouse button was let go") }
    src.resume()
    sources.append(src)
  }
  DispatchQueue.global().asyncAfter(deadline: .now() + c.timeout) {
    run.stop("DRAG_TIMEOUT", "the drag took too long; the mouse button was let go")
  }
  let app = NSApplication.shared
  app.setActivationPolicy(.accessory)
  let delegate = DragAppDelegate(run)
  app.delegate = delegate
  withExtendedLifetime((delegate, sources)) {
    app.run()
  }
  run.stop("DRAG_FAILED", "the event loop ended before the drag did")
}

// A check of windowHit on this Mac, for test/native-hit.test.js (opt-in). Two small windows of
// this process at one point near the left edge of the main display, all but invisible and on
// screen for a moment; no event is posted. Below, a panel that takes clicks; in front of it, a
// layer that lets clicks through, as Notification Center's does. The front of the window list
// is the layer. Asked from another thread (as driveDrag asks) and from the main thread, the
// window server must name the panel, and with the panel skipped, a window of another process.
func hitSelfTest() -> Never {
  let app = NSApplication.shared
  app.setActivationPolicy(.accessory)
  let main = CGDisplayBounds(CGMainDisplayID())
  let p = CGPoint(x: main.minX + 60, y: main.minY + (main.height / 2).rounded())
  let side: CGFloat = 24
  let frame = NSRect(x: p.x - side / 2, y: main.height - p.y - side / 2, width: side, height: side)
  func show(_ level: NSWindow.Level, clickThrough: Bool) -> NSPanel {
    let w = NSPanel(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    w.isReleasedWhenClosed = false
    w.level = level
    w.hidesOnDeactivate = false
    w.collectionBehavior = [.canJoinAllSpaces, .transient, .ignoresCycle]
    w.animationBehavior = .none
    w.isOpaque = false
    w.backgroundColor = NSColor(white: 0.5, alpha: 0.03)
    w.ignoresMouseEvents = clickThrough
    w.orderFrontRegardless()
    return w
  }
  let panel = show(.statusBar, clickThrough: false)
  let layer = show(.popUpMenu, clickThrough: true)
  let (panelNumber, layerNumber) = (panel.windowNumber, layer.windowNumber)
  DispatchQueue.global().asyncAfter(deadline: .now() + 15) { fail("SELFTEST_TIMEOUT", "the self-test took too long") }
  Thread.detachNewThread {
    let front = { screenWindows().first { $0.bounds.contains(p) } }
    let listed = poll(3) { front()?.number == layerNumber }
    let hit = windowHit(at: p)
    let mainHit = DispatchQueue.main.sync { windowHit(at: p) }
    let below = windowHit(at: p, skip: { $0.number == panelNumber })
    let otherBelow = below.map({ $0.pid != getpid() }) ?? false
    let out: [String: Any] = [
      "ok": listed && hit?.number == panelNumber && mainHit?.number == panelNumber && otherBelow,
      "point": ["x": Double(p.x), "y": Double(p.y)], "panel": panelNumber, "layer": layerNumber,
      "listFront": front()?.json ?? NSNull(), "hit": hit?.json ?? NSNull(), "mainHit": mainHit?.json ?? NSNull(),
      "belowPanel": below?.json ?? NSNull(),
    ]
    DispatchQueue.main.sync {
      panel.orderOut(nil)
      layer.orderOut(nil)
    }
    emit(out)
  }
  app.run()
  fail("SELFTEST_FAILED", "the event loop ended before the self-test did")
}

// MARK: - Commands

let (command, a) = readArgs()

switch command {
case "version":
  emit(["version": helperVersion])

case "probe":
  emit(probe())

case "front":
  guard let f = focusedApplication() else { fail("NO_FRONT", "no app is in front") }
  emit(["pid": Int(f.pid), "bundleId": f.bundleID ?? "", "name": f.name ?? ""])

case "activate":
  // Brings an app to the front. Background tools may be refused on macOS 14+; the
  // caller falls back to `open -b` when "frontmost" comes back false.
  guard let p = a.int("pid"), let ra = NSRunningApplication(processIdentifier: pid_t(p)) else {
    fail("USAGE", "activate needs the pid of a running app")
  }
  if ra.isHidden { ra.unhide() }
  _ = ra.activate(options: [.activateAllWindows])
  let ok = waitFor(a.double("timeout") ?? 2) { focusedApplication()?.pid == pid_t(p) }
  emit(["frontmost": ok])

case "wait-front":
  guard let p = a.int("pid") else { fail("USAGE", "wait-front needs a pid") }
  let ok = waitFor(a.double("timeout") ?? 3) { focusedApplication()?.pid == pid_t(p) }
  emit(["frontmost": ok])

case "windows":
  guard AXIsProcessTrusted() else { fail("NOPERM", "Accessibility permission is off for this process") }
  guard let ra = lineApplication() else { fail("NOLINE", "LINE is not running") }
  let app = appElement(ra.processIdentifier)
  emit(["pid": Int(ra.processIdentifier), "windows": realWindows(app).enumerated().map { windowInfo($1, index: $0) }])

case "tree":
  let t = lineTarget(a)
  var budget = a.int("maxNodes") ?? 3000
  let maxDepth = a.int("depth") ?? 8
  let values = a.bool("values", true)
  func walk(_ e: AXUIElement, _ depth: Int) -> [String: Any] {
    var d = summary(e, values: values)
    budget -= 1
    let kids = children(e)
    d["childCount"] = kids.count
    if depth < maxDepth && budget > 0 {
      var arr: [[String: Any]] = []
      for k in kids {
        if budget <= 0 { d["truncated"] = true; break }
        arr.append(walk(k, depth + 1))
      }
      d["children"] = arr
    }
    return d
  }
  emit(["path": t.path, "tree": walk(t.element, 0)])

case "find":
  let t = lineTarget(a)
  let m = a.dict("match") ?? [:]
  checkMatcher(m)
  let maxDepth = a.int("depth") ?? 10
  let limit = a.int("limit") ?? 50
  let values = a.bool("values", true)
  var budget = a.int("maxNodes") ?? 5000
  var found: [[String: Any]] = []
  var queue: [(AXUIElement, [Int], Int)] = [(t.element, t.path, 0)]
  while !queue.isEmpty && found.count < limit && budget > 0 {
    let (e, path, depth) = queue.removeFirst()
    budget -= 1
    if depth > 0 && matches(e, m) {
      var d = summary(e, values: values)
      d["path"] = path
      found.append(d)
    }
    if depth < maxDepth {
      for (i, k) in children(e).enumerated() { queue.append((k, path + [i], depth + 1)) }
    }
  }
  emit(["found": found, "exhausted": budget <= 0])

case "get":
  let t = lineTarget(a)
  var d = summary(t.element, values: true)
  for name in a.strings("attrs") {
    if let v = attribute(t.element, name) { d[name] = render(v) }
  }
  if a.bool("names") {
    var names: CFArray?
    if AXUIElementCopyAttributeNames(t.element, &names) == .success { d["attributeNames"] = names as? [String] ?? [] }
    var actions: CFArray?
    if AXUIElementCopyActionNames(t.element, &actions) == .success { d["actions"] = actions as? [String] ?? [] }
  }
  d["path"] = t.path
  d["childCount"] = children(t.element).count
  emit(d)

case "set":
  let t = lineTarget(a)
  let name = a.need("attr")
  let value: CFTypeRef
  if let s = a.raw["value"] as? String {
    value = s as CFString
  } else if let b = a.raw["value"] as? Bool {
    value = b ? kCFBooleanTrue : kCFBooleanFalse
  } else {
    fail("USAGE", "set needs a string or boolean value")
  }
  let err = AXUIElementSetAttributeValue(t.element, name as CFString, value)
  guard err == .success else { fail("AX_SET_FAILED", "setting \(name) failed (AXError \(err.rawValue))") }
  emit(["path": t.path])

case "perform":
  let t = lineTarget(a)
  let action = a.need("action")
  let err = AXUIElementPerformAction(t.element, action as CFString)
  guard err == .success else { fail("AX_ACTION_FAILED", "\(action) failed (AXError \(err.rawValue))") }
  emit(["path": t.path])

case "focused":
  guard let ra = lineApplication() else { fail("NOLINE", "LINE is not running") }
  let app = appElement(ra.processIdentifier)
  guard let el = asElement(attribute(app, "AXFocusedUIElement")) else { emit(["found": false]) }
  var d = summary(el, values: a.bool("values"))
  d["found"] = true
  emit(d)

case "menu-press":
  emit(menuBarPress(a))

case "app-menus":
  // Lists open pop-up menus with their items; nothing is pressed.
  let app = lineApp()
  let menus = openMenus(app).enumerated().map { (mi, m) -> [String: Any] in
    var d: [String: Any] = ["index": mi]
    if let f = frame(m) { d["frame"] = rectJSON(f) }
    d["items"] = menuItems(m).enumerated().map { (ii, it) -> [String: Any] in
      var s = summary(it, values: false)
      s["index"] = ii
      return s
    }
    return d
  }
  emit(["menus": menus])

case "app-menu-press":
  let menus = openMenus(lineApp())
  guard let mi = a.int("menu"), let ii = a.int("item"), mi >= 0, mi < menus.count else { fail("NO_MENU_ITEM", "that menu is not open") }
  let items = menuItems(menus[mi])
  guard ii >= 0, ii < items.count else { fail("NO_MENU_ITEM", "no such menu item") }
  if let want = a.string("title"), text(items[ii], "AXTitle") != want { fail("NO_MENU_ITEM", "the menu item changed") }
  let err = AXUIElementPerformAction(items[ii], kAXPressAction as CFString)
  guard err == .success else { fail("AX_ACTION_FAILED", "pressing the menu item failed (AXError \(err.rawValue))") }
  emit(["pressed": text(items[ii], "AXTitle") ?? ""])

case "hit":
  emit(hitInfo(CGPoint(x: a.needDouble("x"), y: a.needDouble("y"))))

case "key":
  guard let code = a.int("code") else { fail("USAGE", "key needs a key code") }
  requireFront(a)
  postKey(CGKeyCode(code), modifierFlags(a.strings("mods")))
  emit(["postedAt": now()])

case "click":
  let p = CGPoint(x: a.needDouble("x"), y: a.needDouble("y"))
  requireFront(a)
  requireOwner(a, p)
  requireText(a, p)
  let right = a.string("button") == "right"
  let count = max(1, min(2, a.int("count") ?? 1))
  let flags = modifierFlags(a.strings("mods"))
  postMouse(.mouseMoved, p, .left, 0, [])
  usleep(50_000)
  for n in 1...count {
    postMouse(right ? .rightMouseDown : .leftMouseDown, p, right ? .right : .left, Int64(n), flags)
    usleep(40_000)
    postMouse(right ? .rightMouseUp : .leftMouseUp, p, right ? .right : .left, Int64(n), flags)
    if n < count { usleep(80_000) }
  }
  emit(["postedAt": now()])

case "scroll":
  let p = CGPoint(x: a.needDouble("x"), y: a.needDouble("y"))
  requireFront(a)
  requireOwner(a, p)
  let total = a.int("pixels") ?? 0
  postMouse(.mouseMoved, p, .left, 0, [])
  usleep(80_000)
  let step: Int32 = total > 0 ? 40 : -40
  var done = 0
  while done < abs(total) {
    if let e = CGEvent(scrollWheelEvent2Source: eventSource(), units: .pixel, wheelCount: 1, wheel1: step, wheel2: 0, wheel3: 0) {
      e.location = p
      e.post(tap: .cghidEventTap)
    }
    usleep(20_000)
    done += 40
  }
  emit(["postedAt": now()])

case "enter-if-value":
  // The text check and the Enter key in one step: Return is posted only if the element's
  // AXValue is exactly the value the caller has already checked.
  let t = lineTarget(a)
  let want = a.need("value")
  let have = text(t.element, "AXValue") ?? ""
  guard have == want else { emit(["pressed": false, "valueLength": have.count]) }
  requireFront(a)
  postKey(36, [])
  emit(["pressed": true, "postedAt": now()])

case "clip-save":
  emit(pasteboardSnapshot())

case "clip-restore":
  guard let items = a.raw["items"] as? [[[String]]] else { fail("USAGE", "clip-restore needs items") }
  pasteboardRestore(items)
  let after = pasteboardSnapshot()
  emit(["changeCount": after["changeCount"] ?? 0, "digest": after["digest"] ?? ""])

case "clip-read":
  let pb = NSPasteboard.general
  emit(["changeCount": pb.changeCount, "text": pb.string(forType: .string) ?? NSNull(), "types": (pb.types ?? []).map { $0.rawValue }])

case "clip-write-text":
  let pb = NSPasteboard.general
  pb.clearContents()
  pb.setString(a.need("text"), forType: .string)
  emit(["changeCount": pb.changeCount])

case "panel-state":
  // Is a file panel open? Every AX call here answers within a second, and the whole check
  // gives up after "budget" seconds (PANEL_SLOW): the caller then asks System Events.
  guard AXIsProcessTrusted() else { fail("NOPERM", "Accessibility permission is off for this process") }
  guard let ra = lineApplication() else { fail("NOLINE", "LINE is not running") }
  AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), 1)
  let app = appElement(ra.processIdentifier)
  AXUIElementSetMessagingTimeout(app, 1)
  let deadline = Date().addingTimeInterval(a.double("budget") ?? 1.5)
  switch panelSheet(app, deadline: deadline) {
  case .none:
    emit(["open": false])
  case .slow:
    fail("PANEL_SLOW", "the panel check ran out of time")
  case .sheet(let sheet):
    var out: [String: Any] = ["open": true, "sheet": true]
    if Date() <= deadline, let f = frame(sheet) { out["frame"] = rectJSON(f) }
    emit(out)
  }

case "display-chain":
  emit(["chain": displayChain(a.need("dir"))])

case "display-names":
  // The names Finder and the file panels show (an extension may be hidden).
  emit(["names": a.strings("paths").map { FileManager.default.displayName(atPath: $0) }])

case "screens":
  // The displays, in the global coordinates AX and CGEvent use (top left of the main display is 0,0).
  var ids = [CGDirectDisplayID](repeating: 0, count: 16)
  var count: UInt32 = 0
  guard CGGetActiveDisplayList(16, &ids, &count) == .success else { fail("NO_DISPLAY", "the display list is not available") }
  emit(["screens": ids.prefix(Int(count)).map { id -> [String: Any] in
    var d: [String: Any] = rectJSON(CGDisplayBounds(id))
    if CGDisplayIsMain(id) != 0 { d["main"] = true }
    return d
  }])

case "find-color":
  emit(findColor(a))

case "blobs":
  emit(findBlobs(a))

case "ocr":
  emit(recognizeText(a))

case "ocr-ready":
  emit(readyRecognition(a))

case "drag-files":
  // Drags files onto LINE from a panel of this process's own (see "Dragging files onto LINE").
  dragFiles(a)

case "hit-selftest":
  // For test/native-hit.test.js only: where the window server sends a press (see hitSelfTest).
  hitSelfTest()

default:
  fail("USAGE", "unknown command: \(command)")
}
