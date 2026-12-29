import Foundation
import CryptoKit

@main struct Check {
    @MainActor static func main() async throws {
        let tool = URL(fileURLWithPath:CommandLine.arguments[1])
        let toolHash = Data(SHA256.hash(data:try Data(contentsOf:tool)))
        let root = URL(fileURLWithPath:FileManager.default.currentDirectoryPath).appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at:root,withIntermediateDirectories:false)
        defer {try? FileManager.default.removeItem(at:root)}
        let source = root.appendingPathComponent("demo 東京.txt")
        let payload = Data("JEND native test".utf8)
        try payload.write(to:source)
        let folder = root.appendingPathComponent("in")
        try FileManager.default.createDirectory(at:folder,withIntermediateDirectories:false)
        let pair = JendDirect.Pair(deviceID:UUID(),session:UUID(),localIP:"127.0.0.1",remoteIP:"127.0.0.1")
        let driver = JendDirect(tool:tool,approvedDigest:toolHash)
        let port = UInt16.random(in:40000...59000)
        let vault = root.appendingPathComponent("synthetic-notes")
        let denied = await driver.send(file:source,vault:vault,home:root,pair:pair,port:port,currentPair:{pair},confirm:{_,_ in false},showCode:{_ in fatalError()})
        precondition(denied == .cancelled)
        var active = true
        let expired = await driver.send(file:source,vault:vault,home:root,pair:pair,port:port,currentPair:{active ? pair:nil},confirm:{_,_ in active=false;return true},showCode:{_ in fatalError()})
        precondition(expired == .unavailable)
        let receiver = Process()
        let result = await driver.send(file:source,vault:vault,home:root,pair:pair,port:port,currentPair:{pair},confirm:{_,_ in true},showCode:{code in
            receiver.executableURL = tool
            receiver.arguments=["receive",code,"--headless","--direct-bind","127.0.0.1","--host","127.0.0.1","--port",String(port),"--dir",folder.path,"--timeout","10s"]
            receiver.standardOutput=FileHandle.nullDevice
            try! receiver.run()
        })
        guard result == .delivered else {print("No delivery",result);exit(1)}
        receiver.waitUntilExit()
        let bytes = try Data(contentsOf:folder.appendingPathComponent(source.lastPathComponent))
        precondition(bytes == payload && receiver.terminationStatus == 0)
        print("PASS native host metadata, denial, revocation and JEND direct loopback receipt")
    }
}
