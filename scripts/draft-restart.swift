// Run --native only inside a dedicated, already approved offline macOS test guest.
// Requires an empty mdmaster-test account, existing AX trust and a locally built
// target/release/bundle/macos/MDMaster.app. Never opens an installed application.
// --self-test checks the evidence predicates only, without launching or driving UI.
import AppKit
import ApplicationServices
import CryptoKit

struct Failure: Error, CustomStringConvertible {
    let description: String
    init(_ message: String) { description = message }
}
func require(_ ok: Bool, _ why: String) throws { if !ok { throw Failure(why) } }
func hash(_ data: Data) -> String { SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() }
let seed = "Nachtprobe 🐚 – Grüße\n\nAbsatz 2\n\n"
let edit = "Neu"
let expected = edit + seed
let external = Data("Extern geändert\r\n".utf8)
let phrase = "isolated-test-only-" + UUID().uuidString
let fm = FileManager.default
let identifier = "com.supersynergy.mdviewy"

func checkRecovery(_ text: String, _ tabs: Int, _ dirty: Bool, _ original: Data) throws {
    try require(Data(text.utf8) == Data(expected.utf8), "Text/line breaks changed")
    try require(tabs == 1 && dirty, "Expected one unsaved recovered tab")
    try require(original == external, "External bytes changed")
}
func selfTest() throws {
    try checkRecovery(expected, 1, true, external)
    for (text, count, dirty, disk) in [(expected + "\n", 1, true, external),
        (expected, 2, true, external), (expected, 1, false, external), (expected, 1, true, Data(seed.utf8))] {
        do { try checkRecovery(text, count, dirty, disk) } catch is Failure { continue }
        throw Failure("Negative control was accepted")
    }
    print("Evidence predicates: 1 positive, 4 negative controls. No native run.")
}
func attribute(_ element: AXUIElement, _ key: String) -> CFTypeRef? {
    var result: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, key as CFString, &result) == .success else { return nil }
    return result
}
func string(_ element: AXUIElement, _ key: String) -> String { attribute(element, key) as? String ?? "" }
func label(_ element: AXUIElement) -> String {
    let title = string(element, kAXTitleAttribute)
    return title.isEmpty ? string(element, kAXDescriptionAttribute) : title
}
func wait<T>(_ reason: String, _ read: () throws -> T?) throws -> T {
    let until = ProcessInfo.processInfo.systemUptime + 12
    repeat {
        if let result = try read() { return result }
        Thread.sleep(forTimeInterval: 0.1)
    } while ProcessInfo.processInfo.systemUptime < until
    throw Failure("Timeout: " + reason)
}

final class Session {
    let child = Process()
    let root: AXUIElement
    init(binary: URL, file: URL) throws {
        try require(NSRunningApplication.runningApplications(withBundleIdentifier: identifier).isEmpty,
                    "Another instance exists")
        child.executableURL = binary
        child.arguments = [file.path]
        child.standardOutput = FileHandle.nullDevice
        child.standardError = FileHandle.nullDevice
        try child.run()
        root = AXUIElementCreateApplication(child.processIdentifier)
    }
    func nodes() throws -> [AXUIElement] {
        try require(child.isRunning, "Test process exited")
        var all = [root], index = 0
        while index < all.count {
            try require(all.count < 4096, "Unexpected accessibility tree")
            all += attribute(all[index], kAXChildrenAttribute) as? [AXUIElement] ?? []
            index += 1
        }
        return all
    }
    func find(_ name: String, _ match: (AXUIElement) -> Bool) throws -> AXUIElement {
        try wait(name) { try nodes().first(where: match) }
    }
    func focus(_ element: AXUIElement) throws {
        try require(AXUIElementSetAttributeValue(element, kAXFocusedAttribute as CFString, kCFBooleanTrue) == .success,
                    "Cannot set test focus")
        let _: Bool = try wait("keyboard focus") { (attribute(element, kAXFocusedAttribute) as? Bool) == true ? true : nil }
    }
    func key(_ code: CGKeyCode, text: String? = nil, flags: CGEventFlags = []) throws {
        let pid = child.processIdentifier
        try require(child.isRunning && NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
                    "Test instance does not have keyboard focus")
        for down in [true, false] {
            guard let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down) else {
                throw Failure("No keyboard event")
            }
            event.flags = flags
            if let text = text {
                let units = Array(text.utf16)
                event.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
            }
            event.postToPid(pid)
        }
    }
    func press(_ name: String) throws {
        let button = try find(name) { string($0, kAXRoleAttribute) == kAXButtonRole && label($0) == name }
        try focus(button)
        try key(36) // Return
    }
    func enterPhrase() throws {
        let input = try find("secure input") { string($0, kAXSubroleAttribute) == kAXSecureTextFieldSubrole }
        try focus(input)
        try require(AXUIElementSetAttributeValue(input, kAXValueAttribute as CFString, phrase as CFString) == .success,
                    "Cannot enter synthetic phrase")
    }
    func stop() throws {
        guard child.isRunning else { return }
        try require(kill(child.processIdentifier, SIGKILL) == 0, "Test child did not stop")
        let _: Bool = try wait("owned process exit") { child.isRunning ? nil : true }
        try require(child.terminationReason == .uncaughtSignal && child.terminationStatus == SIGKILL, "Unexpected exit")
    }
}

