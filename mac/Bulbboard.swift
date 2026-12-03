// Bulbboard as a Mac app: a window with the Bulbboard page, and a lamp on the menu bar.
// It shows the server that is already running (npm start or the login item) or starts one itself.
// Closing the window leaves the app on the menu bar with no page loaded; Quit asks whether the server
// stops too (Stop everything) or keeps running in the background. Background sessions belong to Claude
// Code and keep running either way. Build it with: bulbboard app (npm run app in a clone)

import AppKit
import CryptoKit
import ServiceManagement
import UserNotifications
import WebKit

// Brand: begin. The names and the data folder as src/brand.ts has them (that file says why);
// test/brand.test.ts holds them equal and runs chooseAppDirectory against the same folders.
let brandName = "Bulbboard"
let brandCli = "bulbboard"
let brandConfigDir = "bulbboard"
let envPrefix = "BULBBOARD_"
/// The server's LaunchAgent (Start at login, npm run setup), as src/setup.ts names it.
let launchAgentLabel = "com.bulbboard.server"

/// <prefix><name>: BULBBOARD_<name>. Empty counts as not set.
func envValue(_ name: String, _ env: [String: String] = ProcessInfo.processInfo.environment) -> String? {
  if let value = env[envPrefix + name], !value.isEmpty { return value }
  return nil
}

/// The data folder, in the order of chooseAppDir in src/brand.ts: <prefix>HOME, an existing
/// ~/.config/<configDir>, else a new one.
func chooseAppDirectory(env: [String: String], home: URL, exists: (URL) -> Bool) -> (url: URL, source: String) {
  if let custom = envValue("HOME", env) {
    if custom == "~" { return (home, "env") }
    if custom.hasPrefix("~/") { return (home.appendingPathComponent(String(custom.dropFirst(2))), "env") }
    return (URL(fileURLWithPath: custom), "env")
  }
  let current = home.appendingPathComponent(".config/\(brandConfigDir)")
  return (current, exists(current) ? "existing" : "new")
}
// Brand: end.

// Build: begin
/// The three files a build (mac/build-app.sh) writes last, as the bundle on disk has them now: nil when a file is missing.
/// (mac/build-app.sh removes the bundle first, writes the executable, then Info.plist, signs it last.)
struct BundleFiles {
  var executable: Date?
  var infoPlist: Date?
  var signature: Date?
}

enum BuildState: Equatable {
  /// The bundle on disk is the binary that runs (or there is no bundle to go to).
  case current
  /// Newer than the running binary, but not complete or still being written: wait.
  case building
  /// Newer, complete and quiet: relaunching is safe.
  case newer
}

/// Whether the bundle on disk is a newer build than the one that started at `launched` (its executable's
/// modification time then). A bundle counts as ready when the executable, Info.plist and the code signature
/// (written last) all exist and none changed for `settle` seconds, so a build in progress is never launched.
func buildState(launched: Date, files: BundleFiles, now: Date, settle: TimeInterval = 5) -> BuildState {
  guard let executable = files.executable, executable.timeIntervalSince(launched) > 1 else { return .current }
  guard let plist = files.infoPlist, let signature = files.signature else { return .building }
  let newest = max(executable, plist, signature)
  return now.timeIntervalSince(newest) >= settle ? .newer : .building
}

func modificationDate(_ url: URL) -> Date? {
  (try? FileManager.default.attributesOfItem(atPath: url.path))?[.modificationDate] as? Date
}

func readBundleFiles(_ bundle: URL, executable name: String) -> BundleFiles {
  BundleFiles(
    executable: modificationDate(bundle.appendingPathComponent("Contents/MacOS/\(name)")),
    infoPlist: modificationDate(bundle.appendingPathComponent("Contents/Info.plist")),
    signature: modificationDate(bundle.appendingPathComponent("Contents/_CodeSignature/CodeResources")))
}
// Build: end

/// Where Bulbboard keeps its files (chooseAppDirectory).
func appDirectory() -> URL {
  chooseAppDirectory(
    env: ProcessInfo.processInfo.environment, home: FileManager.default.homeDirectoryForCurrentUser,
    exists: { FileManager.default.fileExists(atPath: $0.path) }
  ).url
}

/// The port from settings.json, else 4747.
func configuredPort() -> Int {
  if let env = envValue("PORT"), let port = Int(env) { return port }
  let file = appDirectory().appendingPathComponent("settings.json")
  if let data = try? Data(contentsOf: file),
    let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
    let port = json["port"] as? Int
  {
    return port
  }
  return 4747
}

func readToken() -> String? {
  let file = appDirectory().appendingPathComponent("token")
  return (try? String(contentsOf: file, encoding: .utf8))?.trimmingCharacters(in: .whitespacesAndNewlines)
}

/// What setup last recorded in runtime.json (src/install.ts, {kind, node, root}): the stable node and the
/// stable root of the install it ran from (never a Homebrew Cellar path). Setup run again after an nvm
/// upgrade, after the clone moved or after a clone became a brew install updates it; the app is not rebuilt
/// for that. `kind` is for people reading the file; the app only needs the other two.
func recordedRuntime() -> (node: String?, root: String?, path: String?) {
  let file = appDirectory().appendingPathComponent("runtime.json")
  guard let data = try? Data(contentsOf: file),
    let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
  else { return (nil, nil, nil) }
  return (json["node"] as? String, json["root"] as? String, json["path"] as? String)
}

/// The PATH setup recorded for the server (src/serverPath.ts): the folder of claude first, then the rest of
/// the terminal's PATH. A login shell does not read .zshrc, where the official Claude Code installer puts
/// ~/.local/bin, so without it the server would not find claude. Nil when setup recorded none.
func recordedPath() -> String? {
  guard let path = recordedRuntime().path, !path.isEmpty else { return nil }
  return path
}

func isProject(_ folder: String) -> Bool {
  FileManager.default.fileExists(atPath: (folder as NSString).appendingPathComponent("bin/bulbboard.mjs"))
}

/// The project folder: the one setup recorded in runtime.json while it still holds Bulbboard (a stable path:
/// opt for Homebrew, so an upgrade keeps it; setup run again after a move, or from another kind of install,
/// repoints it), else the one the build script wrote into the app's Info.plist. With neither, the Info.plist
/// one, so the messages can name it.
func projectRoot() -> String? {
  let built = Bundle.main.object(forInfoDictionaryKey: "BulbboardRoot") as? String
  if let recorded = recordedRuntime().root, isProject(recorded) { return recorded }
  if let built, isProject(built) { return built }
  return built
}

/// The node `npm run setup` ran with, an absolute path (nvm and fnm put theirs on PATH only in .zshrc,
/// which the login shell below does not read). Nil when setup never recorded one.
func recordedNode() -> String? {
  guard let node = recordedRuntime().node, node.hasPrefix("/") else { return nil }
  return node
}

/// `text` inside single quotes for a shell.
func shellQuoted(_ text: String) -> String {
  "'" + text.replacingOccurrences(of: "'", with: "'\\''") + "'"
}

func launchAgentFile(_ label: String) -> URL {
  FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/LaunchAgents/\(label).plist")
}

/// The LaunchAgent serves the default folder and port; with either set by hand, this app runs its own server.
func usesLaunchAgent() -> Bool {
  envValue("HOME") == nil && envValue("PORT") == nil
    && FileManager.default.fileExists(atPath: launchAgentFile(launchAgentLabel).path)
}

/// Runs a tool off the main thread: its exit status and output, or nil when it could not start or did
/// not finish within `timeout` (lsof on a Mac under heavy load).
func runTool(_ path: String, _ arguments: [String], timeout: TimeInterval = 5) async -> (status: Int32, output: String)? {
  await withCheckedContinuation { continuation in
    DispatchQueue.global(qos: .userInitiated).async {
      let process = Process()
      process.executableURL = URL(fileURLWithPath: path)
      process.arguments = arguments
      let output = Pipe()
      process.standardOutput = output
      process.standardError = FileHandle.nullDevice
      do {
        try process.run()
      } catch {
        continuation.resume(returning: nil)
        return
      }
      let stop = DispatchWorkItem { if process.isRunning { process.terminate() } }
      DispatchQueue.global().asyncAfter(deadline: .now() + timeout, execute: stop)
      let data = output.fileHandleForReading.readDataToEndOfFile()
      process.waitUntilExit()
      stop.cancel()
      guard process.terminationReason == .exit else {
        continuation.resume(returning: nil)
        return
      }
      continuation.resume(returning: (process.terminationStatus, String(decoding: data, as: UTF8.self)))
    }
  }
}

