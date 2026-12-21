import AppKit
import Darwin
import Security
import UniformTypeIdentifiers
import WebKit

// Credentials never pass through the DOM, an argument list or the project folder.
enum GeminiCredential {
    static let query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "studio.bluedraft.companion.mac",
        kSecAttrAccount as String: "Gemini"
    ]
    static func exists() -> Bool {
        var q = query
        q[kSecReturnAttributes as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        return SecItemCopyMatching(q as CFDictionary, nil) == errSecSuccess
    }
    static func read() -> String {
        var q = query
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data else { return "" }
        return String(data: data, encoding: .utf8) ?? ""
    }
    static func save(_ key: String) -> Bool {
        if key.isEmpty {
            let result = SecItemDelete(query as CFDictionary)
            return result == errSecSuccess || result == errSecItemNotFound
        }
        let attr = [kSecValueData as String: Data(key.utf8)]
        let result = SecItemUpdate(query as CFDictionary, attr as CFDictionary)
        if result == errSecSuccess { return true }
        guard result == errSecItemNotFound else { return false }
        return SecItemAdd(query.merging(attr) { _, value in value } as CFDictionary, nil) == errSecSuccess
    }
}

final class ServiceLog: @unchecked Sendable {
    let fileURL: URL
    private let lock = NSLock()
    private var handle: FileHandle?
    private var recentLines: [String] = []
    private var partialLine = ""
    private var startup = true
    private static let maxLogBytes: UInt64 = 1_048_576
    private static let maxRecentLines = 16

    init(home: String) {
        let dir = URL(fileURLWithPath: home, isDirectory: true)
            .appendingPathComponent("Library/Logs/BlueDraft Companion", isDirectory: true)
        self.fileURL = dir.appendingPathComponent("companion.log")
        let fm = FileManager.default
        try? fm.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        if let attrs = try? fm.attributesOfItem(atPath: fileURL.path),
           let size = attrs[.size] as? UInt64, size > Self.maxLogBytes {
            let prev = dir.appendingPathComponent("companion.prev.log")
            try? fm.removeItem(at: prev)
            try? fm.moveItem(at: fileURL, to: prev)
        }
        if !fm.fileExists(atPath: fileURL.path) {
            fm.createFile(atPath: fileURL.path, contents: nil, attributes: [.posixPermissions: 0o600])
        }
        self.handle = try? FileHandle(forWritingTo: fileURL)
        _ = try? self.handle?.seekToEnd()
    }

    func connected() {
        lock.lock()
        startup = false
        recentLines.removeAll()
        partialLine = ""
        lock.unlock()
    }

    func resetTail() {

        lock.lock()
        startup = true
        recentLines.removeAll()
        partialLine = ""
        lock.unlock()
    }

    func note(_ message: String) {
        let stamp = ISO8601DateFormatter().string(from: Date())
        let line = "[\(stamp)] [companion] \(message)\n"
        lock.lock()
        if let data = line.data(using: .utf8) {
            try? handle?.write(contentsOf: data)
        }
        lock.unlock()
    }

    func appendStderr(_ data: Data) {
        guard !data.isEmpty else { return }
        lock.lock()
        // Drain the pipe throughout the run. Only record bounded startup
        // diagnostics, never raw build logs, provider responses or prompts.
        guard startup else { lock.unlock(); return }
        let text = String(decoding: data, as: UTF8.self)
        partialLine += text
        while let nl = partialLine.firstIndex(of: "\n") {
            let raw = String(partialLine[..<nl]).trimmingCharacters(in: .whitespacesAndNewlines)
            partialLine.removeSubrange(...nl)
            if !raw.isEmpty {
                let sensitive = ["password","secret","gemini","key=","api_key","apikey","token","session","authorization","cookie","bearer","sk-","AIza"]
                let line = sensitive.contains(where: { raw.localizedCaseInsensitiveContains($0) })
                    ? "[private startup diagnostic omitted]" : String(raw.prefix(1024))
                try? handle?.write(contentsOf: Data((line + "\n").utf8))
                recentLines.append(line)
                if recentLines.count > Self.maxRecentLines {
                    recentLines.removeFirst(recentLines.count - Self.maxRecentLines)
                }
            }
        }
        if partialLine.count > 2048 {
            partialLine = String(partialLine.suffix(1024))
        }
        lock.unlock()
    }

    func stderrTail() -> String {
        lock.lock()
        let lines = recentLines

        lock.unlock()
        let joined = lines.suffix(8).joined(separator: "\n")
        return joined.count > 1200 ? String(joined.suffix(1200)) : joined
    }

    deinit {
        try? handle?.close()
    }
}

