// Tells what the person does on the screen of a Mac, one line of JSON for each event (see ../events.ts).
//
// It is started by ../mac-recorder.ts, and only after the owner has turned the recording on. It shows a sign for as long as it
// runs. The Escape key ends it, and so does the end of its input, so it never outlives the harness.
//
// It asks the accessibility interface of macOS for names and roles. It takes no picture, reads no clipboard, and never looks at
// which key was pressed, but for Escape and undo. The text of a field is read only when the person has marked this field. A
// field for a password is never read, and neither is a text or a picture that somebody clicks: only what a program offers to
// click has a name here. What may be kept is decided once more by ../protect.ts, before anything is written.

import AppKit
import ApplicationServices
import Carbon.HIToolbox

struct Order: Decodable {
  let language: String
  /// The names of the fields whose text may be read.
  let inputs: [String]
}

struct Field {
  let element: AXUIElement
  let name: String
  let kind: String
  let mayBeRead: Bool
  var wasTyped = false
  var value: String?
}

/// What was under the pointer.
struct Target {
  let role: String
  let name: String
  let process: pid_t
  /// Nil for a menu, which belongs to no window.
  let window: AXUIElement?
}

let longest: TimeInterval = 30 * 60
let clock: ISO8601DateFormatter = {
  let made = ISO8601DateFormatter()
  made.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
  return made
}()

func say(_ members: [String: Any]) {
  guard let line = try? JSONSerialization.data(withJSONObject: members) else { return }
  FileHandle.standardOutput.write(line + Data([10]))
}

func event(_ type: String, _ members: [String: Any] = [:]) {
  say(members.merging(["type": type, "at": clock.string(from: Date())]) { _, own in own })
}

/// The same field with other capitals, accents or a colon behind it.
func folded(_ name: String) -> String {
  name.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: Locale(identifier: "en_US"))
    .replacingOccurrences(of: "ς", with: "σ")
    .trimmingCharacters(in: CharacterSet(charactersIn: " :*\n\t"))
}

// What the accessibility interface knows. Nil means that nobody can tell.

func value(_ of: AXUIElement, _ name: String) -> CFTypeRef? {
  var found: CFTypeRef?
  return AXUIElementCopyAttributeValue(of, name as CFString, &found) == .success ? found : nil
}

func text(_ of: AXUIElement, _ name: String) -> String? {
  value(of, name) as? String
}

func element(_ of: AXUIElement, _ name: String) -> AXUIElement? {
  guard let found = value(of, name), CFGetTypeID(found) == AXUIElementGetTypeID() else { return nil }
  return (found as! AXUIElement)
}

func process(_ of: AXUIElement) -> pid_t {
  var found: pid_t = 0
  return AXUIElementGetPid(of, &found) == .success ? found : 0
}

let fieldRoles = [
  kAXTextFieldRole: "text_field", kAXTextAreaRole: "text_area", kAXComboBoxRole: "combo_box",
]
let roles = fieldRoles.merging([
  kAXButtonRole: "button", kAXMenuItemRole: "menu_item", kAXMenuBarItemRole: "menu",
  kAXMenuButtonRole: "menu", kAXPopUpButtonRole: "menu", "AXLink": "link", kAXCheckBoxRole: "check_box",
  kAXRadioButtonRole: "radio_button", kAXRowRole: "row", kAXCellRole: "cell", kAXImageRole: "image",
]) { first, _ in first }
/// The name of these is given by the program. A row, a picture or a text has what somebody has written.
let named: Set<String> = [
  "button", "menu", "menu_item", "link", "check_box", "radio_button", "text_field", "text_area", "combo_box",
]

/// The name that a person reads there. The text inside of a field is no name.
func name(_ of: AXUIElement, role: String) -> String {
  let own = [text(of, kAXTitleAttribute), text(of, kAXDescriptionAttribute)]
  let label = element(of, kAXTitleUIElementAttribute).flatMap {
    text($0, kAXValueAttribute) ?? text($0, kAXTitleAttribute)
  }
  let more = fieldRoles[role] != nil
    ? text(of, kAXPlaceholderValueAttribute)
    : role == kAXStaticTextRole ? text(of, kAXValueAttribute) : nil
  return (own + [label, more]).compactMap { $0 }.first { !$0.isEmpty } ?? ""
}

/// The thing under the pointer that can be clicked. A text on a button belongs to the button, and every other text is not read.
func target(at point: CGPoint) -> Target? {
  var found: AXUIElement?
  let everything = AXUIElementCreateSystemWide()
  guard AXUIElementCopyElementAtPosition(everything, Float(point.x), Float(point.y), &found) == .success,
    let first = found
  else { return nil }
  let firstRole = text(first, kAXRoleAttribute) ?? ""
  var here: AXUIElement? = first
  for _ in 0..<4 {
    guard let one = here, let role = text(one, kAXRoleAttribute) else { break }
    if let known = roles[role] {
      let isTab = text(one, kAXSubroleAttribute) == "AXTabButton"
      var words = ""
      if named.contains(known) {
        let own = name(one, role: role)
        words = own.isEmpty ? name(first, role: firstRole) : own
      }
      return Target(
        role: isTab ? "tab" : known, name: words, process: process(one),
        window: element(one, kAXWindowAttribute))
    }
    here = element(one, kAXParentAttribute)
  }
  return Target(
    role: firstRole, name: "", process: process(first), window: element(first, kAXWindowAttribute))
}