/// Who listens on 127.0.0.1 at the port, where the app connects.
enum PortOwner {
  /// A process of yours, by pid.
  case you(pid: Int32)
  /// Nothing of yours: nothing at all, or another user's process, which lsof lists only to root.
  case notYou
  /// lsof itself failed, so nobody can tell; the token is not sent then either.
  case unknown(String)
}

/// Who listens on the port, as listenerProblem in src/launch.ts asks it. The token keeps out other
/// users, so one of theirs holding the port must not be sent it; the uid settles it.
func portOwner(port: Int) async -> PortOwner {
  guard
    let result = await runTool(
      "/usr/sbin/lsof", ["-nP", "-iTCP@127.0.0.1:\(port)", "-sTCP:LISTEN", "-Fpu"], timeout: 2)
  else { return .unknown("lsof did not start or did not finish within 2 s") }
  guard result.status == 0 else { return .notYou }
  // -F prints a "p<pid>" line, then "u<uid>" for that process.
  var pid: Int32?
  for line in result.output.split(separator: "\n") {
    if line.hasPrefix("p") { pid = Int32(line.dropFirst()) }
    if line == "u\(getuid())", let pid { return .you(pid: pid) }
  }
  return .notYou
}

/// What /api/hello?name=bulbboard answers (helloProof in src/server.ts): HMAC-SHA256 under the token of the
/// port and the nonce.
func helloProof(token: String, port: Int, nonce: String) -> String {
  let code = HMAC<SHA256>.authenticationCode(
    for: Data("\(brandCli)-hello:\(port):\(nonce)".utf8), using: SymmetricKey(data: Data(token.utf8)))
  return code.map { String(format: "%02x", $0) }.joined()
}

/// No cache and no cookies on disk: every answer holds live state, and requests carry the token.
let api = URLSession(configuration: .ephemeral)

/// Whether the server on the port holds the token, asked without sending it, as the page's handshake does
/// (public/handshake.js). Cheaper than lsof, so the menu bar asks this before each reading.
func serverProves(port: Int, token: String) async -> Bool {
  let nonce = (0..<16).map { _ in String(format: "%02x", UInt8.random(in: 0...255)) }.joined()
  guard let url = URL(string: "http://127.0.0.1:\(port)/api/hello?nonce=\(nonce)&name=\(brandCli)"),
    let (data, response) = try? await api.data(for: URLRequest(url: url, timeoutInterval: 3)),
    (response as? HTTPURLResponse)?.statusCode == 200,
    let body = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
    let proof = body["proof"] as? String
  else { return false }
  return proof == helloProof(token: token, port: port, nonce: nonce)
}

/// GET /api/menubar (src/menubar.ts): what the lamp shows and what Quit asks. The server decides it.
struct MenuBarState: Decodable {
  struct Waiting: Decodable {
    let name: String
    let `where`: String
    let id: String?
    let orchestrator: Bool
  }
  struct Update: Decodable {
    let label: String
    let detail: String
    let canRestart: Bool
  }
  struct Quit: Decodable {
    let title: String
    let detail: String
    let stop: String
    let keep: String
  }
  let lamp: String
  let waiting: [Waiting]
  let waitingCount: Int
  let badge: String
  let summary: String
  let update: Update?
  let quit: Quit
}

/// What the menu bar knows of the server: nothing answers, or Bulbboard does (with its state, unless
/// it is older than this app and has no /api/menubar).
enum ServerReading {
  case down
  case up(MenuBarState?)
}

func readServer(port: Int) async -> ServerReading {
  guard let token = readToken(), await serverProves(port: port, token: token) else { return .down }
  guard let url = URL(string: "http://127.0.0.1:\(port)/api/menubar") else { return .up(nil) }
  var request = URLRequest(url: url, timeoutInterval: 3)
  request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
  guard let (data, response) = try? await api.data(for: request), (response as? HTTPURLResponse)?.statusCode == 200
  else { return .up(nil) }
  return .up(try? JSONDecoder().decode(MenuBarState.self, from: data))
}

// Lamp tokens: begin. Generated by `node scripts/lamp-tokens.ts --write` from public/palette.css (the small size of
// docs/lamps.md and the colours of Calling) and public/styles.css (the gap of Calling); test/menubar.test.ts fails
// when it differs from what that makes. Do not edit it by hand.
enum LampToken {
  struct Stop {
    let at: CGFloat
    let rgb: UInt32
  }
  /// The face and the band of the ring round it, in points; the outer size is the face plus the ring on both sides.
  static let face: CGFloat = 12
  static let ring: CGFloat = 2
  static let outer: CGFloat = 16
  /// Calling keeps this much between its face and its ring.
  static let callGap: CGFloat = 1
  /// Quiet's unlit face as the strength of the ink against its full ring; Working and Quiet are template ink, which has only
  /// alpha (scripts/lamp-tokens.ts, TEMPLATE_UNLIT_FACE, says where the number comes from).
  static let unlitFace: CGFloat = 0.35
  /// The Calling face's radial gradient and its ring, for a dark and for a light menu bar.
  static let callFaceDark = [Stop(at: 0, rgb: 0xFFE6E6), Stop(at: 0.45, rgb: 0xFF8F8F), Stop(at: 1, rgb: 0xC24E5A)]
  static let callFaceLight = [Stop(at: 0, rgb: 0xFFE6E6), Stop(at: 0.45, rgb: 0xE0566B), Stop(at: 1, rgb: 0xC24E5A)]
  static let callRingDark: UInt32 = 0xFF8F8F
  static let callRingLight: UInt32 = 0xB3263E
}
// Lamp tokens: end.

// Lamp: begin.
/// The menu bar lamp is the page's lamp component (docs/lamps.md) at its small size, in the page's three looks and no
/// others (README, The lamps): Calling is rose with a ring apart from its face, which no other lamp has; Working is lit
/// all over; Quiet is an unlit face in its ring. When no server answers it is Quiet too, as the page's board is, and
/// the words say why (the tooltip, the first line of the menu). It does not pulse: the shape says it, and the menu bar
/// stays still. The geometry (the face, the ring, Calling's gap) and Calling's colours are tokens of the page (LampToken,
/// generated), all in whole points, so the face and the ring are centred on one point at 1x and at 2x; the image is
/// exactly the outer size and the status item centres it. Working and Quiet are not drawn in the page's colours: they
/// are template ink, black and clear, which macOS tints for the bar (white on a dark one), and Quiet's unlit face is
/// that ink at the strength LampToken.unlitFace says.
enum Lamp: String {
  case waiting, busy, quiet

  /// The menu bar's lamp. Working and Quiet are templates (black and clear: macOS makes them white on a dark bar);
  /// Calling keeps its rose and draws its ring and face for the bar's appearance at the moment it is drawn.
  var image: NSImage {
    let side = LampToken.outer
    let image = NSImage(size: NSSize(width: side, height: side), flipped: false) { rect in
      let dark = NSAppearance.currentDrawing().bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
      self.draw(in: rect, dark: dark, ink: .black)
      return true
    }
    image.isTemplate = self != .waiting
    return image
  }

  /// The lamp in `rect`, which is LampToken.outer square: `ink` is the colour of Working and Quiet, `dark` picks the
  /// colours of Calling.
  func draw(in rect: NSRect, dark: Bool, ink: NSColor) {
    let face = rect.insetBy(dx: LampToken.ring, dy: LampToken.ring)
    // The ring is a band outside the face: a stroke as wide as the band, on its middle.
    let band = NSBezierPath(ovalIn: rect.insetBy(dx: LampToken.ring / 2, dy: LampToken.ring / 2))
    band.lineWidth = LampToken.ring
    func colour(_ rgb: UInt32) -> NSColor {
      NSColor(srgbRed: CGFloat(rgb >> 16 & 0xFF) / 255, green: CGFloat(rgb >> 8 & 0xFF) / 255, blue: CGFloat(rgb & 0xFF) / 255, alpha: 1)
    }
    switch self {
    case .busy:
      // Lit all over: the face and the band are one disc.
      ink.setFill()
      NSBezierPath(ovalIn: rect).fill()
    case .quiet:
      ink.withAlphaComponent(LampToken.unlitFace).setFill()
      NSBezierPath(ovalIn: face).fill()
      ink.setStroke()
      band.stroke()
    case .waiting:
      let call = face.insetBy(dx: LampToken.callGap, dy: LampToken.callGap)
      let stops = dark ? LampToken.callFaceDark : LampToken.callFaceLight
      let gradient = NSGradient(colors: stops.map { colour($0.rgb) }, atLocations: stops.map { $0.at }, colorSpace: .sRGB)
      // CSS's `radial-gradient(circle at 50% 50%, …)` ends at the farthest corner of the face's box, so the circle's
      // edge is at 71% of the stops, as on the page.
      NSGraphicsContext.saveGraphicsState()
      NSBezierPath(ovalIn: call).addClip()
      let middle = NSPoint(x: call.midX, y: call.midY)
      gradient?.draw(fromCenter: middle, radius: 0, toCenter: middle, radius: call.width / 2 * 2.0.squareRoot(), options: [])
      NSGraphicsContext.restoreGraphicsState()
      colour(dark ? LampToken.callRingDark : LampToken.callRingLight).setStroke()
      band.stroke()
    }
  }
}
// Lamp: end.

