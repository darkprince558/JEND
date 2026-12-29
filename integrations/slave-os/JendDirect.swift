import Foundation
import CryptoKit
import Darwin

/// Native-only companion for a separate, explicit direct-send action.
/// AgentConsoleJend's existing instruction sheet must remain manual-only.
/// The host owns the authenticated device book and the reviewed binary pin.
@MainActor final class JendDirect {
    struct Pair: Equatable {
        let deviceID: UUID
        let session: UUID
        let localIP: String
        let remoteIP: String
    }
    enum Result: Equatable { case unavailable, cancelled, delivered }
    private var busy = false
    private var running: Process?
    private var ticket: UUID?
    private var temporary: URL?
    private let tool: URL
    private let approvedDigest: Data
    init(tool: URL, approvedDigest: Data) {
        self.tool = tool
        self.approvedDigest = approvedDigest
    }
    func cancel() {
        ticket = nil
        if let running, running.isRunning { running.terminate() }
    }

    /// Call only from native UI. currentPair must return nil on privacy lock,
    /// expiry, revocation or disconnect. Route lifecycle changes to cancel().
    /// showCode is for the trusted sheet only. Never forward it to a renderer.
    func send(file: URL, vault: URL, home: URL, pair: Pair, port: UInt16,
              currentPair: @escaping @MainActor () -> Pair?,
              confirm: @MainActor (String, Pair) -> Bool,
              showCode: @MainActor (String) -> Void) async -> Result {
        guard !busy, running == nil, ticket == nil, port != 0, currentPair() == pair else {return .unavailable}
        let id = UUID()
        ticket = id
        busy = true
        defer {
            busy = false
            if let temporary { try? FileManager.default.removeItem(at: temporary) }
            temporary = nil
            running = nil
            ticket = nil
        }
        func inspect() -> AgentJendReview? {
            AgentJendReview.inspect(file, vault: vault, home: home, metadata: AgentJendReview.Entry.read)
        }
        guard let first = inspect() else {return .unavailable}
        guard confirm(first.preview, pair) else {return .cancelled}
        guard currentPair() == pair, ticket == id, inspect() == first else {return .unavailable}
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory:true)
        let snapshot = folder.appendingPathComponent(file.lastPathComponent)
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories:false, attributes:[.posixPermissions:0o700])
            temporary = folder
            let executable = tool
            let pin = approvedDigest
            try await Task.detached(priority:.userInitiated) {
                let fd = Darwin.open(file.path, O_RDONLY | O_NOFOLLOW_ANY | O_NONBLOCK | O_CLOEXEC)
                guard fd >= 0 else {throw CocoaError(.fileReadUnknown)}
                let input = FileHandle(fileDescriptor:fd,closeOnDealloc:true)
                defer {try? input.close()}
                var st = stat()
                guard fstat(fd,&st) == 0, st.st_mode & S_IFMT == S_IFREG, st.st_nlink == 1,
                      FileManager.default.createFile(atPath:snapshot.path,contents:nil,attributes:[.posixPermissions:0o600])
                else {throw CocoaError(.fileReadUnknown)}
                let output = try FileHandle(forWritingTo:snapshot)
                defer {try? output.close()}
                var total: Int64 = 0
                while let part = try input.read(upToCount:1<<20), !part.isEmpty {
                    total += Int64(part.count)
                    guard total <= st.st_size else {throw CocoaError(.fileReadCorruptFile)}
                    try output.write(contentsOf:part)
                }
                try output.synchronize()
                guard total == st.st_size, pin.count == 32,
                      Data(SHA256.hash(data:try Data(contentsOf:executable))) == pin
                else {throw CocoaError(.fileReadCorruptFile)}
            }.value
            guard ticket == id, !Task.isCancelled, currentPair() == pair, inspect() == first else {return .cancelled}
            let proc = Process(), pipe = Pipe()
            proc.executableURL = tool
            proc.arguments = ["send","--headless","--direct-bind",pair.localIP,"--peer",pair.remoteIP,
                              "--port",String(port),"--timeout","90s","--",snapshot.path]
            proc.environment = ["HOME":folder.path,"PATH":"/usr/bin:/bin"]
            proc.standardInput = FileHandle.nullDevice
            proc.standardOutput = pipe
            proc.standardError = FileHandle.nullDevice
            running = proc
            try proc.run()
            let monitor = Task { @MainActor in
                while self.ticket == id && proc.isRunning && !Task.isCancelled {
                    if currentPair() != pair {self.cancel();break}
                    try? await Task.sleep(for:.milliseconds(100))
                }
            }
            defer { monitor.cancel() }
            var code: String?
            for try await line in pipe.fileHandleForReading.bytes.lines {
                guard ticket == id, !Task.isCancelled, currentPair() == pair else {cancel();break}
                if line.hasPrefix("Code: ") {code = String(line.dropFirst(6))}
                if line.contains("Direct-only listener ready"), let value = code {
                    showCode(value)
                    code = nil
                }
            }
            await Task.detached {proc.waitUntilExit()}.value
            guard ticket == id, !Task.isCancelled, currentPair() == pair else { return .cancelled }
            return proc.terminationReason == .exit && proc.terminationStatus == 0 ? .delivered : .unavailable
        } catch {
            cancel()
            return .unavailable
        }
    }
}