final class InstanceLock {
    enum Result {
        case acquired(InstanceLock)
        case alreadyRunning(pid: pid_t)
        case unavailable
    }

    private var fd: Int32
    let path: String

    private init(fd: Int32, path: String) {
        self.fd = fd
        self.path = path
    }

    static func acquire(home: String) -> Result {
        let dir = URL(fileURLWithPath: home, isDirectory: true).appendingPathComponent(".bluedraft", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let lockPath = dir.appendingPathComponent("companion-mac.lock").path
        let fd = open(lockPath, O_CREAT | O_RDWR | O_CLOEXEC | O_NOFOLLOW, 0o600)
        guard fd >= 0 else { return .unavailable }
        if flock(fd, LOCK_EX | LOCK_NB) == 0 {
            _ = ftruncate(fd, 0)
            _ = lseek(fd, 0, SEEK_SET)
            let pidLine = "\(getpid())\n"
            _ = pidLine.withCString { ptr in write(fd, ptr, strlen(ptr)) }
            return .acquired(InstanceLock(fd: fd, path: lockPath))
        }
        let err = errno
        var existingPid: pid_t = 0
        if err == EWOULDBLOCK {
            var buf = [CChar](repeating: 0, count: 32)
            _ = lseek(fd, 0, SEEK_SET)
            let n = read(fd, &buf, buf.count - 1)
            if n > 0 {
                let text = String(cString: buf).trimmingCharacters(in: .whitespacesAndNewlines)
                existingPid = pid_t(Int32(text) ?? 0)
            }
            close(fd)
            return .alreadyRunning(pid: existingPid)
        }
        close(fd)
        return .unavailable
    }

    func release() {
        guard fd >= 0 else { return }
        _ = flock(fd, LOCK_UN)
        close(fd)
        fd = -1
    }

    deinit { release() }
}

// Runs the bundled desktop server in its own process group with CLOEXEC hygiene so
// quitting or crashing tears down the helper tree cleanly without leaking ports or FDs.
final class ServiceProcess {
    let pid: pid_t
    let controlWrite: FileHandle
    let readyRead: FileHandle
    let stderrRead: FileHandle
    private let exitSem = DispatchSemaphore(value: 0)
    private let stateLock = NSLock()
    private var hasExited = false
    private var controlClosed = false

    private init(pid: pid_t, controlWrite: FileHandle, readyRead: FileHandle, stderrRead: FileHandle) {
        self.pid = pid
        self.controlWrite = controlWrite
        self.readyRead = readyRead
        self.stderrRead = stderrRead
    }

    static func launch(executable: URL, arguments: [String], cwd: URL, env: [String: String],
                       onExit: @escaping @Sendable (Int32, Int32) -> Void) throws -> ServiceProcess {
        let inPipe = Pipe()
        let outPipe = Pipe()
        let errPipe = Pipe()

        var fileActions: posix_spawn_file_actions_t?
        posix_spawn_file_actions_init(&fileActions)
        defer { posix_spawn_file_actions_destroy(&fileActions) }
        posix_spawn_file_actions_adddup2(&fileActions, inPipe.fileHandleForReading.fileDescriptor, STDIN_FILENO)
        posix_spawn_file_actions_adddup2(&fileActions, outPipe.fileHandleForWriting.fileDescriptor, STDOUT_FILENO)
        posix_spawn_file_actions_adddup2(&fileActions, errPipe.fileHandleForWriting.fileDescriptor, STDERR_FILENO)
        posix_spawn_file_actions_addchdir(&fileActions, cwd.path)

        var attrs: posix_spawnattr_t?
        posix_spawnattr_init(&attrs)
        defer { posix_spawnattr_destroy(&attrs) }
        let flags = Int16(POSIX_SPAWN_SETPGROUP | POSIX_SPAWN_CLOEXEC_DEFAULT)
        posix_spawnattr_setflags(&attrs, flags)
        posix_spawnattr_setpgroup(&attrs, 0)

        let argvStrings = [executable.path] + arguments
        let envStrings = env.map { "\($0.key)=\($0.value)" }
        let argv: [UnsafeMutablePointer<CChar>?] = argvStrings.map { strdup($0) } + [nil]
        let envp: [UnsafeMutablePointer<CChar>?] = envStrings.map { strdup($0) } + [nil]
        defer {
            for p in argv { if let p { free(p) } }
            for p in envp { if let p { free(p) } }
        }

        var childPid: pid_t = 0
        let rc = posix_spawn(&childPid, executable.path, &fileActions, &attrs, argv, envp)
        try? inPipe.fileHandleForReading.close()
        try? outPipe.fileHandleForWriting.close()
        try? errPipe.fileHandleForWriting.close()
        if rc != 0 {
            try? inPipe.fileHandleForWriting.close()
            try? outPipe.fileHandleForReading.close()
            try? errPipe.fileHandleForReading.close()
            throw NSError(domain: NSPOSIXErrorDomain, code: Int(rc),
                          userInfo: [NSLocalizedDescriptionKey: String(cString: strerror(rc))])
        }

        let proc = ServiceProcess(pid: childPid, controlWrite: inPipe.fileHandleForWriting,
                                  readyRead: outPipe.fileHandleForReading, stderrRead: errPipe.fileHandleForReading)
        DispatchQueue.global(qos: .utility).async {
            var status: Int32 = 0
            while waitpid(childPid, &status, 0) < 0 && errno == EINTR {}
            let exitCode: Int32 = (status & 0x7f) == 0 ? ((status >> 8) & 0xff) : -1
            let signalCode: Int32 = (status & 0x7f) != 0 ? (status & 0x7f) : 0
            proc.stateLock.lock()
            proc.hasExited = true
            proc.stateLock.unlock()
            proc.exitSem.signal()
            onExit(exitCode, signalCode)
        }
        return proc
    }

