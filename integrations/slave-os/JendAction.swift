import AppKit
import Foundation

/// Entry point for a dedicated host menu item. The agent renderer has no
/// dispatch API. The host supplies current authenticated state on every check.
@MainActor final class JendAction {
    typealias Pair = JendDirect.Pair
    private let sender: JendDirect
    private let current: @MainActor () -> Pair?
    private var generation = UUID()
    private var presenting = false
    private weak var panel: NSOpenPanel?
    private var progress: NSAlert?
    private var observer: NSObjectProtocol?

    init(sender: JendDirect, current: @escaping @MainActor () -> Pair?) {
        self.sender = sender
        self.current = current
    }

    /// Also wire this to host lock, privacy-mode, sign-out and unpair.
    func revoke() {
        generation = UUID()
        sender.cancel()
        panel?.cancel(nil)
        if let alert = progress { alert.window.sheetParent?.endSheet(alert.window) }
        progress = nil
    }

    func present(in window: NSWindow, vault: URL, home: URL, port: UInt16) async -> JendDirect.Result {
        guard !presenting, window.isVisible, window.attachedSheet == nil,
              let pair = current(), port != 0 else { return .unavailable }
        presenting = true
        let token = UUID()
        generation = token
        observer = NotificationCenter.default.addObserver(
            forName: NSWindow.willCloseNotification, object: window, queue: .main
        ) { [weak self] _ in Task { @MainActor in self?.revoke() } }
        defer {
            if let observer { NotificationCenter.default.removeObserver(observer) }
            observer = nil
            revoke()
            presenting = false
        }
        let picker = NSOpenPanel()
        panel = picker
        picker.canChooseDirectories = false
        picker.allowsMultipleSelection = false
        picker.resolvesAliases = false
        picker.prompt = "Review file"
        guard await picker.beginSheetModal(for: window) == .OK, let file = picker.url,
              generation == token, current() == pair else { return .cancelled }
        return await sender.send(file: file, vault: vault, home: home, pair: pair, port: port, currentPair: {
            [weak self, weak window] in
            guard let self, self.generation == token, window?.isVisible == true else { return nil }
            return self.current()
        }, confirm: { preview, target in
            let review = NSAlert()
            review.messageText = "Send a copy to this device?"
            review.informativeText = preview + "\n\nDevice " + target.deviceID.uuidString + "\n" + target.remoteIP
            review.addButton(withTitle: "Cancel")
            review.addButton(withTitle: "Send copy")
            return review.runModal() == .alertSecondButtonReturn
        }, showCode: { [weak self, weak window] code in
            guard let self, let window, self.generation == token, self.current() == pair else {
                self?.revoke()
                return
            }
            let alert = NSAlert()
            self.progress = alert
            alert.messageText = "Waiting for the other device"
            alert.informativeText = "Use this private code on the paired receiver.\n\n" + code +
                "\n\nSender " + pair.localIP + " · Port " + String(port)
            alert.addButton(withTitle: "Cancel transfer")
            alert.beginSheetModal(for: window) { [weak self] response in
                if response == .alertFirstButtonReturn, self?.generation == token { self?.revoke() }
            }
        })
    }
}