/// Whether a window of a browser is private, by the end of its title. Nil when the title does not tell, and then nothing of the
/// window is kept.
func isPrivate(_ title: String) -> Bool? {
  let marks = ["incognito", "inprivate", "private browsing", "ιδιωτικη περιηγηση", "ανωνυμη περιηγηση"]
  let plain = folded(title)
  if marks.contains(where: { plain.contains(folded($0)) }) { return true }
  let ends = [" - Google Chrome", " - Chromium", " - Brave", " — Mozilla Firefox"]
  return ends.contains(where: title.hasSuffix) ? false : nil
}

@MainActor
final class Watcher {
  private let inputs: Set<String>
  private let sign: NSPanel
  private let begin = Date()
  private var isReady = false
  private var app: NSRunningApplication?
  private var window: AXUIElement?
  private var title: String?
  private var hasTitle = false
  private var document: String?
  private var field: Field?
  private var isSecure = false

  init(_ order: Order) {
    inputs = Set(order.inputs.map(folded))
    sign = Watcher.sign(order.language)
  }

  /// A red line of text above all windows, on every desktop. The pointer goes through it.
  private static func sign(_ language: String) -> NSPanel {
    let words = language == "el"
      ? "● Γίνεται καταγραφή. Το Esc τη σταματά." : "● Recording. Esc stops it."
    let label = NSTextField(labelWithString: words)
    label.font = .boldSystemFont(ofSize: 14)
    label.textColor = .white
    label.sizeToFit()
    let size = NSSize(width: label.frame.width + 24, height: label.frame.height + 12)
    let screen = NSScreen.main?.visibleFrame ?? .zero
    let place = NSPoint(x: screen.midX - size.width / 2, y: screen.maxY - size.height - 4)
    let panel = NSPanel(
      contentRect: NSRect(origin: place, size: size), styleMask: [.borderless, .nonactivatingPanel],
      backing: .buffered, defer: false)
    label.setFrameOrigin(NSPoint(x: 12, y: 6))
    panel.contentView?.addSubview(label)
    panel.backgroundColor = .systemRed
    panel.level = .screenSaver
    panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
    panel.ignoresMouseEvents = true
    panel.hidesOnDeactivate = false
    return panel
  }

  func run() {
    sign.orderFrontRegardless()
    NSEvent.addGlobalMonitorForEvents(matching: .keyDown) { [weak self] key in
      MainActor.assumeIsolated { self?.pressed(key) }
    }
    NSEvent.addGlobalMonitorForEvents(matching: .leftMouseDown) { [weak self] _ in
      MainActor.assumeIsolated { self?.clicked() }
    }
    Timer.scheduledTimer(withTimeInterval: 0.2, repeats: true) { [weak self] _ in
      MainActor.assumeIsolated { self?.look() }
    }
  }

  /// Looks at what has changed since the last time.
  private func look() {
    let isSeen = sign.isVisible && sign.occlusionState.contains(.visible)
    if !isReady {
      // Not one event before the person can see the sign.
      if isSeen {
        isReady = true
        say(["type": "ready", "stop_key": "escape"])
      }
      return
    }
    if !isSeen {
      say(["type": "hidden"])
      exit(0)
    }
    // The person has forgotten it. It ends without `end`, so the draft says that it was cut off.
    if Date().timeIntervalSince(begin) > longest { exit(0) }
    let secure = IsSecureEventInputEnabled()
    if secure != isSecure {
      // What was written before belongs before the gap.
      if secure { leaveTheField() }
      isSecure = secure
      event("secure_input", ["on": secure])
    }
    lookAtTheWindow()
    if !isSecure { lookAtTheField() }
  }

  private func lookAtTheWindow() {
    guard let front = NSWorkspace.shared.frontmostApplication else { return }
    let isOther = front.processIdentifier != app?.processIdentifier
    if isOther {
      leaveTheField()
      app = front
      event("app", ["id": front.bundleIdentifier ?? "", "name": front.localizedName ?? ""])
    }
    let program = AXUIElementCreateApplication(front.processIdentifier)
    let now = element(program, kAXFocusedWindowAttribute)
    let next = now.flatMap { text($0, kAXTitleAttribute) }
    if isOther || !hasTitle || next != title {
      // What was written in the window before is told before this one, so that it is held to the rules of its own window.
      if !isStillInTheField() { leaveTheField() }
      title = next
      hasTitle = true
      let known = next.flatMap(isPrivate)
      event("window", ["title": next ?? NSNull(), "private": known ?? NSNull()])
    }
    lookAtTheDocument(of: now)
  }