    var isRunning: Bool {
        stateLock.lock()
        let running = !hasExited
        stateLock.unlock()
        return running
    }

    func writeControl(_ data: Data) {
        stateLock.lock()
        let closed = controlClosed || hasExited
        stateLock.unlock()
        guard !closed else { return }
        try? controlWrite.write(contentsOf: data)
    }

    func closeControl() {
        stateLock.lock()
        if controlClosed {
            stateLock.unlock()
            return
        }
        controlClosed = true
        stateLock.unlock()
        try? controlWrite.close()
    }

    func stopGracefully() {
        closeControl()
        guard isRunning else { return }
        // Allow desktop.mjs time to close connections and abort active build child trees.
        if exitSem.wait(timeout: .now() + .milliseconds(1200)) == .success { return }
        _ = kill(-pid, SIGTERM)
        if exitSem.wait(timeout: .now() + .milliseconds(1300)) == .success { return }
        _ = kill(-pid, SIGKILL)
        _ = exitSem.wait(timeout: .now() + .milliseconds(500))
    }
}

// Thread-safe shutdown state so SIGTERM/SIGINT handlers run on a background queue
// without deadlocking if NSAlert.runModal() is blocking the main run loop.
final class ShutdownState: @unchecked Sendable {
    private let lock = NSLock()
    private var service: ServiceProcess?
    private var instanceLock: InstanceLock?
    private var log: ServiceLog?
    private var shuttingDown = false

    func configure(log: ServiceLog, instanceLock: InstanceLock?) {
        lock.lock()
        self.log = log
        self.instanceLock = instanceLock
        lock.unlock()
    }

    func setService(_ proc: ServiceProcess?) {
        lock.lock()
        self.service = proc
        lock.unlock()
    }

    func takeService() -> ServiceProcess? {
        lock.lock()
        let proc = service
        service = nil
        lock.unlock()
        return proc
    }

    func writeControl(_ data: Data) {
        lock.lock()
        let proc = service
        lock.unlock()
        proc?.writeControl(data)
    }

    func stopService() {
        takeService()?.stopGracefully()
    }

    func handleSignal(_ sig: Int32) -> Never {
        lock.lock()
        let already = shuttingDown
        shuttingDown = true
        let proc = service
        service = nil
        let inst = instanceLock
        instanceLock = nil
        let logger = log
        lock.unlock()
        if !already {
            logger?.note("Received signal \(sig); stopping local builder.")
            proc?.stopGracefully()
            inst?.release()
        }
        _exit(0)
    }