// Notice: begin
// The way from the server to this app, for notifications (src/appChannel.ts says why). A Unix domain socket
// in the data folder, owner only; one request is one line of JSON, and nothing else is accepted. The block
// holds only Foundation, so test/mac-notice.test.ts compiles it as it is.

/// A notification the server asks this app to post. `path` is a path of the local page, or nil.
struct AppNotice: Equatable {
  let title: String
  let message: String
  let path: String?
}

/// The longest request line, and the longest title or message, as the server cuts them (NOTICE_TEXT_MAX).
let noticeLineLimit = 4096
let noticeTextLimit = 300
/// The paths a notice may carry (NOTICE_PATH in src/appChannel.ts): the page, a session's terminal by its
/// background id, the orchestrator, or the Inbox. Not a URL: the app opens the page it already runs.
// \z, not $: in ICU $ also matches before a final newline, which the server's pattern (NOTICE_PATH) does not.
let noticePathPattern = "^/(\\?app=(open:[A-Za-z0-9_-]{1,80}|orchestrator|inbox))?\\z"

/// The notice in one request line, or nil for anything that is not exactly our shape: other keys, another
/// version, a title or message that is not text, a path that is not one of the page's.
func parseNotice(_ line: Data) -> AppNotice? {
  guard line.count <= noticeLineLimit,
    let object = (try? JSONSerialization.jsonObject(with: line)) as? [String: Any]
  else { return nil }
  guard Set(object.keys).isSubset(of: ["v", "title", "message", "path"]),
    let version = object["v"] as? NSNumber, version.intValue == 1, CFGetTypeID(version) != CFBooleanGetTypeID(),
    let title = object["title"] as? String, !title.isEmpty, title.count <= noticeTextLimit,
    let message = object["message"] as? String, message.count <= noticeTextLimit
  else { return nil }
  var path: String?
  if let raw = object["path"] {
    guard let text = raw as? String, text.range(of: noticePathPattern, options: .regularExpression) != nil else { return nil }
    path = text
  }
  return AppNotice(title: title, message: message, path: path)
}

/// What a request line asks of the app: to post a notice, or (version 2) how macOS stands on its notifications,
/// which posts nothing and never asks macOS for the permission. The same words as the server's STATUS_LINE
/// (src/appChannel.ts); an older app does not know version 2 and answers "no invalid" (or a bare "no").
enum AppRequest: Equatable {
  case notice(AppNotice)
  case status
}

func parseRequest(_ line: Data) -> AppRequest? {
  if line.count <= noticeLineLimit,
    let object = (try? JSONSerialization.jsonObject(with: line)) as? [String: Any],
    Set(object.keys) == ["v", "ask"],
    let version = object["v"] as? NSNumber, version.intValue == 2, CFGetTypeID(version) != CFBooleanGetTypeID(),
    object["ask"] as? String == "notifications"
  {
    return .status
  }
  return parseNotice(line).map { .notice($0) }
}

/// What a click on a notification opens: the window as it is, a session's terminal, the orchestrator, the Inbox.
enum NoticeTarget: Equatable {
  case window
  case session(String)
  case orchestrator
  case inbox
}

/// The target of a path that passed parseNotice (and of one stored in a notification before this app quit).
func noticeTarget(path: String?) -> NoticeTarget? {
  guard let path, path.range(of: noticePathPattern, options: .regularExpression) != nil else { return nil }
  if path == "/" { return .window }
  let value = String(path.dropFirst("/?app=".count))
  if value == "orchestrator" { return .orchestrator }
  if value == "inbox" { return .inbox }
  if value.hasPrefix("open:") { return .session(String(value.dropFirst("open:".count))) }
  return nil
}

/// The answer to a status request for what macOS says about this app's notification permission, as the raw value of
/// UNAuthorizationStatus (the block holds only Foundation, so it cannot name the type; the app passes `rawValue`).
/// Every case is named: allowed (authorized, provisional, ephemeral) is `.posted`, undecided is `.undecided`, denied is
/// `.denied`, and a status this build does not know is `.late`, which the server reads as unknown, never as denied.
func permissionOutcome(rawStatus: Int) -> NoticeOutcome {
  let notDetermined = 0, denied = 1, authorized = 2, provisional = 3, ephemeral = 4
  switch rawStatus {
  case authorized, provisional, ephemeral: return .posted
  case notDetermined: return .undecided
  case denied: return .denied
  default: return .late
  }
}

/// What became of a notice: it was posted, or why not. The word after "no" in the answer (AppWhy in src/appChannel.ts),
/// which the server turns into what Settings says to do; "invalid" and "late" are the listener's own.
enum NoticeOutcome: String {
  case posted, denied, undecided, failed, invalid, late
}

/// Listens on a Unix socket for notice lines and answers each with "ok" (post(…) said it posted the notice)
/// or "no <why>". Only the same account may connect (the socket is 0600, and the peer's
/// uid is checked as well), a client that is silent for two seconds is dropped, and a line over the limit
/// is refused.
/// How long a request waits for its post before the app answers "no" and drops the notice. The server waits
/// clearly longer (SEND_TIMEOUT_MS in src/appChannel.ts, three times as long), so a "no" always reaches it
/// before it gives up and falls back to osascript: a notice is posted by one of the two, never both.
let noticeAnswerSeconds = 1.0

/// One request's right to be posted: the post claims it just before it adds the notification, and the wait
/// that ran out abandons it. Whichever comes first wins, so a notice answered "no" is never posted afterwards.
final class NoticeTicket {
  private let lock = NSLock()
  private var state = 0  // 0 open, 1 claimed, 2 abandoned

  /// True when the notice may still be posted (and now will be).
  func claim() -> Bool {
    lock.lock()
    defer { lock.unlock() }
    if state == 2 { return false }
    state = 1
    return true
  }

  /// True when the notice will not be posted; false when it already is (the answer is then the post's).
  func abandon() -> Bool {
    lock.lock()
    defer { lock.unlock() }
    if state == 1 { return false }
    state = 2
    return true
  }

  var abandoned: Bool {
    lock.lock()
    defer { lock.unlock() }
    return state == 2
  }
}

final class NoticeListener {
  let path: String
  /// The account whose requests are served: this one. A parameter so a test can name another.
  private let uid: uid_t
  private let post: (AppNotice, NoticeTicket, @escaping (NoticeOutcome) -> Void) -> Void
  /// Answers a status request: `.posted` when notifications are allowed, else `.denied` or `.undecided`. Posts nothing.
  private let status: (@escaping (NoticeOutcome) -> Void) -> Void
  private var descriptor: Int32 = -1
  private var source: DispatchSourceRead?
  private let queue = DispatchQueue(label: "bulbboard.notice")

  init(
    path: String, uid: uid_t = getuid(), status: @escaping (@escaping (NoticeOutcome) -> Void) -> Void,
    post: @escaping (AppNotice, NoticeTicket, @escaping (NoticeOutcome) -> Void) -> Void
  ) {
    self.path = path
    self.uid = uid
    self.status = status
    self.post = post
  }

  private func address() -> sockaddr_un? {
    var address = sockaddr_un()
    address.sun_family = sa_family_t(AF_UNIX)
    let bytes = Array(path.utf8)
    // sun_path holds 104 bytes, one of them the closing zero.
    guard bytes.count < MemoryLayout.size(ofValue: address.sun_path) else { return nil }
    withUnsafeMutableBytes(of: &address.sun_path) { buffer in
      for (i, byte) in bytes.enumerated() { buffer[i] = byte }
    }
    return address
  }

