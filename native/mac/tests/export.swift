import Foundation

@main struct TestDownload {
    static func main() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: dir) }
        let dest = dir.appendingPathComponent("BlueDraft Export.bdproject")
        let first = try ExportFile(destination: dest)
        try Data("v1".utf8).write(to: first.partial)
        try first.finish()
        let cancel = try ExportFile(destination: dest)
        try Data("interrupted".utf8).write(to: cancel.partial)
        cancel.cancel()
        let data = try Data(contentsOf: dest)
        precondition(data == Data("v1".utf8))
        let replace = try ExportFile(destination: dest)
        try Data("v2".utf8).write(to: replace.partial)
        try replace.finish()
        let current = try Data(contentsOf: dest)
        precondition(current == Data("v2".utf8))
        let late = try ExportFile(destination: dest)
        try Data("v3".utf8).write(to: late.partial)
        try Data("edited elsewhere".utf8).write(to: dest)
        do { try late.finish(); fatalError("Concurrent replacement") } catch {}
        late.cancel()
        let latest = try Data(contentsOf: dest)
        precondition(latest == Data("edited elsewhere".utf8))
        do { _ = try ExportFile(destination: dir); fatalError("Directory accepted") } catch {}
        print("Export staging OK")
    }
}