  /// A window that shows another file than before has saved it under this name. A new window has opened it.
  private func lookAtTheDocument(of now: AXUIElement?) {
    let isSame = now != nil && window != nil && CFEqual(now, window)
    let path = now.flatMap { text($0, kAXDocumentAttribute) }
      .flatMap(URL.init(string:)).flatMap { $0.isFileURL ? $0.path : nil }
    if let path, path != document { event("file", ["action": isSame ? "save" : "open", "path": path]) }
    window = now
    document = path
  }

  private func lookAtTheField() {
    let everything = AXUIElementCreateSystemWide()
    let now = element(everything, kAXFocusedUIElementAttribute)
    if let now, let known = field, CFEqual(now, known.element) {
      if known.wasTyped && known.mayBeRead { field?.value = text(now, kAXValueAttribute) }
      return
    }
    leaveTheField()
    guard let now, let role = text(now, kAXRoleAttribute), fieldRoles[role] != nil else { return }
    let isPassword = text(now, kAXSubroleAttribute) == kAXSecureTextFieldSubrole
    let words = name(now, role: role)
    field = Field(
      element: now, name: words, kind: isPassword ? "password" : "text",
      mayBeRead: !isPassword && inputs.contains(folded(words)))
  }

  private func isStillInTheField() -> Bool {
    guard let field, let now = element(AXUIElementCreateSystemWide(), kAXFocusedUIElementAttribute) else {
      return false
    }
    return CFEqual(now, field.element)
  }

  /// A field is told when it is left, so its text is the one that stayed. The last letters may be newer than the last look. A
  /// form that was sent may be empty by now, and then the text from before counts.
  private func leaveTheField() {
    guard let left = field else { return }
    field = nil
    guard left.wasTyped else { return }
    let isPassword = text(left.element, kAXSubroleAttribute) == kAXSecureTextFieldSubrole
    let last = left.mayBeRead && !isPassword ? text(left.element, kAXValueAttribute) ?? "" : ""
    let stayed = isPassword ? nil : last.isEmpty ? left.value : last
    let kind = isPassword ? "password" : left.kind
    event("text", ["field": left.name, "kind": kind, "value": stayed ?? NSNull()])
  }

  private func pressed(_ key: NSEvent) {
    if key.keyCode == UInt16(kVK_Escape) {
      if isReady {
        leaveTheField()
        event("end")
      }
      exit(0)
    }
    guard isReady else { return }
    if key.modifierFlags.contains(.command) {
      if key.keyCode == UInt16(kVK_ANSI_Z) {
        // Inside of a field that is still being written, the text that stays says it all.
        if field?.wasTyped != true { event(key.modifierFlags.contains(.shift) ? "redo" : "undo") }
      } else if [kVK_ANSI_V, kVK_ANSI_X].contains(Int(key.keyCode)) {
        field?.wasTyped = true
      }
      return
    }
    field?.wasTyped = true
  }

  private func clicked() {
    guard isReady, !IsSecureEventInputEnabled() else { return }
    let height = NSScreen.screens.first?.frame.maxY ?? 0
    let place = NSEvent.mouseLocation
    guard let hit = target(at: CGPoint(x: place.x, y: height - place.y)) else { return }
    // The window may have another title since the last look, for example the one of a bank.
    look()
    if isHere(hit) {
      tell(hit)
      return
    }
    // The click brings another window to the front, and that one may be private. It is told after its window, or not at all.
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in
      MainActor.assumeIsolated {
        guard let self else { return }
        self.look()
        // The Dock and the like never come to the front, and a click there is no step.
        guard hit.process == self.app?.processIdentifier else { return }
        if self.isHere(hit) { self.tell(hit) } else { event("withheld") }
      }
    }
  }

  /// Whether it was in the window that was told last.
  private func isHere(_ hit: Target) -> Bool {
    guard hit.process == app?.processIdentifier else { return false }
    guard let its = hit.window else { return hit.role == "menu" || hit.role == "menu_item" }
    return window != nil && CFEqual(its, window)
  }

  private func tell(_ hit: Target) {
    leaveTheField()
    event("click", ["role": hit.role, "name": hit.name])
  }
}

guard let line = readLine(), let order = try? JSONDecoder().decode(Order.self, from: Data(line.utf8)) else {
  exit(2)
}
// It does not ask the system for the permission. Only the owner gives it, in the settings of the system.
guard AXIsProcessTrusted() else {
  say(["type": "refused", "code": "ERR_RECORD_PERMISSION"])
  exit(3)
}
AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), 0.5)
Thread.detachNewThread {
  while readLine() != nil {}
  exit(0)
}
let program = NSApplication.shared
program.setActivationPolicy(.accessory)
// This is the first thread, and the watcher lives on it for as long as the program does.
let watcher = MainActor.assumeIsolated {
  let made = Watcher(order)
  made.run()
  return made
}
program.run()