  /// Why it could not listen, or nil. Another app already listening is left alone; a socket file nobody
  /// listens on (the app was killed) is replaced.
  func start() -> String? {
    guard var address = address() else { return "the socket path is too long" }
    // A client that is gone before the answer is written must not end the app: on macOS SO_NOSIGPIPE is
    // refused on a socket whose peer has already closed it, and the write then raises SIGPIPE.
    signal(SIGPIPE, SIG_IGN)
    let probe = socket(AF_UNIX, SOCK_STREAM, 0)
    if probe >= 0 {
      let reached = withUnsafePointer(to: &address) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(probe, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
      }
      close(probe)
      if reached == 0 { return "another Bulbboard app already listens" }
    }
    var info = stat()
    if lstat(path, &info) == 0 {
      guard (info.st_mode & S_IFMT) == S_IFSOCK, info.st_uid == getuid() else { return "\(path) is not ours" }
      unlink(path)
    }
    let fd = socket(AF_UNIX, SOCK_STREAM, 0)
    guard fd >= 0 else { return "no socket" }
    // Made 0600 from the start, not chmod'd afterwards: no moment in which the umask's mode is the socket's.
    let previousMask = umask(0o177)
    let bound = withUnsafePointer(to: &address) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
    }
    umask(previousMask)
    guard bound == 0, chmod(path, 0o600) == 0, listen(fd, 8) == 0 else {
      close(fd)
      return String(cString: strerror(errno))
    }
    _ = fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK)
    descriptor = fd
    let reader = DispatchSource.makeReadSource(fileDescriptor: fd, queue: queue)
    reader.setEventHandler { [weak self] in self?.accepted() }
    reader.resume()
    source = reader
    return nil
  }

  func stop() {
    source?.cancel()
    source = nil
    if descriptor >= 0 {
      close(descriptor)
      descriptor = -1
      unlink(path)
    }
  }

  private func accepted() {
    while true {
      let client = accept(descriptor, nil, nil)
      if client < 0 { return }
      DispatchQueue.global().async { [weak self] in self?.serve(client) }
    }
  }

  private func serve(_ client: Int32) {
    defer { close(client) }
    var peer: uid_t = 0
    var group: gid_t = 0
    guard getpeereid(client, &peer, &group) == 0, peer == uid else { return }
    var on: Int32 = 1
    setsockopt(client, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
    _ = fcntl(client, F_SETFL, fcntl(client, F_GETFL) & ~O_NONBLOCK)
    var timeout = timeval(tv_sec: 2, tv_usec: 0)
    setsockopt(client, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))

    var line = Data()
    var chunk = [UInt8](repeating: 0, count: 1024)
    while line.count <= noticeLineLimit, !line.contains(10) {
      let n = read(client, &chunk, chunk.count)
      if n <= 0 { break }
      line.append(contentsOf: chunk[0..<n])
    }
    let reply: (NoticeOutcome) -> Void = { outcome in
      let text = Array((outcome == .posted ? "ok\n" : "no \(outcome.rawValue)\n").utf8)
      _ = write(client, text, text.count)
    }
    guard let newline = line.firstIndex(of: 10), let request = parseRequest(line.prefix(upTo: newline)) else {
      reply(.invalid)
      return
    }
    guard case .notice(let notice) = request else {
      // A status request: macOS's answer, with nothing to post and so nothing to abandon.
      let asked = DispatchSemaphore(value: 0)
      var outcome = NoticeOutcome.late
      status {
        outcome = $0
        asked.signal()
      }
      // `outcome` is written only by the callback, which signals after it: never on the timeout path, where the
      // callback may still run on another thread.
      let answered = asked.wait(timeout: .now() + noticeAnswerSeconds) == .success
      reply(answered ? outcome : .late)
      return
    }
    // The page and the notification centre are the main actor's; this thread waits for its answer.
    let done = DispatchSemaphore(value: 0)
    var outcome = NoticeOutcome.failed
    let ticket = NoticeTicket()
    post(notice, ticket) {
      outcome = $0
      done.signal()
    }
    if done.wait(timeout: .now() + noticeAnswerSeconds) == .timedOut {
      // Too late to say ok in time: the notice is dropped, unless the post got there first.
      if ticket.abandon() {
        reply(.late)
        return
      }
      _ = done.wait(timeout: .now() + noticeAnswerSeconds)
    }
    reply(outcome)
  }
}
// Notice: end

/// What the page should do when the window opens from the menu (public/macapp.js): the same as its buttons.
enum Intent {
  case session(String)
  case orchestrator
  case inbox
  case restart

  /// A background id as the page and the server take it.
  static func session(id: String?) -> Intent? {
    guard let id, id.range(of: "^[A-Za-z0-9_-]{1,80}$", options: .regularExpression) != nil else { return nil }
    return .session(id)
  }

  var query: String {
    switch self {
    case .session(let id): return "app=open:\(id)"
    case .orchestrator: return "app=orchestrator"
    case .inbox: return "app=inbox"
    case .restart: return "app=restart"
    }
  }

  var script: String {
    let json: String
    switch self {
    case .session(let id): json = "{\"kind\":\"session\",\"id\":\"\(id)\"}"
    case .orchestrator: json = "{\"kind\":\"orchestrator\"}"
    case .inbox: json = "{\"kind\":\"inbox\"}"
    case .restart: json = "{\"kind\":\"restart\"}"
    }
    return "window.bulbboardIntent ? (window.bulbboardIntent(\(json)), true) : false"
  }
}

/// Identifies this app's notifications: their thread, and the start of each request's identifier.
let notificationThread = "com.bulbboard.app"

/// Whether macOS was asked in this run for the permission a notice needs while it was still undecided: once, so a
/// notice never opens the question again and again.
nonisolated(unsafe) var askedForPermission = false

/// How macOS stands on this app's notifications, for a status request (src/appChannel.ts): `.posted` when they are
/// allowed, `.undecided` when macOS has not been asked, `.denied` when it was refused (permissionOutcome maps
/// every status). Unlike postNotice it never asks macOS for the permission and posts nothing.
func notificationStatus(done: @escaping (NoticeOutcome) -> Void) {
  UNUserNotificationCenter.current().getNotificationSettings { settings in
    done(permissionOutcome(rawStatus: settings.authorizationStatus.rawValue))
  }
}

/// Posts a notice as this app; `done` says why not when notifications are not allowed (denied, or still undecided:
/// then macOS is asked now, once per run, in case its question at launch was missed) or could not be added.
func postNotice(_ notice: AppNotice, ticket: NoticeTicket, done: @escaping (NoticeOutcome) -> Void) {
  let center = UNUserNotificationCenter.current()
  center.getNotificationSettings { settings in
    guard settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional else {
      if settings.authorizationStatus == .notDetermined {
        if !askedForPermission {
          askedForPermission = true
          center.requestAuthorization(options: [.alert]) { _, _ in }
        }
        done(.undecided)
      } else {
        done(.denied)
      }
      return
    }
    let content = UNMutableNotificationContent()
    content.title = brandName
    content.subtitle = notice.title
    content.body = notice.message
    content.threadIdentifier = notificationThread
    if let path = notice.path { content.userInfo = ["path": path] }
    let request = UNNotificationRequest(identifier: "\(notificationThread).\(UUID().uuidString)", content: content, trigger: nil)
    // The server may have given up on this notice and shown it another way already.
    guard ticket.claim() else {
      done(.late)
      return
    }
    center.add(request) { error in done(error == nil ? .posted : .failed) }
  }
}

/// What Quit does: ask, or the answer kept after Don't ask again (changed in the page's settings).
enum QuitAnswer: String {
  case ask, keep, stop, cancel
}

/// The app's login item (SMAppService), in the words public/macapp.js reads.
func loginItemStatus() -> String {
  guard #available(macOS 13.0, *) else { return "unsupported" }
  switch SMAppService.mainApp.status {
  case .enabled: return "enabled"
  case .requiresApproval: return "requiresApproval"
  case .notFound: return "notFound"
  case .notRegistered: return "notRegistered"
  @unknown default: return "unknown"
  }
}

