import Foundation
import Darwin

/// WebKit requires an absent destination. Stage beside the chosen file so an
/// interrupted download cannot replace a prior export with an empty file.
struct ExportFile {
    let destination: URL
    let partial: URL
    private let original: Identity?

    private struct Identity: Equatable {
        let device: dev_t
        let inode: ino_t
        let size: off_t
        let seconds: Int
        let nanos: Int
        static func existing(_ url: URL) throws -> Identity? {
            var statbuf = stat()
            guard lstat(url.path, &statbuf) == 0 else {
                if errno == ENOENT { return nil }
                throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
            }
            guard (statbuf.st_mode & S_IFMT) == S_IFREG else { throw POSIXError(.EINVAL) }
            return Identity(device: statbuf.st_dev, inode: statbuf.st_ino, size: statbuf.st_size,
                            seconds: statbuf.st_mtimespec.tv_sec, nanos: statbuf.st_mtimespec.tv_nsec)
        }
    }

    init(destination: URL) throws {
        self.destination = destination
        original = try Identity.existing(destination)
        partial = destination.deletingLastPathComponent()
            .appendingPathComponent(".bluedraft-\(UUID().uuidString).part")
    }

    func cancel() {
        // unlink never recurses into a directory, even on a malformed download.
        _ = unlink(partial.path)
    }

    func finish() throws {
        guard let ready = try Identity.existing(partial), ready.size > 0 else { throw POSIXError(.EIO) }
        guard try Identity.existing(destination) == original else { throw POSIXError(.EEXIST) }
        let result = original == nil
            ? renamex_np(partial.path, destination.path, UInt32(RENAME_EXCL))
            : rename(partial.path, destination.path)
        guard result == 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
    }
}