    func releaseLock() {
        lock.lock()
        let inst = instanceLock
        instanceLock = nil
        lock.unlock()
        inst?.release()
    }
}

@MainActor final class Companion: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, WKDownloadDelegate {
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1210, height: 822),
                          styleMask: [.titled, .resizable, .closable, .miniaturizable], backing: .buffered, defer: false)
    var web: WKWebView!
    var origin: URL?
    var sessionToken: String?
    let shutdown = ShutdownState()
    var serviceEnv: [String: String] = [:]
    var serviceGeneration = 0
    var exports: [ObjectIdentifier: ExportFile] = [:]
    var quitting = false
    var homeDir: String = NSHomeDirectory()
    var log: ServiceLog!
    var signalSources: [DispatchSourceSignal] = []

    func applicationDidFinishLaunching(_ notification: Notification) {
        let sys = ProcessInfo.processInfo.environment
        homeDir = (sys["HOME"].flatMap { $0.isEmpty ? nil : $0 }) ?? NSHomeDirectory()
        log = ServiceLog(home: homeDir)
        log.note("Launching Bluedraft (pid=\(getpid()))")

        var acquiredLock: InstanceLock?
        switch InstanceLock.acquire(home: homeDir) {
        case .acquired(let lock):
            acquiredLock = lock
        case .alreadyRunning(let existingPid):
            log.note("Another Bluedraft instance is active for \(homeDir) (pid=\(existingPid)); activating existing window.")
            if existingPid > 1, let running = NSRunningApplication(processIdentifier: existingPid) {
                running.activate()
                NSApp.terminate(nil)
                return
            }
            if let bid = Bundle.main.bundleIdentifier,
               let other = NSRunningApplication.runningApplications(withBundleIdentifier: bid)
                   .first(where: { $0.processIdentifier != getpid() }) {
                other.activate()
                NSApp.terminate(nil)
                return
            }
            let alert = NSAlert()
            alert.messageText = "Bluedraft is already running"
            alert.informativeText = "Another copy of Bluedraft is already using this user folder (PID \(existingPid)). Switch to the running window or quit it before opening another copy."
            alert.runModal()
            NSApp.terminate(nil)
            return
        case .unavailable:
            let alert = NSAlert()
            alert.messageText = "Bluedraft couldn’t open the project folder"
            alert.informativeText = "Check that you can write to the .bluedraft folder in your home directory. Reopen Bluedraft to try again."
            alert.runModal()
            NSApp.terminate(nil)
            return
        }
        shutdown.configure(log: log, instanceLock: acquiredLock)

        installSignalHandlers()
        menus()
        window.title = "Bluedraft"
        window.minSize = NSSize(width: 620, height: 480)
        window.isReleasedWhenClosed = false
        window.center()
        window.setFrameAutosaveName("BlueDraftCompanion")
        let config = WKWebViewConfiguration()
        // Scene takes use IndexedDB. Keep a stable origin and an app-owned store.
        // The session cookie is still replaced on every service handshake.
        config.websiteDataStore = .default()
        config.userContentController.add(self, name: "blueDraft")
        web = WKWebView(frame: window.contentLayoutRect, configuration: config)
        web.navigationDelegate = self
        web.uiDelegate = self
        window.contentView = web
        showSpinner()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        startService()
    }

    func installSignalHandlers() {
        let state = shutdown
        let queue = DispatchQueue.global(qos: .userInitiated)
        for sig in [SIGTERM, SIGINT] {
            signal(sig, SIG_IGN)
            let source = DispatchSource.makeSignalSource(signal: sig, queue: queue)
            source.setEventHandler {
                state.handleSignal(sig)
            }
            source.resume()
            signalSources.append(source)
        }
    }

    private var launchCard: NSView?

    func showSpinner() {
        guard launchCard == nil else { return }
        let card = NSVisualEffectView(frame: web.bounds)
        card.material = .windowBackground
        card.blendingMode = .withinWindow
        card.autoresizingMask = [.width, .height]
        let icon = NSImageView(image: NSApp.applicationIconImage)
        icon.imageScaling = .scaleProportionallyUpOrDown
        let title = NSTextField(labelWithString: "Bluedraft")
        title.font = .systemFont(ofSize: 28, weight: .semibold)
        let caption = NSTextField(labelWithString: "Opening your studio…")
        caption.font = .systemFont(ofSize: 14)
        caption.textColor = .secondaryLabelColor
        let spinner = NSProgressIndicator()
        spinner.style = .spinning
        spinner.controlSize = .small
        let row = NSStackView(views: [spinner, caption])
        row.spacing = 8
        let stack = NSStackView(views: [icon, title, row])
        stack.orientation = .vertical
        stack.alignment = .centerX
        stack.spacing = 12
        stack.translatesAutoresizingMaskIntoConstraints = false
        card.addSubview(stack)
        NSLayoutConstraint.activate([
            icon.widthAnchor.constraint(equalToConstant: 92),
            icon.heightAnchor.constraint(equalToConstant: 92),
            stack.centerXAnchor.constraint(equalTo: card.centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: card.centerYAnchor, constant: -16)
        ])
        launchCard = card
        web.addSubview(card)
        spinner.startAnimation(nil)
    }

    func hideSpinner() {
        launchCard?.removeFromSuperview()
        launchCard = nil
    }

    func buildServiceEnvironment() -> (executable: URL, runtime: URL, env: [String: String]) {
        let base = Bundle.main.bundleURL.appendingPathComponent("Contents")
        let bin = base.appendingPathComponent("Helpers")
        let runtime = base.appendingPathComponent("Resources/runtime")
        let tools = runtime.appendingPathComponent("tools")
        let sys = ProcessInfo.processInfo.environment
        let tmp = (sys["TMPDIR"].flatMap { $0.isEmpty ? nil : $0 }) ?? NSTemporaryDirectory()
        var env = [
            "PATH": bin.path + ":" + tools.path + ":/usr/bin:/bin:/usr/sbin:/sbin",
            "HOME": homeDir,
            "TMPDIR": tmp,
            "LANG": "en_US.UTF-8",
            "BLUEDRAFT_BIN": bin.appendingPathComponent("bluedraft").path,
            "BLUEDRAFT_BAKER": bin.appendingPathComponent("bluedraft-baker").path,
            "BLUEDRAFT_VISION_HELPER": bin.appendingPathComponent("bd-vision-encode").path,
            "BLUEDRAFT_BUILD_AGENT": bin.appendingPathComponent("codex").path,
            "GLTF_VALIDATOR_BIN": tools.appendingPathComponent("gltf_validator").path
        ]
        let savedPort = UserDefaults.standard.integer(forKey: "studioLoopbackPort")
        if (1024...65535).contains(savedPort) {
            env["BD_STUDIO_PORT"] = String(savedPort)
        }
        // Prefer the bundled tools. Optional electronics tools use conventional install locations.
        if !homeDir.contains(":") {
            env["PATH"]! += ":" + homeDir + "/.local/bin:" + homeDir + "/.bun/bin:/opt/homebrew/bin:/usr/local/bin:/Applications/KiCad/KiCad.app/Contents/MacOS"
        }
        if let codexHome = sys["CODEX_HOME"], !codexHome.isEmpty { env["CODEX_HOME"] = codexHome }
        return (bin.appendingPathComponent("node"), runtime, env)
    }

    func startService() {
        stopService()
        quitting = false
        origin = nil
        sessionToken = nil
        log.resetTail()
        serviceGeneration += 1
        let gen = serviceGeneration

        let spec = buildServiceEnvironment()
        serviceEnv = spec.env
        let proc: ServiceProcess
        do {
            proc = try ServiceProcess.launch(
                executable: spec.executable,
                arguments: ["server/desktop.mjs"],
                cwd: spec.runtime,
                env: spec.env
            ) { [weak self] code, sig in
                DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(80)) {
                    guard let self, self.serviceGeneration == gen, !self.quitting else { return }
                    let detail = sig != 0 ? "signal \(sig)" : "exit code \(code)"
                    self.log.note("Local builder exited unexpectedly (\(detail)).")
                    if code == 73 {
                        self.fail("Your studio’s local address is in use. Close the other app using port \(spec.env["BD_STUDIO_PORT"] ?? "") and choose Retry. Saved projects and takes are unchanged.")
                        return
                    }
                    self.fail("The local builder closed unexpectedly (\(detail)). Retry or reopen Bluedraft to recover your projects.")
                }
            }
        } catch {
            log.note("Failed to start bundled node: \(error.localizedDescription)")
            fail("Cannot start the bundled tools (\(error.localizedDescription)). Copy Bluedraft to Applications again.", allowRetry: false)
            return
        }
        shutdown.setService(proc)
        log.note("Started desktop server (pid=\(proc.pid))")

        let errStream = proc.stderrRead
        let logger = log!
        DispatchQueue.global(qos: .utility).async {
            while true {
                let data = errStream.availableData
                if data.isEmpty { break }
                logger.appendStderr(data)
            }
        }

        let stream = proc.readyRead
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            var bytes = Data()
            var connected = false
            while true {
                let data = stream.availableData
                if data.isEmpty { break }
                bytes.append(data)
                while let pos = bytes.firstIndex(of: 10) {
                    let line = bytes.prefix(upTo: pos)
                    bytes.removeSubrange(...pos)
                    if !connected,
                       let obj = try? JSONSerialization.jsonObject(with: line) as? [String: Any],
                       let port = obj["port"] as? Int, let session = obj["session"] as? String {
                        connected = true
                        DispatchQueue.main.async { [weak self] in
                            guard let self, self.serviceGeneration == gen, !self.quitting else { return }
                            self.connect(port: port, session: session)
                        }
                    }
                }
                if bytes.count > 65536 {
                    // Keep the trailing chunk so a valid JSON line crossing the boundary is not dropped.
                    bytes.removeFirst(bytes.count - 16384)
                }
            }
            if !connected {
                DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(120)) { [weak self] in
                    guard let self, self.serviceGeneration == gen, self.origin == nil, !self.quitting else { return }
                    self.log.note("Desktop server stdout closed before handshake.")
                    self.fail("The local builder stopped before finishing startup.")
                }
            }
        }

        DispatchQueue.main.asyncAfter(deadline: .now() + 30) { [weak self] in
            guard let self, self.serviceGeneration == gen, self.origin == nil, !self.quitting else { return }
            self.log.note("Local builder did not send ready handshake within 30 seconds.")
            self.fail("The local builder did not start within 30 seconds.")
        }
    }

    func stopService() {
        shutdown.stopService()
    }

    func fail(_ text: String, allowRetry: Bool = true) {
        guard !quitting else { return }
        quitting = true
        hideSpinner()
        stopService()
        let tail = log.stderrTail()
        let summary = tail.isEmpty
            ? "\(text)\n\nLog: \(log.fileURL.path)"
            : "\(text)\n\nDetails:\n\(tail)\n\nLog: \(log.fileURL.path)"
        log.note("Failure dialog: \(text)")
        if let errData = ("Bluedraft: \(text)\n").data(using: .utf8) {
            try? FileHandle.standardError.write(contentsOf: errData)
        }
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = "Bluedraft"
        alert.informativeText = summary
        if allowRetry {
            alert.addButton(withTitle: "Retry")
            alert.addButton(withTitle: "Open Log")
            alert.addButton(withTitle: "Quit")
        } else {
            alert.addButton(withTitle: "Quit")
            alert.addButton(withTitle: "Open Log")
        }
        let response = alert.runModal()
        if allowRetry && response == .alertFirstButtonReturn {
            showSpinner()
            startService()
            return
        }
        if (allowRetry && response == .alertSecondButtonReturn) || (!allowRetry && response == .alertSecondButtonReturn) {
            openLog()
        }
        NSApp.terminate(nil)
    }

    func connect(port: Int, session: String) {
        guard origin == nil, let url = URL(string: "http://127.0.0.1:\(port)/?create=1") else { return }
        UserDefaults.standard.set(port, forKey: "studioLoopbackPort")
        origin = url
        sessionToken = session
        log.connected()
        log.note("Local builder ready on 127.0.0.1:\(port)")
        syncGeminiOnLaunch()
        loadOrigin()
    }

    func loadOrigin() {
        guard let url = origin, let session = sessionToken,
              let cookie = HTTPCookie(properties: [
                  .name: "bd_mac", .value: session, .path: "/", .domain: "127.0.0.1",
                  .discard: "TRUE", HTTPCookiePropertyKey("HttpOnly"): "TRUE"
              ]) else { return }
        // Keep the current project, view and version on reload or process recovery.
        let destination = local(web.url) ? (web.url ?? url) : url
        showSpinner()
        web.configuration.websiteDataStore.httpCookieStore.setCookie(cookie) { [weak self] in
            self?.web.load(URLRequest(url: destination))
        }
    }

    func syncGeminiOnLaunch() {
        let savedFlag = UserDefaults.standard.bool(forKey: "hasGemini")
        let present = GeminiCredential.exists()
        if savedFlag && !present {
            UserDefaults.standard.set(false, forKey: "hasGemini")
            sendKey("")
            return
        }
        if savedFlag || present {
            let key = GeminiCredential.read().trimmingCharacters(in: .whitespacesAndNewlines)
            UserDefaults.standard.set(!key.isEmpty, forKey: "hasGemini")
            sendKey(key)
        }
    }

    func sendKey(_ key: String) {
        if let data = try? JSONSerialization.data(withJSONObject: ["geminiKey": key]) {
            shutdown.writeControl(data + Data([10]))
        }
    }

    @objc func setGemini() {
        let connected = UserDefaults.standard.bool(forKey: "hasGemini") || GeminiCredential.exists()
        let alert = NSAlert()
        alert.messageText = "Connect Gemini"
        alert.informativeText = "Enter a Gemini API key from Google AI Studio. Bluedraft saves it in your Mac keychain. Google may charge for generation."
        let entry = NSSecureTextField(frame: NSRect(x: 0, y: 0, width: 332, height: 28))
        entry.placeholderString = "Gemini API key"
        alert.accessoryView = entry
        alert.addButton(withTitle: "Save key")
        alert.addButton(withTitle: "Cancel")
        if connected { alert.addButton(withTitle: "Disconnect") }
        alert.window.initialFirstResponder = entry
        let result = alert.runModal()
        if result == .alertSecondButtonReturn { return }
        let disconnect = (result == .alertThirdButtonReturn)
        let key = disconnect ? "" : entry.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        guard (disconnect || (key.count >= 10 && key.count < 512)), GeminiCredential.save(key) else {
            let warning = NSAlert()
            warning.messageText = "Could not save this key. Check the key and your Mac keychain."
            warning.runModal()
            return
        }
        UserDefaults.standard.set(!key.isEmpty, forKey: "hasGemini")
        sendKey(key)
        web.evaluateJavaScript("window.dispatchEvent(new Event('bd-credentials'))")
    }

    func local(_ url: URL?) -> Bool {
        guard let u = url, let o = origin else { return false }
        return u.host == o.host && u.port == o.port && u.scheme == o.scheme
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, local(message.frameInfo.request.url), let command = message.body as? String else { return }
        if command == "gemini" { setGemini() }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        hideSpinner()
    }

    func shouldIgnoreNavigationError(_ error: Error) -> Bool {
        let ns = error as NSError
        if ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled { return true }
        // WebKit fires error 102 (FrameLoadInterruptedByPolicyChange) when a link becomes a WKDownload.
        if ns.domain == "WebKitErrorDomain" && (ns.code == 102 || ns.code == 204) { return true }
        return false
    }

    func showNavigationRecovery(_ error: Error) {
        guard !quitting, !shouldIgnoreNavigationError(error) else { return }
        hideSpinner()
        log.note("Navigation failed: \(error.localizedDescription)")
        let escapedError = error.localizedDescription
            .replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
        let retryHref = origin?.absoluteString ?? ""
        let escapedLog = log.fileURL.path
            .replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "<", with: "&lt;")
        let html = """
        <!doctype html><html><head><meta charset="utf-8"><style>
        body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;margin:0;min-height:100vh;display:grid;place-items:center;background:#11141a;color:#e6eaf2}
        main{max-width:460px;padding:28px;border:1px solid #2a3140;border-radius:12px;background:#171c25}
        h1{margin:0 0 10px;font-size:18px}p{margin:0 0 14px;color:#aeb7c6;font-size:13px;line-height:1.5}
        code{display:block;padding:8px 10px;border-radius:6px;background:#0e1117;color:#c9d3e3;font-size:11px;word-break:break-all;margin-bottom:16px}
        a{display:inline-block;padding:8px 14px;border-radius:8px;background:#2f7cf6;color:#fff;text-decoration:none;font-size:13px;font-weight:600}
        </style></head><body><main>
        <h1>Could not load Bluedraft</h1>
        <p>\(escapedError)</p>
        <code>\(escapedLog)</code>
        \(retryHref.isEmpty ? "" : "<a href=\"\(retryHref)\">Reload workspace</a>")
        </main></body></html>
        """
        web.loadHTMLString(html, baseURL: nil)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        showNavigationRecovery(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        showNavigationRecovery(error)
    }

    func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let url = action.request.url
        if local(url) || url?.scheme == "blob" {
            decisionHandler(action.shouldPerformDownload ? .download : .allow)
        } else if action.shouldPerformDownload && url?.scheme == "data" {
            decisionHandler(.download)
        } else if url?.absoluteString == "about:blank" && action.navigationType == .other {
            decisionHandler(.allow)
        } else {
            if action.navigationType == .linkActivated, let url, url.scheme == "https" {
                NSWorkspace.shared.open(url)
            }
            decisionHandler(.cancel)
        }
    }

    func webView(_ view: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        let url = navigationResponse.response.url
        let allowed = local(url) || url?.scheme == "blob" || url?.scheme == "data" || url?.absoluteString == "about:blank"
        guard allowed else {
            decisionHandler(.cancel)
            return
        }
        let disposition = (navigationResponse.response as? HTTPURLResponse)?
            .value(forHTTPHeaderField: "Content-Disposition")?.lowercased() ?? ""
        if disposition.hasPrefix("attachment") || !navigationResponse.canShowMIMEType {
            decisionHandler(.download)
        } else {
            decisionHandler(.allow)
        }
    }

    func webView(_ view: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ view: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
                  completionHandler: @escaping (URL?) -> Void) {
        let panel = NSSavePanel()
        let cleaned = (suggestedFilename as NSString).lastPathComponent
        panel.nameFieldStringValue = (cleaned.isEmpty || cleaned == "." || cleaned == "..") ? "Bluedraft-export" : cleaned
        panel.beginSheetModal(for: window) { response in
            guard response == .OK, let url = panel.url else {
                completionHandler(nil)
                return
            }
            do {
                let staged = try ExportFile(destination: url)
                self.exports[ObjectIdentifier(download)] = staged
                completionHandler(staged.partial)
            } catch {
                completionHandler(nil)
                self.exportFailed(error)
            }
        }
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let staged = exports.removeValue(forKey: ObjectIdentifier(download)) else { return }
        do { try staged.finish() }
        catch {
            staged.cancel()
            exportFailed(error)
        }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        exports.removeValue(forKey: ObjectIdentifier(download))?.cancel()
        exportFailed(error)
    }

    private func exportFailed(_ error: Error) {
        let ns = error as NSError
        if ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled { return }
        log.note("Export download failed: \(error.localizedDescription)")
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = "Could not save export"
        alert.informativeText = error.localizedDescription
        alert.runModal()
    }

    func webView(_ view: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.beginSheetModal(for: window) { completionHandler($0 == .OK ? panel.urls : nil) }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        log.note("WebKit content process terminated; restoring cookie and reloading.")
        loadOrigin()
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if !flag {
            if window.isMiniaturized { window.deminiaturize(nil) }
            window.makeKeyAndOrderFront(nil)
        }
        NSApp.activate(ignoringOtherApps: true)
        return true
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    func applicationWillTerminate(_ notification: Notification) {
        quitting = true
        for item in exports.values { item.cancel() }
        exports.removeAll()
        log?.note("Quitting Bluedraft; stopping local builder.")
        stopService()
        shutdown.releaseLock()
    }

    @objc func reloadWorkspace() {
        loadOrigin()
    }

    private func sendMenuAction(_ action: String) {
        guard local(web.url), ["settings", "new", "open", "export"].contains(action) else { return }
        web.evaluateJavaScript("window.dispatchEvent(new CustomEvent('bd-menu',{detail:'\(action)'}))")
    }
    @objc func openSettings() { sendMenuAction("settings") }
    @objc func newDesign() { sendMenuAction("new") }
    @objc func openDesign() { sendMenuAction("open") }
    @objc func exportDesign() { sendMenuAction("export") }

    @objc func projects() {
        let liveDir = URL(fileURLWithPath: serviceEnv["HOME"] ?? homeDir, isDirectory: true)
            .appendingPathComponent(".bluedraft/live", isDirectory: true)
        try? FileManager.default.createDirectory(at: liveDir, withIntermediateDirectories: true,
                                                 attributes: [.posixPermissions: 0o700])
        NSWorkspace.shared.open(liveDir)
    }

    @objc func openLog() {
        NSWorkspace.shared.activateFileViewerSelecting([log.fileURL])
    }

    func menus() {
        let bar = NSMenu()
        func menu(_ title: String) -> NSMenu {
            let m = NSMenu(title: title)
            bar.addItem(withTitle: title, action: nil, keyEquivalent: "").submenu = m
            return m
        }
        let app = menu("Bluedraft")
        app.addItem(withTitle: "About Bluedraft", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        app.addItem(withTitle: "Settings…", action: #selector(openSettings), keyEquivalent: ",").target = self
        app.addItem(withTitle: "Gemini Account…", action: #selector(setGemini), keyEquivalent: "").target = self
        app.addItem(withTitle: "Show Projects in Finder", action: #selector(projects), keyEquivalent: "").target = self
        app.addItem(withTitle: "Show Bluedraft Log", action: #selector(openLog), keyEquivalent: "").target = self
        app.addItem(.separator())
        app.addItem(withTitle: "Hide Bluedraft", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        app.addItem(withTitle: "Quit Bluedraft", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let file = menu("File")
        file.addItem(withTitle: "New Design", action: #selector(newDesign), keyEquivalent: "n").target = self
        file.addItem(withTitle: "Open .bdproject…", action: #selector(openDesign), keyEquivalent: "o").target = self
        file.addItem(withTitle: "Export…", action: #selector(exportDesign), keyEquivalent: "e").target = self
        let edit = menu("Edit")
        for (title, key, selector) in [("Undo", "z", "undo:"), ("Cut", "x", "cut:"), ("Copy", "c", "copy:"), ("Paste", "v", "paste:"), ("Select All", "a", "selectAll:")] {
            edit.addItem(withTitle: title, action: NSSelectorFromString(selector), keyEquivalent: key)
        }
        let redo = edit.addItem(withTitle: "Redo", action: NSSelectorFromString("redo:"), keyEquivalent: "z")
        redo.keyEquivalentModifierMask = [.command, .shift]
        let view = menu("View")
        view.addItem(withTitle: "Reload", action: #selector(reloadWorkspace), keyEquivalent: "r").target = self
        let win = menu("Window")
        win.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        win.addItem(withTitle: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        NSApp.mainMenu = bar
    }
}

@main struct DesktopApp {
    @MainActor static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.regular)
        let delegate = Companion()
        app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }
}