func setLoginItem(_ on: Bool) -> String? {
  guard #available(macOS 13.0, *) else { return "Opening the app at login needs macOS 13 or later." }
  do {
    if on { try SMAppService.mainApp.register() } else { try SMAppService.mainApp.unregister() }
    return nil
  } catch {
    if !on && SMAppService.mainApp.status == .notRegistered { return nil }
    return "macOS did not \(on ? "add the app to" : "remove the app from") Login Items: \(error.localizedDescription)"
  }
}

/// Add folder in the app (public/macapp.js chooseFolder): macOS's folder window, as a sheet on the page's window
/// when there is one. `done` gets the folder's path, or nil for Cancel.
@MainActor
func chooseFolder(on window: NSWindow?, done: @escaping @MainActor (String?) -> Void) {
  let panel = NSOpenPanel()
  panel.canChooseDirectories = true
  panel.canChooseFiles = false
  panel.allowsMultipleSelection = false
  panel.canCreateDirectories = false
  panel.prompt = "Choose"
  panel.message = "Choose a folder that holds your git repos"
  if let window {
    panel.beginSheetModal(for: window) { response in
      MainActor.assumeIsolated { done(response == .OK ? panel.url?.path : nil) }
    }
  } else {
    done(panel.runModal() == .OK ? panel.url?.path : nil)
  }
}

/// The page's way to the app (public/macapp.js): the app's own settings, its login item and the folder window. Only the
/// Bulbboard page in this app's window reaches it. Weak, so the page does not keep the app alive.
final class AppBridge: NSObject, WKScriptMessageHandlerWithReply {
  weak var owner: AppDelegate?

  init(owner: AppDelegate) {
    self.owner = owner
  }

  func userContentController(
    _ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
    replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void
  ) {
    let origin = message.frameInfo.securityOrigin
    guard let owner, message.frameInfo.isMainFrame, origin.host == "127.0.0.1", origin.port == owner.port,
      let body = message.body as? [String: Any], let kind = body["kind"] as? String
    else {
      replyHandler(nil, "Only the Bulbboard page asks this app.")
      return
    }
    switch kind {
    case "prefs":
      replyHandler(["quit": owner.savedQuitAnswer.rawValue, "loginItem": loginItemStatus()], nil)
    case "quit":
      guard let value = body["value"] as? String, let answer = QuitAnswer(rawValue: value), answer != .cancel else {
        replyHandler(["ok": false], nil)
        return
      }
      owner.savedQuitAnswer = answer
      replyHandler(["ok": true], nil)
    case "loginItem":
      guard let on = body["on"] as? Bool else {
        replyHandler(["ok": false, "message": "Expected on: true or false."], nil)
        return
      }
      let problem = setLoginItem(on)
      replyHandler(["ok": problem == nil, "status": loginItemStatus(), "message": problem ?? ""], nil)
    case "chooseFolder":
      chooseFolder(on: owner.window) { path in
        replyHandler(path.map { ["outcome": "chosen", "path": $0] } ?? ["outcome": "cancelled"], nil)
      }
    default:
      replyHandler(nil, "Unknown message.")
    }
  }
}

// MARK: loading screen

// Loading screen: begin (test/loading-screen.test.ts compiles this block as it is, with Foundation only)
/// The scheme the loading screen loads under (bulbboard-app://page/loading.html). WebKit does not run ES modules
/// from file://, and the screen is the page's own modules, so the package's files are handed out here instead.
let packageScheme = "bulbboard-app"

/// The content type of a file of public/ the loading screen may ask for, by extension; nil for anything else.
func packageFileType(_ name: String) -> String? {
  switch (name as NSString).pathExtension {
  case "html": return "text/html; charset=utf-8"
  case "js": return "text/javascript; charset=utf-8"
  case "css": return "text/css; charset=utf-8"
  case "svg": return "image/svg+xml"
  case "woff2": return "font/woff2"
  default: return nil
  }
}