func native() throws {
    try require(NSUserName() == "mdmaster-test" && NSHomeDirectory() == "/Users/mdmaster-test" &&
        ProcessInfo.processInfo.environment["MDMASTER_ISOLATED_GUEST"] == "approved-offline",
        "No approved isolated test account; no app launched")
    try require(AXIsProcessTrusted(), "Existing accessibility permission required")
    let project = URL(fileURLWithPath: fm.currentDirectoryPath).resolvingSymlinksInPath()
    let app = project.appendingPathComponent("target/release/bundle/macos/MDMaster.app")
    guard let bundle = Bundle(url: app), bundle.bundleIdentifier == identifier, let binary = bundle.executableURL,
          binary.resolvingSymlinksInPath().path == app.path + "/Contents/MacOS/mdviewy" else {
        throw Failure("Missing isolated project build")
    }
    let home = URL(fileURLWithPath: NSHomeDirectory())
    let data = home.appendingPathComponent("Library/Application Support/" + identifier)
    let drafts = data.appendingPathComponent("private-drafts-v1")
    for path in [data, home.appendingPathComponent(".mdviewy"),home.appendingPathComponent("Library/WebKit/" + identifier)] {
        try require(!fm.fileExists(atPath: path.path) && path.resolvingSymlinksInPath().path == path.path,
                    "Test account must be fresh")
    }
    let dir = project.appendingPathComponent("target/native-draft-" + UUID().uuidString)
    try fm.createDirectory(at: dir, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
    let original = dir.appendingPathComponent("synthetic.txt")
    try Data(seed.utf8).write(to: original, options: .withoutOverwriting)
    let first = try Session(binary: binary, file: original)
    defer { try? first.stop() }
    let area = try first.find("initial source") { string($0, kAXValueAttribute) == seed }
    try first.focus(area)
    try first.key(126, flags: .maskCommand) // Cmd + Up
    for c in edit { try first.key(0, text: String(c)) }
    let _ = try first.find("edited source") { string($0, kAXValueAttribute) == expected }
    Thread.sleep(forTimeInterval: 2.3) // negative control exceeds the idle capture delay
    try require(!fm.fileExists(atPath: drafts.path), "Draft created before consent")
    try require(try Data(contentsOf: original) == Data(seed.utf8), "Original changed before consent")
    try first.press("Protect this draft")
    try first.enterPhrase()
    try first.press("Enable protection")
    let _ = try first.find("confirmed protection") { string($0, kAXValueAttribute).contains("Protected at ") }
    let entries = try fm.contentsOfDirectory(at: drafts, includingPropertiesForKeys: nil).filter { $0.pathExtension == "draft" }
    try require(entries.count == 1, "Expected one local draft")
    let bytes = try Data(contentsOf: entries[0])
    try require(bytes.starts(with: Data("MDD1".utf8)) && bytes.count == 65 + expected.utf8.count &&
        bytes.range(of: Data(phrase.utf8)) == nil && bytes.range(of: Data(seed.utf8)) == nil, "Invalid encrypted record")
    try require(try Data(contentsOf: original) == Data(seed.utf8), "Protection changed original")
    try external.write(to: original, options: .atomic)
    let before = try Data(contentsOf: original)
    try first.stop()
    let second = try Session(binary: binary, file: original)
    defer { try? second.stop() }
    try require(first.child.processIdentifier != second.child.processIdentifier, "No process change")
    let recovered = "Recovered.txt, unsaved"
    let _ = try second.find("restart") { label($0) == "Recover draft" }
    try require(try !second.nodes().contains { label($0) == recovered }, "Automatic restoration")
    try second.press("Recover draft")
    try second.enterPhrase()
    try second.press("Open in a new tab")
    let _ = try second.find("unsaved tab") { label($0) == recovered }
    let content = try second.find("recovered editor") { string($0, kAXValueAttribute) == expected }
    try second.focus(content)
    try second.key(126, flags: .maskCommand)
    let tabs = try second.nodes().filter { string($0, kAXRoleAttribute) == kAXButtonRole && label($0).hasPrefix("Recovered.txt") }
    let after = try Data(contentsOf: original)
    try checkRecovery(string(content, kAXValueAttribute), tabs.count, tabs.first.map(label) == recovered, after)
    try require(before == after, "External bytes changed after restart")
    print("Native restart: \(first.child.processIdentifier) -> \(second.child.processIdentifier); one unsaved tab; \(expected.utf8.count) bytes; original SHA256 \(hash(before)) == \(hash(after)); app SHA256 \(hash(try Data(contentsOf: binary)))")
}

do {
    switch Array(CommandLine.arguments.dropFirst()) {
    case ["--self-test"]: try selfTest()
    case ["--native"]: try native()
    default: throw Failure("Specify --self-test or --native")
    }
} catch { print("NOT ACCEPTED: \(error)"); exit(1) }
