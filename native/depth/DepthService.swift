// NDJSON over the existing private child pipe. No client-controlled paths or
// command lines. The parent supplies absolute paths under its local capture.
import CryptoKit
import Darwin
import Foundation

// Report capacity failures independently of model faults. Falling back to
// another inference backend would only repeat the same failed writes.
private func outOfStorage(_ error: Error) -> Bool {
    var current: NSError? = error as NSError
    for _ in 0..<4 {
        guard let e = current else { return false }
        if e.domain == NSCocoaErrorDomain && e.code == CocoaError.fileWriteOutOfSpace.rawValue { return true }
        if e.domain == NSPOSIXErrorDomain && (e.code == ENOSPC || e.code == EDQUOT) { return true }
        current = e.userInfo[NSUnderlyingErrorKey] as? NSError
    }
    return false
}

private final class Worker {
    private let model: NativeDepth
    private var cache = [(SHA256.Digest, Data)]()
    private var primed = false

    init(_ root: URL) throws {
        model = try NativeDepth(modelRoot: root)
    }

    private func load(_ filename: String) throws -> Data {
        let fd = open(filename, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)
        guard fd >= 0 else { throw DepthIOError.badImage }
        let fh = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        var st = stat()
        guard fstat(fd, &st) == 0, st.st_mode & S_IFMT == S_IFREG,
              st.st_size > 0, st.st_size <= 24 * 1024 * 1024,
              let bytes = try fh.read(upToCount: Int(st.st_size)), bytes.count == st.st_size
        else { throw DepthIOError.badImage }
        return bytes
    }

    private func estimate(_ filename: String, _ features: String?) throws -> Data {
        let bytes = try load(filename)
        let key = SHA256.hash(data: bytes)
        if features == nil, let hit = cache.firstIndex(where: { $0.0 == key }) {
            let entry = cache.remove(at: hit)
            cache.append(entry)
            return entry.1
        }
        let src = try DepthImage(bytes)
        var patches = Data()
        let collect: (UnsafeRawBufferPointer) -> Void = { bytes in
            patches.append(contentsOf: bytes)
        }
        let floats = try model.predict(input: src.channels, width: src.width, height: src.height,
                                       patches: features == nil ? nil : collect)
        guard floats.count == src.width * src.height else { throw DepthIOError.badResult }
        var low = Float.infinity
        var high = -Float.infinity
        for value in floats {
            guard value.isFinite else { throw DepthIOError.badResult }
            low = min(low,value)
            high = max(high,value)
        }
        guard high - low >= 1e-5 else { throw DepthIOError.badResult }
        let header = [UInt32(src.width).littleEndian, UInt32(src.height).littleEndian]
        var data = header.withUnsafeBytes { Data($0) }
        floats.withUnsafeBytes { data.append(contentsOf: $0) }
        if let features {
            let grid = [UInt32(src.width / 14).littleEndian, UInt32(src.height / 14).littleEndian]
            var header = Data("BDPZ".utf8)
            grid.withUnsafeBytes { header.append(contentsOf: $0) }
            header.append(contentsOf: key)
            header.append(patches)
            try save(header, features)
        }
        cache.append((key, data))
        if cache.count > 6 { cache.removeFirst() }
        return data
    }

    private func save(_ bytes: Data, _ file: String) throws {
        let fd = open(file, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard fd >= 0 else { throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno)) }
        let dest = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        try dest.write(contentsOf: bytes)
        try dest.close()
    }

    func run(_ line: String) throws {
        guard line.utf8.count <= 256 * 1024 else { throw DepthIOError.invalidRequest }
        let pairs = try JSONDecoder().decode([[String]].self, from: Data(line.utf8))
        guard pairs.count <= 32, pairs.allSatisfy({ p in
            (p.count == 2 || p.count == 3) && p.allSatisfy { $0.hasPrefix("/") && !$0.utf8.contains(0) }
        }) else { throw DepthIOError.invalidRequest }
        if pairs.isEmpty && !primed {
            _ = try model.predict(input: [Float](repeating: 0, count: 3 * 518 * 518), width: 518, height: 518)
        }
        for pair in pairs {
            try autoreleasepool {
                let bytes = try estimate(pair[0], pair.count == 3 ? pair[2] : nil)
                try save(bytes, pair[1])
            }
        }
        primed = true
    }
}

@main struct DepthService {
    static func main() {
        let argv = CommandLine.arguments
        if argv.count == 2 && argv[1] == "--info" {
            print(#"{"format":"bluedraft.depth.v1","backend":"metal","model":"depth-anything-v2-small","output":"relative-inverse-f32le","patches":"BDPZ"}"#)
            return
        }
        if argv.count == 3, argv[1].hasPrefix("/"), argv[2] == "--check" {
            do {
                let model = try NativeDepth(modelRoot: URL(fileURLWithPath: argv[1], isDirectory: true))
                var hash = SHA256()
                for (w,h) in [(518,518), (672,518), (518,700)] {
                    let x = (0..<(w*h*3)).map { Float((($0/17) + ($0/w)) % 113) / 56 - 1 }
                    let field = try model.predict(input: x, width: w, height: h)
                    guard field.count == w*h, field.allSatisfy({ $0.isFinite }),
                          let low = field.min(), let high = field.max(), high - low > 1e-5
                    else { throw DepthIOError.badResult }
                    field.withUnsafeBytes { hash.update(bufferPointer: $0) }
                }
                print(hash.finalize().map { String(format: "%02x", $0) }.joined())
                return
            } catch {
                FileHandle.standardError.write(Data("Depth check failed. Check Metal and local model compatibility.\n".utf8))
                exit(1)
            }
        }
        guard argv.count == 3, argv[1].hasPrefix("/"), argv[2] == "--worker",
              let worker = try? Worker(URL(fileURLWithPath: argv[1], isDirectory: true))
        else { exit(1) }
        while let line = readLine() {
            autoreleasepool {
                do {
                    try worker.run(line)
                    print("ok")
                } catch {
                    print(outOfStorage(error) ? "storage" : "failed")
                }
                fflush(stdout)
            }
        }
    }
}