/// A flat file of the package's public/ folder by plain name (letters, digits, - _ and one dot), so no path can
/// climb out of the folder, and only one of the types above, as src/server.ts's PUBLIC_NAME allows. Nil otherwise.
func packageFile(in folder: URL, path: String) -> (url: URL, type: String)? {
  let name = String(path.drop(while: { $0 == "/" }))
  guard name.range(of: #"^[A-Za-z0-9_-]+\.[A-Za-z0-9]+$"#, options: .regularExpression) != nil,
    let type = packageFileType(name)
  else { return nil }
  return (folder.appendingPathComponent(name), type)
}

/// What the window's own screen says (the loading screen, or plain words when its files are not there).
enum Screen: String {
  /// Bulbboard's server is starting.
  case starting
  /// Bulbboard is not running and this app cannot start it.
  case offline
  /// Something went wrong: the title says what, the detail why.
  case error
}

/// The address of the loading screen for these words (loading.js reads them from the query).
func loadingScreenURL(_ screen: Screen, title: String?, detail: String?) -> URL? {
  var parts = URLComponents()
  parts.scheme = packageScheme
  parts.host = "page"
  parts.path = "/loading.html"
  parts.queryItems = [URLQueryItem(name: "kind", value: screen.rawValue)]
    + [("title", title), ("detail", detail)].compactMap { name, value in value.map { URLQueryItem(name: name, value: $0) } }
  return parts.url
}
// Loading screen: end

/// Where the loading screen is: public/loading.html of the installed package (the folder setup recorded, else
/// the one the app was built for). Nil when there is no such file, and the window then says its words plainly.
func loadingScreenFolder() -> URL? {
  guard let root = projectRoot() else { return nil }
  let folder = URL(fileURLWithPath: (root as NSString).appendingPathComponent("public"), isDirectory: true)
  return FileManager.default.fileExists(atPath: folder.appendingPathComponent("loading.html").path) ? folder : nil
}

/// Hands the loading screen its files from disk: no network, and no server needed.
final class PackageFiles: NSObject, WKURLSchemeHandler {
  func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
    guard let url = urlSchemeTask.request.url, let folder = loadingScreenFolder(),
      let file = packageFile(in: folder, path: url.path),
      let data = try? Data(contentsOf: file.url),
      let response = HTTPURLResponse(
        url: url, statusCode: 200, httpVersion: "HTTP/1.1",
        headerFields: ["Content-Type": file.type, "Content-Length": String(data.count), "Cache-Control": "no-store"])
    else {
      urlSchemeTask.didFailWithError(URLError(.fileDoesNotExist))
      return
    }
    urlSchemeTask.didReceive(response)
    urlSchemeTask.didReceive(data)
    urlSchemeTask.didFinish()
  }

  func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {}
}

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, NSMenuDelegate, WKNavigationDelegate,
  WKUIDelegate, UNUserNotificationCenterDelegate
{
  /// The window and its page exist only while the window is open; closing it ends the page's process.
  var window: NSWindow?
  var webView: WKWebView?
  var statusItem: NSStatusItem!
  /// The server this app started itself, when there was no LaunchAgent to start. Nil otherwise.
  var server: Process?
  let port = configuredPort()
  /// Why the last check could not tell who holds the port (lsof failed); nil when it could.
  var portProblem: String?
  /// How many times the page was loaded, for a new address each time (connect).
  var loads = 0
  /// The token the page in the window was loaded with; the window loads again when the token file holds another.
  var pageToken: String?
  /// When the page's process ended lately, for the limit on loading it again by itself.
  var crashReloads: [Date] = []
  /// The last reading for the menu bar, and whether one is on its way.
  var reading: ServerReading = .down
  var reads = 0
  var readingNow = false
  /// While this app waits for a server it started.
  var starting = false
  /// Quit was answered; the next applicationShouldTerminate goes ahead.
  var quitDecided = false
  var poll: Timer?
  /// Where the server hands notifications to this app (NoticeListener); nil when it could not listen.
  var notices: NoticeListener?
  /// The executable's modification time when this app started, and what the bundle on disk is now (buildState).
  let launchedBuild: Date? = modificationDate(Bundle.main.executableURL ?? URL(fileURLWithPath: "/"))
  var buildNow: BuildState = .current

  /// A few stat calls, on menu open and with the slow timer; nothing else watches the disk.
  func checkBuild() {
    guard let launched = launchedBuild, let name = Bundle.main.executableURL?.lastPathComponent else { return }
    buildNow = buildState(launched: launched, files: readBundleFiles(Bundle.main.bundleURL, executable: name), now: Date())
  }

  /// Kept in this app's defaults, only after Don't ask again; the page's settings change it back.
  var savedQuitAnswer: QuitAnswer {
    get { QuitAnswer(rawValue: UserDefaults.standard.string(forKey: "quitAnswer") ?? "") ?? .ask }
    set {
      if newValue == .ask || newValue == .cancel {
        UserDefaults.standard.removeObject(forKey: "quitAnswer")
      } else {
        UserDefaults.standard.set(newValue.rawValue, forKey: "quitAnswer")
      }
    }
  }

  func applicationDidFinishLaunching(_ notification: Notification) {
    buildMenu()
    statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    statusItem.button?.imagePosition = .imageLeading
    // Digits of one width, so the lamp does not shift as the count changes; the menu bar picks the colour.
    statusItem.button?.font = NSFont.monospacedDigitSystemFont(ofSize: NSFont.systemFontSize, weight: .regular)
    let menu = NSMenu()
    menu.delegate = self
    statusItem.menu = menu
    showReading()
    checkBuild()
    startNotices()
    showWindow()
    // Seldom and small: a proof (/api/hello) and /api/menubar, every 12 s.
    let timer = Timer(timeInterval: 12, repeats: true) { [weak self] _ in
      self?.checkBuild()
      Task { @MainActor in await self?.refresh() }
    }
    timer.tolerance = 3
    RunLoop.main.add(timer, forMode: .common)
    poll = timer
  }

  // MARK: notifications

  /// Notifications the server asks this app to post (src/appChannel.ts): as Bulbboard, not as Script Editor,
  /// so a click opens this app on the session or Needs you that caused it. Permission is asked once, the
  /// first time; until it is given (or when it is refused) the answer is "no" and the server falls back to osascript.
  func startNotices() {
    let center = UNUserNotificationCenter.current()
    center.delegate = self
    center.getNotificationSettings { settings in
      if settings.authorizationStatus == .notDetermined {
        center.requestAuthorization(options: [.alert]) { _, _ in }
      }
    }
    let listener = NoticeListener(path: appDirectory().appendingPathComponent("app.sock").path, status: notificationStatus) { notice, ticket, done in
      postNotice(notice, ticket: ticket, done: done)
    }
    if let problem = listener.start() {
      NSLog("Bulbboard: notifications through the server are off: \(problem)")
    } else {
      notices = listener
    }
  }

  func applicationWillTerminate(_ notification: Notification) {
    notices?.stop()
  }

  /// Also while this app is in front: the page's lamps show the same, but a banner is what the setting promises.
  func userNotificationCenter(
    _ center: UNUserNotificationCenter, willPresent notification: UNNotification,
    withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    completionHandler([.banner])
  }

  /// A click on a notification: the app comes forward on the view its path names.
  func userNotificationCenter(
    _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
    withCompletionHandler completionHandler: @escaping () -> Void
  ) {
    let path = response.notification.request.content.userInfo["path"] as? String
    if response.actionIdentifier == UNNotificationDefaultActionIdentifier {
      Task { @MainActor in
        switch noticeTarget(path: path) ?? .window {
        case .window: self.showWindow()
        case .session(let id): self.showWindow(Intent.session(id: id))
        case .orchestrator: self.showWindow(.orchestrator)
        case .inbox: self.showWindow(.inbox)
        }
      }
    }
    completionHandler()
  }

  /// Closing the window keeps the app on the menu bar.
  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

  /// Opening the app again (Finder, Spotlight, open) shows the window.
  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
    if !flag { showWindow() }
    return true
  }

  // MARK: window

  func showWindow(_ intent: Intent? = nil) {
    NSApp.setActivationPolicy(.regular)
    NSApp.activate(ignoringOtherApps: true)
    if let window {
      window.makeKeyAndOrderFront(nil)
      guard let intent else { return }
      // A loaded page takes the intent at once; otherwise it loads with the intent in its address.
      if let webView, !webView.isLoading, webView.url?.host == "127.0.0.1" {
        webView.evaluateJavaScript(intent.script) { [weak self] result, _ in
          if (result as? Bool) != true { Task { @MainActor in await self?.connect(intent) } }
        }
      } else {
        Task { await connect(intent) }
      }
      return
    }
    let config = WKWebViewConfiguration()
    config.userContentController.addScriptMessageHandler(AppBridge(owner: self), contentWorld: .page, name: "bulbboardApp")
    config.setURLSchemeHandler(PackageFiles(), forURLScheme: packageScheme)
    let webView = WKWebView(frame: .zero, configuration: config)
    webView.navigationDelegate = self
    webView.uiDelegate = self
    webView.setValue(false, forKey: "drawsBackground")

    let window = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 1440, height: 900),
      styleMask: [.titled, .closable, .miniaturizable, .resizable],
      backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.delegate = self
    window.title = "Bulbboard"
    window.backgroundColor = NSColor(red: 0x1d / 255, green: 0x0f / 255, blue: 0x23 / 255, alpha: 1)
    window.contentView = webView
    window.setFrameAutosaveName("BulbboardMain")
    if window.frame.origin == .zero { window.center() }
    self.window = window
    self.webView = webView
    window.makeKeyAndOrderFront(nil)

    showMessage(.starting, detail: "Starting Bulbboard…")
    Task { await connect(intent) }
  }

  /// The window closed (red button, ⌘W): the page goes with it, so nothing draws or runs for a window
  /// nobody sees, and the app stays on the menu bar without a Dock icon.
  func windowWillClose(_ notification: Notification) {
    guard let closing = notification.object as? NSWindow, closing === window else { return }
    if let webView {
      webView.stopLoading()
      webView.navigationDelegate = nil
      webView.uiDelegate = nil
      webView.configuration.userContentController.removeAllScriptMessageHandlers()
      webView.removeFromSuperview()
    }
    closing.contentView = nil
    webView = nil
    window = nil
    NSApp.setActivationPolicy(.accessory)
  }

  // MARK: server

  /// Whether a Bulbboard that takes this token answers on the port, as bulbboardAnswers in
  /// src/launch.ts asks it: a listener of yours (checked before the token is sent anywhere) whose
  /// /api/sessions returns a session list. The page, and so the token in its link, loads only after a yes.
  func serverAnswers() async -> Bool {
    switch await portOwner(port: port) {
    case .you: portProblem = nil
    case .notYou:
      portProblem = nil
      return false
    case .unknown(let why):
      portProblem = why
      return false
    }
    guard let token = readToken(), let url = URL(string: "http://127.0.0.1:\(port)/api/sessions") else { return false }
    var request = URLRequest(url: url, timeoutInterval: 2)
    request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    guard let (data, response) = try? await api.data(for: request),
      (response as? HTTPURLResponse)?.statusCode == 200,
      let body = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    else { return false }
    return body["sessions"] is [Any]
  }

  func connect(_ intent: Intent? = nil) async {
    if !(await serverAnswers()) {
      guard let root = projectRoot() else {
        showMessage(
          .offline, title: "Bulbboard isn’t running",
          detail: "This app does not know where Bulbboard is installed, so it cannot start it. Rebuild the app with bulbboard app.")
        return
      }
      starting = true
      showReading()
      guard await startServer(root: root) else {
        starting = false
        showReading()
        return
      }
      // 30 s however long each check takes (lsof adds to every one).
      let deadline = Date().addingTimeInterval(30)
      while Date() < deadline {
        if await serverAnswers() { break }
        try? await Task.sleep(nanoseconds: 500_000_000)
      }
      starting = false
    }
    Task { await refresh() }
    // No window (it closed meanwhile, or Start from the menu): nothing to load.
    guard webView != nil else { return }
    // The page keeps the token only in memory, so every load carries it in the link again. ?load=N makes
    // each address new: one that differs only after # would not load the page again, only move to the anchor.
    loads += 1
    let extra = intent.map { "&\($0.query)" } ?? ""
    guard await serverAnswers(), let token = readToken(),
      let url = URL(string: "http://127.0.0.1:\(port)/?load=\(loads)\(extra)#token=\(token)")
    else {
      if let why = portProblem {
        showMessage(
          .error, title: "The page was not opened",
          detail: "Could not check who listens on port \(port) (\(why)), so the page was not opened: its link holds the token.")
      } else {
        showMessage(
          .error, title: "Bulbboard did not start",
          detail: "Run npm start in \(projectRoot() ?? "the project folder") to see why; its log is in ~/.config/bulbboard.")
      }
      return
    }
    pageToken = token
    _ = webView?.load(URLRequest(url: url))
  }

  /// The LaunchAgent when it is installed, so the server runs as the login item (Restart to update works,
  /// and it outlives this app); otherwise node in a login shell, so node and claude are found the way they
  /// are in a terminal. The node is the one setup recorded (runtime.json); without a record, whichever the
  /// login shell finds. False when nothing was started and the window already says why.
  func startServer(root: String) async -> Bool {
    if usesLaunchAgent() {
      let domain = "gui/\(getuid())"
      let label = launchAgentLabel
      if let loaded = await runTool("/bin/launchctl", ["bootstrap", domain, launchAgentFile(label).path]), loaded.status == 0 {
        return true
      }
      // Loaded already (stopped, or starting at login): start it unless it runs.
      _ = await runTool("/bin/launchctl", ["kickstart", "\(domain)/\(label)"])
      return true
    }
    // The script is checked as the login item checks it: gone (uninstalled or moved) is said, not run.
    let script = (root as NSString).appendingPathComponent("bin/bulbboard.mjs")
    guard isProject(root) else {
      showMessage(
        .error, title: "Bulbboard cannot start",
        detail: "\(script) was not found (uninstalled or moved). "
          + "Run setup again to fix it: bulbboard setup (in a clone: npm run setup)")
      return false
    }
    var node = "node"
    if let recorded = recordedNode() {
      guard FileManager.default.isExecutableFile(atPath: recorded) else {
        showMessage(
          .error, title: "Bulbboard cannot start",
          detail: "node was not found at \(recorded). It moved, for example after an nvm or fnm upgrade. "
            + "Run setup again to fix it: bulbboard setup (in a clone: npm run setup)")
        return false
      }
      node = shellQuoted(recorded)
    }
    let process = Process()
    process.executableURL = URL(fileURLWithPath: "/bin/zsh")
    // The recorded PATH is set after the login shell's own files, as the LaunchAgent's command sets it (src/platform/loginCommand.ts).
    let pathExport = recordedPath().map { "PATH=\(shellQuoted($0)); export PATH; " } ?? ""
    process.arguments = ["-lc", "\(pathExport)exec \(node) \(shellQuoted(script)) serve"]
    // Private, like the token beside it: 700 for a folder made here, 600 for the log, also an older one.
    let log = appDirectory().appendingPathComponent("app-server.log")
    try? FileManager.default.createDirectory(
      at: appDirectory(), withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    FileManager.default.createFile(atPath: log.path, contents: nil, attributes: [.posixPermissions: 0o600])
    try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: log.path)
    if let handle = try? FileHandle(forWritingTo: log) {
      process.standardOutput = handle
      process.standardError = handle
    }
    do {
      try process.run()
      server = process
    } catch {
      showMessage(.error, title: "Bulbboard did not start", detail: error.localizedDescription)
      return false
    }
    return true
  }

  /// The pid launchd runs the LaunchAgent as; nil when it is not loaded or not running.
  /// Asked of launchd, not read from the plist (src/platform/darwin.ts does the same): Start at login in the
  /// settings removes the plist and leaves the server it started running.
  func loginItemPid() async -> (service: String, pid: Int32)? {
    let service = "gui/\(getuid())/\(launchAgentLabel)"
    guard let printed = await runTool("/bin/launchctl", ["print", service]), printed.status == 0 else { return nil }
    for line in printed.output.split(separator: "\n") {
      let text = line.trimmingCharacters(in: .whitespaces)
      if text.hasPrefix("pid = "), let pid = Int32(text.dropFirst(6)) { return (service, pid) }
    }
    return nil
  }

  /// Stop everything: the server on the port stops; background sessions keep running in Claude Code.
  /// The login item goes through launchctl bootout, so launchd does not start it again before the next
  /// login; one this app started, or one started with npm start, gets SIGTERM, which ends it the way
  /// Ctrl+C does. Only a server that proves it holds the token is signalled. Nil when it worked.
  func stopServer() async -> String? {
    guard case .you(let pid) = await portOwner(port: port) else {
      server?.terminate()
      return nil
    }
    if let login = await loginItemPid(), login.pid == pid {
      let service = login.service
      let result = await runTool("/bin/launchctl", ["bootout", service], timeout: 15)
      return result?.status == 0 ? nil : "launchctl bootout \(service) did not finish."
    }
    guard let token = readToken(), await serverProves(port: port, token: token) else {
      return "What listens on port \(port) did not prove it is Bulbboard, so it was left alone."
    }
    if let child = server, child.isRunning, child.processIdentifier == pid {
      child.terminate()
      return nil
    }
    return kill(pid, SIGTERM) == 0 ? nil : "Could not stop the server (pid \(pid)): \(String(cString: strerror(errno)))."
  }

  /// Says `detail` in the window: on the loading screen (the page's status screen with the map, public/loading.html,
  /// from the package's own files), else, when those files are not there, as plain words. A loading screen that is
  /// up already changes its words and is not loaded again, so the map does not start over.
  func showMessage(_ screen: Screen, title: String? = nil, detail: String) {
    DispatchQueue.main.async {
      guard let webView = self.webView else { return }
      guard loadingScreenFolder() != nil, let url = loadingScreenURL(screen, title: title, detail: detail) else {
        let escaped = detail.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;")
        let html = """
          <body style="margin:0;display:grid;place-items:center;height:100vh;background:#1d0f23;color:#dcc6d4;\
          font:15px -apple-system,sans-serif"><p style="max-width:48ch;text-align:center">\(escaped)</p></body>
          """
        webView.loadHTMLString(html, baseURL: nil)
        return
      }
      let words: [String: String] = ["kind": screen.rawValue, "title": title ?? "", "detail": detail]
      if webView.url?.scheme == packageScheme, !webView.isLoading,
        let json = try? JSONSerialization.data(withJSONObject: words), let text = String(data: json, encoding: .utf8)
      {
        webView.evaluateJavaScript("window.bulbboardLoading?.say(\(text))", completionHandler: nil)
      } else {
        _ = webView.load(URLRequest(url: url))
      }
    }
  }

  // MARK: menu bar

  func refresh() async {
    if readingNow { return }
    readingNow = true
    reading = await readServer(port: port)
    readingNow = false
    reads += 1
    showReading()
    // `bulbboard token rotate` made a new token: the server holds it already (readServer proved it with
    // the token from the file), but the page in the window holds the old one in memory and would only say
    // its link is out of date. Load it again with the new link, once per rotation.
    if case .up = reading, !starting, webView != nil, let loaded = pageToken, let now = readToken(), now != loaded {
      pageToken = now
      await connect()
    }
  }

  func showReading() {
    guard let button = statusItem?.button else { return }
    let lamp: Lamp
    let badge: String
    let summary: String
    switch reading {
    case .down:
      // No server answering is Quiet, like the page's board; the words say why.
      lamp = .quiet
      badge = ""
      summary = starting ? "Bulbboard: starting the server" : reads == 0 ? "Bulbboard" : "Bulbboard: the server is not running"
    case .up(let state):
      lamp = state.flatMap { Lamp(rawValue: $0.lamp) } ?? .quiet
      badge = state?.badge ?? ""
      summary = state?.summary ?? "Bulbboard is running"
    }
    button.image = lamp.image
    button.title = badge
    button.toolTip = summary
    button.setAccessibilityLabel(summary)
  }

  /// The menu is built when it opens, from the last reading; opening it also asks for a fresh one.
  func menuNeedsUpdate(_ menu: NSMenu) {
    menu.removeAllItems()
    func item(_ title: String, _ action: Selector?, _ represented: Any? = nil) -> NSMenuItem {
      let item = NSMenuItem(title: title, action: action, keyEquivalent: "")
      item.target = self
      item.representedObject = represented
      return item
    }
    switch reading {
    case .down:
      let title = starting ? "Starting Bulbboard’s server…" : "Bulbboard’s server is not running"
      menu.addItem(item(title, nil))
      if !starting { menu.addItem(item("Start the Server", #selector(startFromMenu))) }
    case .up(let state):
      let summary = (state?.summary ?? "Bulbboard is running").replacingOccurrences(of: "Bulbboard: ", with: "")
      menu.addItem(item(summary.prefix(1).uppercased() + summary.dropFirst(), nil))
      if let state, !state.waiting.isEmpty {
        menu.addItem(.separator())
        menu.addItem(item("Waiting for You", nil))
        for session in state.waiting {
          let target = session.orchestrator ? "orchestrator" : (session.id ?? "")
          let entry = item("\(session.name) · \(session.where)", #selector(openWaiting(_:)), target)
          entry.indentationLevel = 1
          if session.id == nil && !session.orchestrator { entry.toolTip = "Started in another terminal: answer it there." }
          menu.addItem(entry)
        }
        if state.waitingCount > state.waiting.count {
          let more = item("\(state.waitingCount - state.waiting.count) more…", #selector(openFromMenu))
          more.indentationLevel = 1
          menu.addItem(more)
        }
      }
      if let update = state?.update {
        menu.addItem(.separator())
        let entry = item(update.canRestart ? update.label : "\(update.label): restart by hand", update.canRestart ? #selector(restartFromMenu) : nil)
        entry.toolTip = update.detail
        menu.addItem(entry)
      }
    }
    if buildNow == .newer {
      menu.addItem(.separator())
      let entry = item("Relaunch to use the new build", #selector(relaunchFromMenu))
      entry.toolTip = "A newer Bulbboard.app is on disk. The server keeps running."
      menu.addItem(entry)
    }
    menu.addItem(.separator())
    menu.addItem(item("Open Bulbboard", #selector(openFromMenu)))
    menu.addItem(.separator())
    let quit = NSMenuItem(title: "Quit Bulbboard", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    menu.addItem(quit)
  }

  func menuWillOpen(_ menu: NSMenu) {
    checkBuild()
    Task { await refresh() }
  }

  @objc func openFromMenu() {
    showWindow()
  }

  @objc func openWaiting(_ sender: NSMenuItem) {
    let target = sender.representedObject as? String ?? ""
    showWindow(target == "orchestrator" ? .orchestrator : Intent.session(id: target))
  }

  /// Starts the new bundle once this process is gone, then quits this one without asking and without
  /// stopping the server (it keeps running, as with Quit and Keep running). Checked again first: a build
  /// that began since the menu opened is not launched.
  @objc func relaunchFromMenu() {
    checkBuild()
    guard buildNow == .newer else { return }
    let waiter = Process()
    waiter.executableURL = URL(fileURLWithPath: "/bin/sh")
    waiter.arguments = [
      "-c", "i=0; while kill -0 \"$1\" 2>/dev/null && [ $i -lt 100 ]; do sleep 0.2; i=$((i+1)); done; exec /usr/bin/open \"$2\"",
      "sh", String(getpid()), Bundle.main.bundlePath,
    ]
    waiter.standardOutput = FileHandle.nullDevice
    waiter.standardError = FileHandle.nullDevice
    do { try waiter.run() } catch {
      showMessage(.error, title: "Could not relaunch", detail: error.localizedDescription)
      return
    }
    quitDecided = true
    NSApp.terminate(nil)
  }

  @objc func restartFromMenu() {
    showWindow(.restart)
  }

  @objc func startFromMenu() {
    if window == nil {
      showWindow()
    } else {
      Task { await connect() }
    }
  }

  // MARK: quit

  /// Quit (⌘Q, the menu bar's Quit): asks whether the server stops too, unless Don't ask again kept an
  /// answer. A logout, restart or shutdown quits without asking: macOS ends everything anyway.
  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    if quitDecided || systemIsEnding() { return .terminateNow }
    Task { @MainActor in
      let answer = await self.askBeforeQuit()
      if answer == .cancel {
        NSApp.reply(toApplicationShouldTerminate: false)
        return
      }
      if answer == .stop, let problem = await self.stopServer() {
        let alert = NSAlert()
        alert.messageText = "The server is still running"
        alert.informativeText = problem
        alert.runModal()
      }
      self.quitDecided = true
      NSApp.reply(toApplicationShouldTerminate: true)
    }
    return .terminateLater
  }

  func systemIsEnding() -> Bool {
    guard let event = NSAppleEventManager.shared().currentAppleEvent,
      let reason = event.attributeDescriptor(forKeyword: AEKeyword(kAEQuitReason))?.enumCodeValue
    else { return false }
    let ending = [kAELogOut, kAEReallyLogOut, kAEShowRestartDialog, kAEShowShutdownDialog, kAERestart, kAEShutDown]
    return ending.map { OSType($0) }.contains(reason)
  }

  func askBeforeQuit() async -> QuitAnswer {
    let saved = savedQuitAnswer
    if saved == .keep || saved == .stop { return saved }
    reading = await readServer(port: port)
    guard case .up(let state) = reading else {
      // Nothing answers: no server to keep or stop, except one this app is still starting.
      return server?.isRunning == true ? .stop : .keep
    }
    let alert = NSAlert()
    alert.messageText = state?.quit.title ?? "Quit Bulbboard?"
    alert.informativeText = state?.quit.detail ?? "Stop the Bulbboard server too?"
    alert.addButton(withTitle: state?.quit.stop ?? "Stop everything")
    alert.addButton(withTitle: state?.quit.keep ?? "Keep running in background")
    alert.addButton(withTitle: "Cancel")
    alert.showsSuppressionButton = true
    alert.suppressionButton?.title = "Don’t ask again"
    NSApp.activate(ignoringOtherApps: true)
    let response = alert.runModal()
    let answer: QuitAnswer =
      response == .alertFirstButtonReturn ? .stop : response == .alertSecondButtonReturn ? .keep : .cancel
    if answer != .cancel, alert.suppressionButton?.state == .on { savedQuitAnswer = answer }
    return answer
  }

  // MARK: links

  /// Only the local page loads in the window; links elsewhere (GitHub) open in the default browser.
  func webView(
    _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void
  ) {
    // A reload the page asks for (after an update) loads whatever answers on the port, and the page
    // holds its token only in memory: it goes through connect, which checks the port's owner and loads
    // a fresh link with the token from the token file.
    if action.navigationType == .reload, action.targetFrame?.isMainFrame ?? true {
      decisionHandler(.cancel)
      Task { await connect() }
      return
    }
    if let url = action.request.url, url.host != "127.0.0.1", url.scheme == "http" || url.scheme == "https" {
      NSWorkspace.shared.open(url)
      decisionHandler(.cancel)
      return
    }
    decisionHandler(.allow)
  }

  /// The page's process ended (it crashed, or macOS reclaimed it): load it again the same way, at most
  /// three times a minute. A page that keeps crashing would otherwise load, and run lsof, without end.
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    guard webView === self.webView else { return }
    let now = Date()
    crashReloads = crashReloads.filter { now.timeIntervalSince($0) < 60 } + [now]
    guard crashReloads.count <= 3 else {
      showMessage(
        .error, title: "The page stopped",
        detail: "It stopped \(crashReloads.count) times within a minute, so it was not loaded again. Use View, Reload when you want to try again.")
      return
    }
    Task { await connect() }
  }

  /// target="_blank" links.
  func webView(
    _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
    for action: WKNavigationAction, windowFeatures: WKWindowFeatures
  ) -> WKWebView? {
    if let url = action.request.url { NSWorkspace.shared.open(url) }
    return nil
  }

  // MARK: main menu

  func buildMenu() {
    let main = NSMenu()
    let appItem = NSMenuItem()
    let appMenu = NSMenu()
    appMenu.addItem(withTitle: "About Bulbboard", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
    appMenu.addItem(.separator())
    appMenu.addItem(withTitle: "Hide Bulbboard", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
    appMenu.addItem(withTitle: "Quit Bulbboard", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    appItem.submenu = appMenu
    main.addItem(appItem)

    // Copy and paste in text fields and terminals need an Edit menu.
    let editItem = NSMenuItem()
    let edit = NSMenu(title: "Edit")
    edit.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
    edit.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "Z")
    edit.addItem(.separator())
    edit.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
    edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
    edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
    edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
    editItem.submenu = edit
    main.addItem(editItem)

    let viewItem = NSMenuItem()
    let view = NSMenu(title: "View")
    view.addItem(withTitle: "Reload", action: #selector(reload), keyEquivalent: "r")
    viewItem.submenu = view
    main.addItem(viewItem)

    let windowItem = NSMenuItem()
    let windowMenu = NSMenu(title: "Window")
    windowMenu.addItem(withTitle: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
    windowMenu.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
    windowItem.submenu = windowMenu
    main.addItem(windowItem)
    NSApp.mainMenu = main
    NSApp.windowsMenu = windowMenu
  }

  @objc func reload() {
    Task { await connect() }
  }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
