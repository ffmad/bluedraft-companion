import Foundation
import Vision
import CoreML
import CoreGraphics
import CoreImage
import CoreVideo
import ImageIO
import UniformTypeIdentifiers
import Darwin

// MARK: - Versioned Model & Contract Constants

private let kToolVersion = "1.6.0"
private let kModelId = "apple-vision-featureprint-rev2"
private let kSpaceId = "vision.featureprint.r2.srgb.gray50.scalefill.unit_f32.v1"
private let kFeatureRevision = VNGenerateImageFeaturePrintRequestRevision2
private let kExpectedDimensions = 768
private let kMaxLineBytes = 65_536
private let kMaxIdBytes = 256
private let kMaxPathBytes = 4_096
private let kMaxFileBytes: Int64 = 33_554_432 // 32 MiB
private let kMaxHeaderEdge = 16_384
private let kMaxHeaderPixels: Int64 = 100_000_000 // 100 MP
private let kMaxWorkingEdge = 1_536
private let kMinRegionCropPixels = 32
private let kPreviewMaxEdge = 256
private let kPreviewJpegQuality: CGFloat = 0.80
private let kRasterSize = 96
private let kFgMaskVersion = "vision-fg-instance-v1"
private let kCompositionVersion = "declutter-square-blur-v1"
private let kMaxFgInstances = 8
private let kNeutralGray: CGFloat = 0.5 // #808080 sRGB
private let kMinCompositionSubjectPx = 48

// MARK: - Safe Static Error Codes (Never Echoes Filesystem Paths)

private enum EncodeError: String, Error {
    case lineTooLarge = "line_too_large"
    case invalidJson = "invalid_json"
    case invalidRequest = "invalid_request"
    case invalidPath = "invalid_path"
    case notFound = "not_found"
    case permissionDenied = "permission_denied"
    case notRegularFile = "not_regular_file"
    case fileTooLarge = "file_too_large"
    case unsupportedOrInvalidImage = "unsupported_or_invalid_image"
    case imageDimensionsOutOfBounds = "image_dimensions_out_of_bounds"
    case decodeFailed = "decode_failed"
    case visionFailed = "vision_failed"
    case nonFiniteFeature = "non_finite_feature"
    case zeroNormFeature = "zero_norm_feature"
}

// MARK: - POSIX Buffered Line Reader & Unbuffered Atomic Writer

private func writeAllStdout(_ data: Data) -> Bool {
    return data.withUnsafeBytes { rawBuf -> Bool in
        guard let base = rawBuf.baseAddress else { return true }
        var written = 0
        let total = rawBuf.count
        while written < total {
            let n = Darwin.write(STDOUT_FILENO, base.advanced(by: written), total - written)
            if n > 0 {
                written += n
            } else if n < 0 && errno == EINTR {
                continue
            } else {
                return false
            }
        }
        return true
    }
}

private func emitJSONLine(_ dict: [String: Any]) -> Bool {
    guard var data = try? JSONSerialization.data(withJSONObject: dict, options: [.sortedKeys]) else {
        let fallback = Data("{\"error\":\"encode_response_failed\",\"id\":null,\"ok\":false}\n".utf8)
        return writeAllStdout(fallback)
    }
    data.append(0x0A)
    return writeAllStdout(data)
}

private func emitError(id: String?, code: EncodeError) -> Bool {
    let payload: [String: Any] = [
        "id": id ?? NSNull(),
        "ok": false,
        "error": code.rawValue,
    ]
    return emitJSONLine(payload)
}

private final class BoundedStdinLineReader {
    private let chunkSize = 16_384
    private var readBuf = [UInt8](repeating: 0, count: 16_384)
    private var lineBuf = Data()
    private var overflowing = false
    private var eofReached = false

    enum NextLine {
        case line(Data)
        case tooLarge
        case eof
    }

    init() {
        lineBuf.reserveCapacity(4096)
    }

    func nextLine() -> NextLine {
        while true {
            if let nlIndex = lineBuf.firstIndex(of: 0x0A) {
                if overflowing {
                    lineBuf.removeSubrange(lineBuf.startIndex...nlIndex)
                    overflowing = false
                    return .tooLarge
                }
                var line = lineBuf.subdata(in: lineBuf.startIndex..<nlIndex)
                lineBuf.removeSubrange(lineBuf.startIndex...nlIndex)
                if line.last == 0x0D {
                    line.removeLast()
                }
                if line.count > kMaxLineBytes {
                    return .tooLarge
                }
                return .line(line)
            }

            if lineBuf.count > kMaxLineBytes {
                lineBuf.removeAll(keepingCapacity: true)
                overflowing = true
            }

            if eofReached {
                if overflowing {
                    overflowing = false
                    return .tooLarge
                }
                if !lineBuf.isEmpty {
                    var line = lineBuf
                    lineBuf.removeAll(keepingCapacity: false)
                    if line.last == 0x0D {
                        line.removeLast()
                    }
                    return .line(line)
                }
                return .eof
            }

            let n = readBuf.withUnsafeMutableBytes { ptr -> Int in
                guard let base = ptr.baseAddress else { return 0 }
                while true {
                    let r = Darwin.read(STDIN_FILENO, base, chunkSize)
                    if r < 0 && errno == EINTR { continue }
                    return r
                }
            }

            if n <= 0 {
                eofReached = true
                continue
            }

            if overflowing {
                // Scan chunk for newline without growing lineBuf
                var foundNl = -1
                for i in 0..<n {
                    if readBuf[i] == 0x0A {
                        foundNl = i
                        break
                    }
                }
                if foundNl >= 0 {
                    overflowing = false
                    if foundNl + 1 < n {
                        lineBuf.append(contentsOf: readBuf[(foundNl + 1)..<n])
                    }
                    return .tooLarge
                }
                continue
            }

            lineBuf.append(contentsOf: readBuf[0..<n])
        }
    }
}

// MARK: - Strict Request Validation

private struct RequestSpec {
    let id: String
    let path: String
    let regions: Bool
    let raster: Bool
    let raster256: Bool
    let preview: Bool
    let studyImage: Bool
    let detailRegions: Bool
    let foreground: Bool
    let modelMask: Bool
    let composition: Bool
    let fgCompute: String // "auto" or "gpu"
}

private func parseOptionalStrictBool(_ obj: [String: Any], key: String) throws -> Bool {
    guard let raw = obj[key] else { return false }
    guard let num = raw as? NSNumber, CFGetTypeID(num as CFTypeRef) == CFBooleanGetTypeID() else {
        throw EncodeError.invalidRequest
    }
    return num.boolValue
}

private func parseOptionalFgCompute(_ obj: [String: Any]) throws -> String {
    guard let raw = obj["fgCompute"] else { return "auto" }
    guard let s = raw as? String, s == "auto" || s == "gpu" else {
        throw EncodeError.invalidRequest
    }
    return s
}

private enum ParsedRequest {
    case ok(RequestSpec)
    case err(String?, EncodeError)
}

private func parseRequest(_ lineData: Data) -> ParsedRequest {
    guard let parsed = try? JSONSerialization.jsonObject(with: lineData, options: []),
          let obj = parsed as? [String: Any] else {
        return .err(nil, .invalidJson)
    }

    guard let id = obj["id"] as? String,
          !id.isEmpty,
          id.utf8.count <= kMaxIdBytes,
          !id.utf8.contains(where: { $0 < 0x20 }) else {
        return .err(nil, .invalidRequest)
    }

    guard let path = obj["path"] as? String,
          !path.isEmpty,
          path.utf8.count <= kMaxPathBytes,
          path.hasPrefix("/"),
          !path.utf8.contains(0) else {
        return .err(id, .invalidPath)
    }

    do {
        let regions = try parseOptionalStrictBool(obj, key: "regions")
        let raster = try parseOptionalStrictBool(obj, key: "raster")
        let raster256 = try parseOptionalStrictBool(obj, key: "raster256")
        let preview = try parseOptionalStrictBool(obj, key: "preview")
        let studyImage = try parseOptionalStrictBool(obj, key: "studyImage")
        let detailRegions = try parseOptionalStrictBool(obj, key: "detailRegions")
        let foreground = try parseOptionalStrictBool(obj, key: "foreground")
        let modelMask = try parseOptionalStrictBool(obj, key: "modelMask")
        let composition = try parseOptionalStrictBool(obj, key: "composition")
        let fgCompute = try parseOptionalFgCompute(obj)
        return .ok(RequestSpec(id: id, path: path, regions: regions, raster: raster, raster256: raster256, preview: preview, studyImage: studyImage, detailRegions: detailRegions, foreground: foreground, modelMask: modelMask, composition: composition, fgCompute: fgCompute))
    } catch let err as EncodeError {
        return .err(id, err)
    } catch {
        return .err(id, .invalidRequest)
    }
}

// MARK: - Safe File Reading & Canonical Image Decoding

private func readRegularFileBounded(_ path: String) throws -> Data {
    // Open non-blocking first to avoid hanging on FIFOs/devices and eliminate stat->open TOCTOU.
    let fd = Darwin.open(path, O_RDONLY | O_NONBLOCK | O_NOFOLLOW)
    if fd < 0 {
        switch errno {
        case EACCES, EPERM:
            throw EncodeError.permissionDenied
        case ENAMETOOLONG, ELOOP, EINVAL:
            throw EncodeError.invalidPath
        case EISDIR, ENXIO, EOPNOTSUPP:
            throw EncodeError.notRegularFile
        default:
            throw EncodeError.notFound
        }
    }
    defer { Darwin.close(fd) }

    var fst = stat()
    guard Darwin.fstat(fd, &fst) == 0, (fst.st_mode & S_IFMT) == S_IFREG else {
        throw EncodeError.notRegularFile
    }
    if fst.st_size == 0 {
        throw EncodeError.unsupportedOrInvalidImage
    }
    if fst.st_size > kMaxFileBytes {
        throw EncodeError.fileTooLarge
    }

    let expectedSize = Int(fst.st_size)
    var data = Data()
    data.reserveCapacity(expectedSize)
    var buf = [UInt8](repeating: 0, count: 65_536)
    while true {
        let n = buf.withUnsafeMutableBytes { ptr -> Int in
            guard let base = ptr.baseAddress else { return -1 }
            while true {
                let r = Darwin.read(fd, base, 65_536)
                if r < 0 && errno == EINTR { continue }
                return r
            }
        }
        if n > 0 {
            if Int64(data.count + n) > kMaxFileBytes {
                throw EncodeError.fileTooLarge
            }
            data.append(contentsOf: buf[0..<n])
        } else if n == 0 {
            break
        } else {
            throw EncodeError.decodeFailed
        }
    }
    if data.isEmpty {
        throw EncodeError.unsupportedOrInvalidImage
    }
    return data
}

private let kSRGBColorSpace: CGColorSpace = CGColorSpace(name: CGColorSpace.sRGB)!
private let kRGBXBitmapInfo: UInt32 = CGImageAlphaInfo.noneSkipLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue

private struct DecodedCanonicalImage {
    let cgImage: CGImage
    let uprightWidth: Int
    let uprightHeight: Int
}

private func renderOpaqueSRGB(_ source: CGImage, targetWidth: Int, targetHeight: Int) throws -> CGImage {
    guard targetWidth >= 1, targetHeight >= 1 else {
        throw EncodeError.decodeFailed
    }
    guard let ctx = CGContext(
        data: nil,
        width: targetWidth,
        height: targetHeight,
        bitsPerComponent: 8,
        bytesPerRow: targetWidth * 4,
        space: kSRGBColorSpace,
        bitmapInfo: kRGBXBitmapInfo
    ) else {
        throw EncodeError.decodeFailed
    }
    let gray = CGColor(colorSpace: kSRGBColorSpace, components: [kNeutralGray, kNeutralGray, kNeutralGray, 1.0])!
    ctx.setFillColor(gray)
    let rect = CGRect(x: 0, y: 0, width: targetWidth, height: targetHeight)
    ctx.fill(rect)
    ctx.interpolationQuality = .high
    ctx.draw(source, in: rect)
    guard let out = ctx.makeImage() else {
        throw EncodeError.decodeFailed
    }
    return out
}

private func loadCanonicalImage(fromPath path: String) throws -> DecodedCanonicalImage {
    let fileData = try readRegularFileBounded(path)
    let srcOpts: [CFString: Any] = [kCGImageSourceShouldCache: false]
    guard let src = CGImageSourceCreateWithData(fileData as CFData, srcOpts as CFDictionary),
          CGImageSourceGetCount(src) >= 1 else {
        throw EncodeError.unsupportedOrInvalidImage
    }

    guard let props = CGImageSourceCopyPropertiesAtIndex(src, 0, srcOpts as CFDictionary) as? [CFString: Any],
          let rawWNum = props[kCGImagePropertyPixelWidth] as? NSNumber,
          let rawHNum = props[kCGImagePropertyPixelHeight] as? NSNumber else {
        throw EncodeError.unsupportedOrInvalidImage
    }

    let rawW = rawWNum.intValue
    let rawH = rawHNum.intValue
    guard rawW >= 1, rawH >= 1,
          rawW <= kMaxHeaderEdge, rawH <= kMaxHeaderEdge,
          Int64(rawW) * Int64(rawH) <= kMaxHeaderPixels else {
        throw EncodeError.imageDimensionsOutOfBounds
    }

    var orientation = 1
    if let o = props[kCGImagePropertyOrientation] as? NSNumber {
        orientation = o.intValue
    } else if let tiff = props[kCGImagePropertyTIFFDictionary] as? [CFString: Any],
              let o = tiff[kCGImagePropertyTIFFOrientation] as? NSNumber {
        orientation = o.intValue
    }

    let swapsAxes = (orientation >= 5 && orientation <= 8)
    let uprightW = swapsAxes ? rawH : rawW
    let uprightH = swapsAxes ? rawW : rawH

    let thumbMaxEdge = min(max(rawW, rawH), kMaxWorkingEdge)
    let thumbOpts: [CFString: Any] = [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceThumbnailMaxPixelSize: thumbMaxEdge,
        kCGImageSourceShouldCache: false,
        kCGImageSourceShouldCacheImmediately: false,
    ]
    guard let orientedThumb = CGImageSourceCreateThumbnailAtIndex(src, 0, thumbOpts as CFDictionary),
          orientedThumb.width >= 1,
          orientedThumb.height >= 1 else {
        throw EncodeError.decodeFailed
    }

    let canonical = try renderOpaqueSRGB(orientedThumb, targetWidth: orientedThumb.width, targetHeight: orientedThumb.height)
    return DecodedCanonicalImage(cgImage: canonical, uprightWidth: uprightW, uprightHeight: uprightH)
}

// MARK: - Raster (96 or 256 RGB24), preview and selected study images

private func encodeRGBBase64(_ canonical: CGImage, size: Int) throws -> String {
    let bytesPerRow = size * 4
    var rgbx = [UInt8](repeating: 0, count: size * bytesPerRow)
    let ok: Bool = rgbx.withUnsafeMutableBytes { rawBuf -> Bool in
        guard let base = rawBuf.baseAddress,
              let ctx = CGContext(
                  data: base,
                  width: size,
                  height: size,
                  bitsPerComponent: 8,
                  bytesPerRow: bytesPerRow,
                  space: kSRGBColorSpace,
                  bitmapInfo: kRGBXBitmapInfo
              ) else {
            return false
        }
        let gray = CGColor(colorSpace: kSRGBColorSpace, components: [kNeutralGray, kNeutralGray, kNeutralGray, 1.0])!
        ctx.setFillColor(gray)
        let rect = CGRect(x: 0, y: 0, width: size, height: size)
        ctx.fill(rect)
        ctx.interpolationQuality = .high
        ctx.draw(canonical, in: rect)
        return true
    }
    guard ok else {
        throw EncodeError.decodeFailed
    }

    var rgb24 = Data(count: size * size * 3)
    rgb24.withUnsafeMutableBytes { dstRaw in
        guard let dst = dstRaw.bindMemory(to: UInt8.self).baseAddress else { return }
        var di = 0
        var si = 0
        let totalPixels = size * size
        for _ in 0..<totalPixels {
            dst[di] = rgbx[si]
            dst[di + 1] = rgbx[si + 1]
            dst[di + 2] = rgbx[si + 2]
            di += 3
            si += 4
        }
    }
    return rgb24.base64EncodedString()
}

private func encodePreviewJpegBase64(_ canonical: CGImage, maxEdge: Int = kPreviewMaxEdge, quality: CGFloat = kPreviewJpegQuality) throws -> String {
    let w = canonical.width
    let h = canonical.height
    let maxDim = max(w, h)
    let pw: Int
    let ph: Int
    if maxDim <= maxEdge {
        pw = w
        ph = h
    } else {
        let scale = Double(maxEdge) / Double(maxDim)
        pw = min(maxEdge, max(1, Int((Double(w) * scale).rounded())))
        ph = min(maxEdge, max(1, Int((Double(h) * scale).rounded())))
    }

    let resized = (pw == w && ph == h) ? canonical : try renderOpaqueSRGB(canonical, targetWidth: pw, targetHeight: ph)
    guard let outData = CFDataCreateMutable(kCFAllocatorDefault, 0),
          let dest = CGImageDestinationCreateWithData(outData, UTType.jpeg.identifier as CFString, 1, nil) else {
        throw EncodeError.decodeFailed
    }
    let opts: [CFString: Any] = [
        kCGImageDestinationLossyCompressionQuality: quality,
        kCGImageDestinationEmbedThumbnail: false,
    ]
    CGImageDestinationAddImage(dest, resized, opts as CFDictionary)
    guard CGImageDestinationFinalize(dest) else {
        throw EncodeError.decodeFailed
    }
    return (outData as Data).base64EncodedString()
}

// MARK: - Vision FeaturePrint & Bounded Spatial Regions

// All requests run serially. If the default execution plan fails, keep
// Vision's model revision, decoding and normalization fixed across devices.
// A valid vector is the only signal that a device is usable.
private enum FeatureBackend: String, CaseIterable {
    case system
    case metal = "metal_fallback"
    case cpu = "cpu_fallback"
}
private nonisolated(unsafe) var featureBackend =
    FeatureBackend(rawValue: ProcessInfo.processInfo.environment["BD_FEATURE_BACKEND"] ?? "") ?? .system

private func extractUnitFeatureBase64(_ cgImage: CGImage) throws -> String {
    for backend in [featureBackend] + FeatureBackend.allCases.filter({ $0 != featureBackend }) {
        do {
            let vector = try featureBase64(cgImage, backend: backend)
            featureBackend = backend
            return vector
        } catch EncodeError.visionFailed {
            if #available(macOS 14.0, *) { continue }
            break
        }
    }
    throw EncodeError.visionFailed
}

private func featureBase64(_ cgImage: CGImage, backend: FeatureBackend) throws -> String {
    let req = VNGenerateImageFeaturePrintRequest()
    req.revision = kFeatureRevision
    req.imageCropAndScaleOption = .scaleFill
    if backend != .system {
        guard #available(macOS 14.0, *),
              let supported = (try? req.supportedComputeStageDevices)?[.main],
              let device = supported.first(where: {
                  switch ($0, backend) {
                  case (.gpu, .metal), (.cpu, .cpu): return true
                  default: return false
                  }
              })
        else { throw EncodeError.visionFailed }
        req.setComputeDevice(device, for: .main)
    }
    let handler = VNImageRequestHandler(cgImage: cgImage, orientation: .up, options: [:])
    do {
        try handler.perform([req])
    } catch {
        throw EncodeError.visionFailed
    }

    guard let obs = req.results?.first,
          obs.elementType == .float,
          obs.elementCount == kExpectedDimensions,
          obs.data.count == kExpectedDimensions * MemoryLayout<Float>.size else {
        throw EncodeError.visionFailed
    }

    var raw = [Float](repeating: 0, count: kExpectedDimensions)
    _ = raw.withUnsafeMutableBytes { obs.data.copyBytes(to: $0) }

    var normSq = 0.0
    for v in raw {
        if !v.isFinite {
            throw EncodeError.nonFiniteFeature
        }
        let d = Double(v)
        normSq += d * d
    }
    let norm = sqrt(normSq)
    if !norm.isFinite || norm < 1e-12 {
        throw EncodeError.zeroNormFeature
    }

    var leBytes = Data(count: kExpectedDimensions * 4)
    try leBytes.withUnsafeMutableBytes { outBuf in
        guard let base = outBuf.baseAddress else { throw EncodeError.visionFailed }
        for i in 0..<kExpectedDimensions {
            let u = Float(Double(raw[i]) / norm)
            if !u.isFinite {
                throw EncodeError.nonFiniteFeature
            }
            var bits = u.bitPattern.littleEndian
            memcpy(base.advanced(by: i * 4), &bits, 4)
        }
    }
    return leBytes.base64EncodedString()
}

private struct RegionCandidate {
    let kind: String
    let box: [Double] // top-left normalized [x, y, w, h]
}

private func round6(_ v: Double) -> Double {
    return (v * 1_000_000.0).rounded() / 1_000_000.0
}

private func detectSalientRegion(_ canonical: CGImage) -> RegionCandidate? {
    let req = VNGenerateAttentionBasedSaliencyImageRequest()
    req.revision = VNGenerateAttentionBasedSaliencyImageRequestRevision1
    let handler = VNImageRequestHandler(cgImage: canonical, orientation: .up, options: [:])
    guard (try? handler.perform([req])) != nil,
          let obs = req.results?.first,
          let objects = obs.salientObjects,
          !objects.isEmpty else {
        return nil
    }

    // Deterministically choose the largest salient object (tie-break by coordinates).
    let best = objects.max { a, b in
        let areaA = Double(a.boundingBox.width * a.boundingBox.height)
        let areaB = Double(b.boundingBox.width * b.boundingBox.height)
        if areaA != areaB { return areaA < areaB }
        if a.boundingBox.minX != b.boundingBox.minX { return a.boundingBox.minX > b.boundingBox.minX }
        return a.boundingBox.minY > b.boundingBox.minY
    }!

    let vb = best.boundingBox
    // Convert Vision bottom-left normalized rect to canonical top-left normalized rect.
    var x0 = Double(vb.minX)
    var y0 = 1.0 - Double(vb.maxY)
    var w = Double(vb.width)
    var h = Double(vb.height)

    // Add 6% context padding on each side and clamp to [0, 1].
    let padX = 0.06 * w
    let padY = 0.06 * h
    let nx0 = max(0.0, x0 - padX)
    let ny0 = max(0.0, y0 - padY)
    let nx1 = min(1.0, x0 + w + padX)
    let ny1 = min(1.0, y0 + h + padY)
    x0 = nx0
    y0 = ny0
    w = max(0.0, nx1 - nx0)
    h = max(0.0, ny1 - ny0)

    let area = w * h
    // Skip degenerate or near-whole boxes (IoU with [0,0,1,1] == area).
    guard area >= 0.06, area <= 0.85 else {
        return nil
    }
    return RegionCandidate(kind: "salient", box: [x0, y0, w, h])
}

private func cropTopLeftNormalized(_ canonical: CGImage, box: [Double]) -> (CGImage, [Double])? {
    let imgW = canonical.width
    let imgH = canonical.height
    let x = max(0.0, min(1.0, box[0]))
    let y = max(0.0, min(1.0, box[1]))
    let w = max(0.0, min(1.0 - x, box[2]))
    let h = max(0.0, min(1.0 - y, box[3]))

    let px = max(0, min(imgW - 1, Int(floor(x * Double(imgW)))))
    let py = max(0, min(imgH - 1, Int(floor(y * Double(imgH)))))
    let pw = max(0, min(imgW - px, Int((w * Double(imgW)).rounded())))
    let ph = max(0, min(imgH - py, Int((h * Double(imgH)).rounded())))

    guard pw >= kMinRegionCropPixels, ph >= kMinRegionCropPixels else {
        return nil
    }
    // CGImage.cropping(to:) uses top-left pixel coordinates directly.
    let pixelRect = CGRect(x: px, y: py, width: pw, height: ph)
    guard let cropped = canonical.cropping(to: pixelRect) else {
        return nil
    }
    let snappedBox = [
        round6(Double(px) / Double(imgW)),
        round6(Double(py) / Double(imgH)),
        round6(Double(pw) / Double(imgW)),
        round6(Double(ph) / Double(imgH)),
    ]
    return (cropped, snappedBox)
}

// Generate the five additional views only for a shortlisted reference.
// Keep coordinates in the same upright image as saliency and RGB rasters.
// Overlap avoids cutting the center detail into four disconnected pieces.
private func detailBoxes(_ canonical: CGImage, guided: Bool) -> [RegionCandidate] {
    var whole = [0.0, 0.0, 1.0, 1.0]
    var extra: [RegionCandidate] = []
    var mask: Data?
    if guided {
        let hint = analyzeForegroundMask(canonical, computeMode: "auto")
        if hint["usableSingleSubject"] as? Bool == true, let box = hint["box"] as? [Double], box.count == 4 {
            if box[2]*box[3] < 0.85 && min(box[2], box[3]) >= 0.12 {
                whole = box
                extra.append(RegionCandidate(kind: "foreground", box: box))
            } else if let raw = hint["mask96"] as? String {
                mask = Data(base64Encoded: raw)
            }
        }
    }
    if extra.isEmpty, let candidate = detectSalientRegion(canonical) {
        let area = candidate.box[2] * candidate.box[3]
        if !guided || (area >= 0.06 && area <= 0.85) { extra.append(candidate) }
    }
    for dy in [0.0,0.4] {
        for dx in [0.0,0.4] {
            let x = whole[0] + whole[2] * dx, y = whole[1] + whole[3] * dy
            let w = whole[2] * 0.6, h = whole[3] * 0.6
            if let data = mask, data.count == kRasterSize * kRasterSize {
                let side = Double(kRasterSize)
                let cols = Int(floor(side*x))..<min(kRasterSize, Int(ceil(side*(x+w))))
                let rows = Int(floor(side*y))..<min(kRasterSize, Int(ceil(side*(y+h))))
                var sum = 0
                for row in rows {
                    for col in cols { sum += Int(data[row * kRasterSize + col]) }
                }
                if Double(sum) < 0.12 * 255.0 * Double(rows.count * cols.count) { continue }
            }
            let box = [x,y,w,h].map { round4($0) }
            extra.append(RegionCandidate(kind: "quadrant", box: box))
        }
    }
    return extra
}

private func encodeFeatures(_ canonical: CGImage, includeRegions: Bool, guided: Bool) throws -> [[String: Any]] {
    var features: [[String: Any]] = []
    let wholeVec = try extractUnitFeatureBase64(canonical)
    features.append([
        "box": [0, 0, 1, 1],
        "kind": "whole",
        "vector": wholeVec,
    ])

    guard includeRegions || guided else {
        return features
    }

    let candidates = detailBoxes(canonical, guided: guided)

    for cand in candidates {
        try autoreleasepool {
            guard let (cropImg, snappedBox) = cropTopLeftNormalized(canonical, box: cand.box) else {
                return
            }
            let vec = try extractUnitFeatureBase64(cropImg)
            features.append([
                "box": snappedBox,
                "kind": cand.kind,
                "vector": vec,
            ])
        }
    }
    return features
}

// MARK: - Optional Offline Foreground Instance Segmentation (macOS 14+ Vision)

private nonisolated(unsafe) var gPreferGpuFallback = ProcessInfo.processInfo.environment["BD_MASK_METAL"] == "1"

private struct FgInstanceStat {
    let id: Int
    let count: Int
    let minX: Int
    let minY: Int
    let maxX: Int
    let maxY: Int
}

private func round4(_ v: Double) -> Double {
    return (v * 10_000.0).rounded() / 10_000.0
}

private func fgUnsupportedPayload(status: String, reason: String, backend: String, note: String) -> [String: Any] {
    return [
        "ok": status != "vision_failed",
        "available": status != "unsupported_os",
        "version": kFgMaskVersion,
        "backend": backend,
        "status": status,
        "usableSingleSubject": false,
        "reason": reason,
        "maskSize": kRasterSize,
        "coordinateSpace": "top_left_normalized_scalefill",
        "mask96": NSNull(),
        "maskTarget": "none",
        "box": NSNull(),
        "coverage": 0.0,
        "softEdgeFraction": 0.0,
        "meanInteriorConfidence": 0.0,
        "holeFraction": 0.0,
        "holeCount": 0,
        "touchesBorder": [
            "left": false, "right": false, "top": false, "bottom": false,
            "edgeCount": 0, "borderPerimeterFraction": 0.0,
        ],
        "instanceCount": 0,
        "significantInstanceCount": 0,
        "spatialComponentCount": 0,
        "dominantAreaShare": 0.0,
        "instances": [],
        "epistemicNote": note,
    ]
}

private func analyzeForegroundMask(_ canonical: CGImage, computeMode: String) -> [String: Any] {
    return analyzeForegroundMaskWithBuffer(canonical, computeMode: computeMode).0
}

private func analyzeForegroundMaskWithBuffer(_ canonical: CGImage, computeMode: String) -> ([String: Any], CVPixelBuffer?) {
    guard #available(macOS 14.0, *) else {
        return (fgUnsupportedPayload(
            status: "unsupported_os",
            reason: "requires_macos_14_or_newer",
            backend: "none",
            note: "VNGenerateForegroundInstanceMaskRequest requires macOS 14.0+; fall back to explicit crop or manual isolation."
        ), nil)
    }

    let handler = VNImageRequestHandler(cgImage: canonical, orientation: .up, options: [:])
    var obs: VNInstanceMaskObservation? = nil
    var backendUsed = "ane_default"

    func runVision(forceGPU: Bool) throws -> VNInstanceMaskObservation? {
        let req = VNGenerateForegroundInstanceMaskRequest()
        if forceGPU {
            if let devs = (try? req.supportedComputeStageDevices)?[.main],
               let gpu = devs.first(where: { if case .gpu = $0 { return true }; return false }) {
                req.setComputeDevice(gpu, for: .main)
            }
        }
        try handler.perform([req])
        return req.results?.first
    }

    let wantGPU = (computeMode == "gpu") || gPreferGpuFallback
    do {
        if wantGPU {
            backendUsed = (computeMode == "gpu") ? "metal_gpu" : "metal_gpu_fallback"
            obs = try runVision(forceGPU: true)
        } else {
            backendUsed = "ane_default"
            obs = try runVision(forceGPU: false)
        }
    } catch {
        // Unsigned CLI binaries can intermittently fail ANECCompile; recover deterministically on Metal GPU once.
        if computeMode == "auto" {
            do {
                // A previous Metal success is a temporary preference. On
                // failure the default device still gets an independent try.
                backendUsed = wantGPU ? "ane_default" : "metal_gpu_fallback"
                obs = try runVision(forceGPU: !wantGPU)
                gPreferGpuFallback = !wantGPU
            } catch {
                return (fgUnsupportedPayload(
                    status: "vision_failed",
                    reason: "vision_foreground_request_failed",
                    backend: "failed",
                    note: "Apple Vision foreground mask inference failed on both default ANE and Metal GPU fallback; abstain rather than inventing a mask."
                ), nil)
            }
        } else {
            return (fgUnsupportedPayload(
                status: "vision_failed",
                reason: "vision_foreground_request_failed",
                backend: "failed",
                note: "Apple Vision foreground mask inference failed on Metal GPU; abstain rather than inventing a mask."
            ), nil)
        }
    }

    guard let observation = obs else {
        return (fgUnsupportedPayload(
            status: "no_foreground_detected",
            reason: "vision_returned_no_foreground_observation",
            backend: backendUsed,
            note: "No salient foreground subject detected; avoid assuming a foreground object on uniform textures or empty scenes."
        ), nil)
    }

    let allIds = observation.allInstances
    if allIds.isEmpty {
        return (fgUnsupportedPayload(
            status: "no_foreground_detected",
            reason: "zero_foreground_instances",
            backend: backendUsed,
            note: "Vision returned zero foreground instances; scene likely contains no isolated foreground object."
        ), nil)
    }

    // 1. Inspect discrete instanceMask for per-instance counts & tight top-left normalized bounds.
    let imBuf = observation.instanceMask
    let mw = CVPixelBufferGetWidth(imBuf)
    let mh = CVPixelBufferGetHeight(imBuf)
    guard mw > 0, mh > 0 else {
        return (fgUnsupportedPayload(
            status: "vision_failed",
            reason: "empty_instance_mask_buffer",
            backend: backendUsed,
            note: "Empty instance mask buffer returned by Vision."
        ), nil)
    }
    let mTotal = Double(mw * mh)
    var rawStats: [Int: (count: Int, minX: Int, minY: Int, maxX: Int, maxY: Int)] = [:]
    CVPixelBufferLockBaseAddress(imBuf, .readOnly)
    if let basePtr = CVPixelBufferGetBaseAddress(imBuf) {
        let bpr = CVPixelBufferGetBytesPerRow(imBuf)
        let bytes = basePtr.assumingMemoryBound(to: UInt8.self)
        for y in 0..<mh {
            let row = bytes.advanced(by: y * bpr)
            for x in 0..<mw {
                let id = Int(row[x])
                if id == 0 { continue }
                if var st = rawStats[id] {
                    st.count += 1
                    if x < st.minX { st.minX = x }
                    if x > st.maxX { st.maxX = x }
                    if y < st.minY { st.minY = y }
                    if y > st.maxY { st.maxY = y }
                    rawStats[id] = st
                } else {
                    rawStats[id] = (1, x, y, x, y)
                }
            }
        }
    }
    CVPixelBufferUnlockBaseAddress(imBuf, .readOnly)

    let allSorted: [FgInstanceStat] = rawStats
        .map { FgInstanceStat(id: $0.key, count: $0.value.count, minX: $0.value.minX, minY: $0.value.minY, maxX: $0.value.maxX, maxY: $0.value.maxY) }
        .sorted { a, b in
            if a.count != b.count { return a.count > b.count }
            return a.id < b.id
        }

    let sigInstances = allSorted.filter { Double($0.count) / mTotal >= 0.005 }
    guard let primaryInst = sigInstances.first else {
        return (fgUnsupportedPayload(
            status: "no_foreground_detected",
            reason: "all_instances_below_min_area_threshold",
            backend: backendUsed,
            note: "Foreground instances occupied <0.5% of frame; abstaining to avoid locking onto noise."
        ), nil)
    }

    let sigTotalPx = sigInstances.reduce(0) { $0 + $1.count }
    let visionDominantShare = Double(primaryInst.count) / Double(max(1, sigTotalPx))
    let visionMultiObject = sigInstances.count >= 2 && visionDominantShare < 0.78

    // Choose matte target: primary instance when clearly dominant, union when genuinely multi-object (never silently pick one!).
    let targetIds: IndexSet = visionMultiObject ? allIds : IndexSet(integer: primaryInst.id)
    let maskTarget = visionMultiObject ? "all_instances_union" : "primary_instance"

    // 2. Generate continuous float32 [0..1] soft matte at source image resolution (preserves holes & thin parts).
    guard let scaledBuf = try? observation.generateScaledMaskForImage(forInstances: targetIds, from: handler) else {
        return (fgUnsupportedPayload(
            status: "vision_failed",
            reason: "generate_scaled_mask_failed",
            backend: backendUsed,
            note: "Vision failed to render scaled continuous foreground matte."
        ), nil)
    }

    let sw = CVPixelBufferGetWidth(scaledBuf)
    let sh = CVPixelBufferGetHeight(scaledBuf)
    guard sw > 0, sh > 0 else {
        return (fgUnsupportedPayload(
            status: "vision_failed",
            reason: "empty_scaled_mask_buffer",
            backend: backendUsed,
            note: "Empty scaled foreground matte returned by Vision."
        ), nil)
    }

    // Area-average continuous [0..1] float matte into 96x96 uint8 (exact scaleFill UV match to rgb96; zero hole-filling).
    let M = kRasterSize
    var mask96 = [UInt8](repeating: 0, count: M * M)
    CVPixelBufferLockBaseAddress(scaledBuf, .readOnly)
    if let sPtr = CVPixelBufferGetBaseAddress(scaledBuf) {
        let sbpr = CVPixelBufferGetBytesPerRow(scaledBuf)
        for my in 0..<M {
            let y0 = (my * sh) / M
            let y1 = max(y0 + 1, min(sh, ((my + 1) * sh + M - 1) / M))
            for mx in 0..<M {
                let x0 = (mx * sw) / M
                let x1 = max(x0 + 1, min(sw, ((mx + 1) * sw + M - 1) / M))
                var acc = 0.0
                var cnt = 0
                for sy in y0..<y1 {
                    let row = sPtr.advanced(by: sy * sbpr).assumingMemoryBound(to: Float.self)
                    for sx in x0..<x1 {
                        let v = row[sx]
                        if v.isFinite {
                            acc += Double(max(0.0, min(1.0, v)))
                            cnt += 1
                        }
                    }
                }
                let mean = cnt > 0 ? (acc / Double(cnt)) : 0.0
                mask96[my * M + mx] = UInt8(max(0, min(255, Int((mean * 255.0).rounded()))))
            }
        }
    }
    CVPixelBufferUnlockBaseAddress(scaledBuf, .readOnly)

    // 3. Quantitative mask geometry: tight bbox, coverage, interior confidence, border clipping, holes, & 2D spatial components.
    var sumAlpha = 0.0
    var softPx = 0
    var supportPx = 0
    var supportAlphaSum = 0.0
    var minX = M
    var minY = M
    var maxX = -1
    var maxY = -1

    for y in 0..<M {
        let ro = y * M
        for x in 0..<M {
            let v = Int(mask96[ro + x])
            let a = Double(v) / 255.0
            sumAlpha += a
            if v >= 13 && v <= 242 { softPx += 1 }
            if v >= 32 {
                supportPx += 1
                supportAlphaSum += a
                if x < minX { minX = x }
                if x > maxX { maxX = x }
                if y < minY { minY = y }
                if y > maxY { maxY = y }
            }
        }
    }

    let n2 = Double(M * M)
    let coverage = sumAlpha / n2
    let softEdgeFraction = Double(softPx) / n2
    let meanInteriorConf = supportPx > 0 ? (supportAlphaSum / Double(supportPx)) : 0.0

    guard coverage >= 0.01, maxX >= minX, maxY >= minY else {
        return (fgUnsupportedPayload(
            status: "no_foreground_detected",
            reason: "continuous_matte_coverage_below_1pct",
            backend: backendUsed,
            note: "Continuous matte coverage fell below 1% of frame; abstaining."
        ), nil)
    }

    let bx = round4(Double(minX) / Double(M))
    let by = round4(Double(minY) / Double(M))
    let bw = round4(Double(maxX - minX + 1) / Double(M))
    let bh = round4(Double(maxY - minY + 1) / Double(M))
    let boxArea = bw * bh

    // Border contact check (crop-edge truncation guard) on alpha >= 0.25 (64); 2px catches tangent curved crops.
    var leftEdge = 0, rightEdge = 0, topEdge = 0, bottomEdge = 0
    for i in 0..<M {
        if mask96[i * M] >= 64 { leftEdge += 1 }
        if mask96[i * M + (M - 1)] >= 64 { rightEdge += 1 }
        if mask96[i] >= 64 { topEdge += 1 }
        if mask96[(M - 1) * M + i] >= 64 { bottomEdge += 1 }
    }
    let edgeMinPx = 2 // >= 2.1% of edge catches curved tangent crop-edge clipping without single-pixel noise
    let touchL = leftEdge >= edgeMinPx
    let touchR = rightEdge >= edgeMinPx
    let touchT = topEdge >= edgeMinPx
    let touchB = bottomEdge >= edgeMinPx
    let edgeCount = (touchL ? 1 : 0) + (touchR ? 1 : 0) + (touchT ? 1 : 0) + (touchB ? 1 : 0)
    let borderPerimFrac = Double(leftEdge + rightEdge + topEdge + bottomEdge) / Double(4 * M)

    // 2D 8-connected spatial component count on alpha >= 0.50 (catches multi-object even when Vision groups separate items under 1 ID).
    var compVis = [UInt8](repeating: 0, count: M * M)
    var q = [Int](repeating: 0, count: M * M)
    var compAreas: [Int] = []
    for start in 0..<(M * M) {
        if compVis[start] != 0 || mask96[start] < 128 { continue }
        var qh = 0, qt = 0
        compVis[start] = 1
        q[qt] = start; qt += 1
        while qh < qt {
            let cur = q[qh]; qh += 1
            let cx = cur % M
            let cy = cur / M
            for dy in -1...1 {
                let ny = cy + dy
                if ny < 0 || ny >= M { continue }
                for dx in -1...1 {
                    if dx == 0 && dy == 0 { continue }
                    let nx = cx + dx
                    if nx < 0 || nx >= M { continue }
                    let ni = ny * M + nx
                    if compVis[ni] == 0 && mask96[ni] >= 128 {
                        compVis[ni] = 1
                        q[qt] = ni; qt += 1
                    }
                }
            }
        }
        compAreas.append(qt)
    }
    compAreas.sort(by: >)
    let minCompPx = Int((0.01 * n2).rounded()) // >= 1.0% of frame (~92 px on 96x96)
    let sigComps = compAreas.filter { $0 >= minCompPx }
    let sigCompTotal = sigComps.reduce(0, +)
    let spatialDominantShare = sigComps.isEmpty ? 0.0 : Double(sigComps[0]) / Double(max(1, sigCompTotal))
    let spatialMultiObject = sigComps.count >= 2 && spatialDominantShare < 0.76

    // Enclosed open-hole preservation measurement (4-connected exterior background flood-fill on alpha < 0.25).
    var bgExt = [UInt8](repeating: 0, count: M * M)
    var bqh = 0, bqt = 0
    for x in 0..<M {
        if mask96[x] < 64 && bgExt[x] == 0 { bgExt[x] = 1; q[bqt] = x; bqt += 1 }
        let b = (M - 1) * M + x
        if mask96[b] < 64 && bgExt[b] == 0 { bgExt[b] = 1; q[bqt] = b; bqt += 1 }
    }
    for y in 1..<(M - 1) {
        let l = y * M
        if mask96[l] < 64 && bgExt[l] == 0 { bgExt[l] = 1; q[bqt] = l; bqt += 1 }
        let r = l + (M - 1)
        if mask96[r] < 64 && bgExt[r] == 0 { bgExt[r] = 1; q[bqt] = r; bqt += 1 }
    }
    while bqh < bqt {
        let cur = q[bqh]; bqh += 1
        let cx = cur % M
        let cy = cur / M
        if cx > 0 && bgExt[cur - 1] == 0 && mask96[cur - 1] < 64 { bgExt[cur - 1] = 1; q[bqt] = cur - 1; bqt += 1 }
        if cx + 1 < M && bgExt[cur + 1] == 0 && mask96[cur + 1] < 64 { bgExt[cur + 1] = 1; q[bqt] = cur + 1; bqt += 1 }
        if cy > 0 && bgExt[cur - M] == 0 && mask96[cur - M] < 64 { bgExt[cur - M] = 1; q[bqt] = cur - M; bqt += 1 }
        if cy + 1 < M && bgExt[cur + M] == 0 && mask96[cur + M] < 64 { bgExt[cur + M] = 1; q[bqt] = cur + M; bqt += 1 }
    }
    var holeVis = [UInt8](repeating: 0, count: M * M)
    var holePx = 0
    var holeCount = 0
    for i in 0..<(M * M) {
        if mask96[i] < 64 && bgExt[i] == 0 {
            holePx += 1
            if holeVis[i] == 0 {
                var hqh = 0, hqt = 0
                holeVis[i] = 1; q[hqt] = i; hqt += 1
                while hqh < hqt {
                    let cur = q[hqh]; hqh += 1
                    let cx = cur % M; let cy = cur / M
                    if cx > 0 && holeVis[cur - 1] == 0 && mask96[cur - 1] < 64 && bgExt[cur - 1] == 0 { holeVis[cur - 1] = 1; q[hqt] = cur - 1; hqt += 1 }
                    if cx + 1 < M && holeVis[cur + 1] == 0 && mask96[cur + 1] < 64 && bgExt[cur + 1] == 0 { holeVis[cur + 1] = 1; q[hqt] = cur + 1; hqt += 1 }
                    if cy > 0 && holeVis[cur - M] == 0 && mask96[cur - M] < 64 && bgExt[cur - M] == 0 { holeVis[cur - M] = 1; q[hqt] = cur - M; hqt += 1 }
                    if cy + 1 < M && holeVis[cur + M] == 0 && mask96[cur + M] < 64 && bgExt[cur + M] == 0 { holeVis[cur + M] = 1; q[hqt] = cur + M; hqt += 1 }
                }
                if hqt >= 4 { holeCount += 1 }
            }
        }
    }
    let holeFraction = Double(holePx) / Double(max(1, supportPx + holePx))

    // 4. Honest status & ambiguity classification (never assume a weak or ambiguous target).
    let status: String
    let usableSingleSubject: Bool
    let reason: String
    let epistemicNote: String
    let effectiveDominantShare = min(visionDominantShare, sigComps.isEmpty ? 0.0 : spatialDominantShare)

    if coverage > 0.88 || (edgeCount == 4 && coverage > 0.72) {
        status = "ambiguous_full_frame"
        usableSingleSubject = false
        reason = "foreground_covers_nearly_entire_frame"
        epistemicNote = "Foreground mask spans almost the full frame (consistent with empty texture, close-up wall/floor, or over-zoomed scene); abstain rather than treating the whole image as an isolated object."
    } else if visionMultiObject || spatialMultiObject {
        status = "ambiguous_multi_object"
        usableSingleSubject = false
        reason = visionMultiObject ? "multiple_vision_foreground_instances" : "multiple_disconnected_foreground_components"
        epistemicNote = "Multiple competing foreground subjects detected; do not silently pick one—surface bounding boxes and require user selection or tighter crop."
    } else if meanInteriorConf < 0.55 || boxArea < 0.015 || sigComps.isEmpty {
        status = "ambiguous_weak_or_fragmented"
        usableSingleSubject = false
        reason = meanInteriorConf < 0.55 ? "low_interior_matte_confidence" : "fragmented_or_tiny_foreground_support"
        epistemicNote = "Foreground confidence is too weak or fragmented to trust as a clean silhouette; abstain and request a clearer shot or explicit crop."
    } else if edgeCount >= 1 {
        status = "isolated_single_border_clipped"
        usableSingleSubject = true
        reason = "single_subject_clipped_by_frame_edge"
        epistemicNote = "Single subject isolated with genuine continuous matte (no holes filled), but touches \(edgeCount) frame edge(s); do not treat frame-clipped edges as true object boundaries."
    } else {
        status = "isolated_single"
        usableSingleSubject = true
        reason = "clear_single_foreground_subject"
        epistemicNote = "Single foreground subject isolated via continuous Apple Vision matte with genuine gaps preserved; 2D silhouette only (cannot infer occluded back geometry or true 3D thickness)."
    }

    let boundedInstances: [[String: Any]] = sigInstances.prefix(kMaxFgInstances).map { st in
        let ix = round4(Double(st.minX) / Double(mw))
        let iy = round4(Double(st.minY) / Double(mh))
        let iw = round4(Double(st.maxX - st.minX + 1) / Double(mw))
        let ih = round4(Double(st.maxY - st.minY + 1) / Double(mh))
        let icov = round4(Double(st.count) / mTotal)
        let ishare = round4(Double(st.count) / Double(max(1, sigTotalPx)))
        let itouch = (st.minX == 0 || st.minY == 0 || st.maxX >= mw - 1 || st.maxY >= mh - 1)
        return [
            "id": st.id,
            "box": [ix, iy, iw, ih],
            "coverage": icov,
            "areaShare": ishare,
            "touchesBorder": itouch,
        ]
    }

    return ([
        "ok": true,
        "available": true,
        "version": kFgMaskVersion,
        "backend": backendUsed,
        "status": status,
        "usableSingleSubject": usableSingleSubject,
        "reason": reason,
        "maskSize": M,
        "coordinateSpace": "top_left_normalized_scalefill",
        "mask96": Data(mask96).base64EncodedString(),
        "maskTarget": maskTarget,
        "box": [bx, by, bw, bh],
        "coverage": round4(coverage),
        "softEdgeFraction": round4(softEdgeFraction),
        "meanInteriorConfidence": round4(meanInteriorConf),
        "holeFraction": round4(holeFraction),
        "holeCount": holeCount,
        "touchesBorder": [
            "left": touchL,
            "right": touchR,
            "top": touchT,
            "bottom": touchB,
            "edgeCount": edgeCount,
            "borderPerimeterFraction": round4(borderPerimFrac),
        ],
        "instanceCount": allSorted.count,
        "significantInstanceCount": sigInstances.count,
        "spatialComponentCount": sigComps.count,
        "dominantAreaShare": round4(effectiveDominantShare),
        "instances": boundedInstances,
        "epistemicNote": epistemicNote,
    ], scaledBuf)
}

// MARK: - Opt-In Symmetric De-Cluttered Composition (Guarded Soft-Blur Square)

private let kCIContext: CIContext = CIContext(options: [
    .workingColorSpace: kSRGBColorSpace,
    .outputColorSpace: kSRGBColorSpace,
    .cacheIntermediates: false,
])

private func isUniformBorderBackground(_ canonical: CGImage, mask96Base64: String? = nil) -> Bool {
    let side = kRasterSize
    let bytesPerRow = side * 4
    var rgbx = [UInt8](repeating: 0, count: side * bytesPerRow)
    let ok: Bool = rgbx.withUnsafeMutableBytes { rawBuf -> Bool in
        guard let base = rawBuf.baseAddress,
              let ctx = CGContext(
                  data: base,
                  width: side,
                  height: side,
                  bitsPerComponent: 8,
                  bytesPerRow: bytesPerRow,
                  space: kSRGBColorSpace,
                  bitmapInfo: kRGBXBitmapInfo
              ) else {
            return false
        }
        let gray = CGColor(colorSpace: kSRGBColorSpace, components: [kNeutralGray, kNeutralGray, kNeutralGray, 1.0])!
        ctx.setFillColor(gray)
        let rect = CGRect(x: 0, y: 0, width: side, height: side)
        ctx.fill(rect)
        ctx.interpolationQuality = .high
        ctx.draw(canonical, in: rect)
        return true
    }
    guard ok else { return false }

    let maskBytes: [UInt8]? = mask96Base64.flatMap { Data(base64Encoded: $0) }.flatMap { $0.count == side * side ? [UInt8]($0) : nil }

    // 1-pixel outer border ring (380 samples), optionally excluding foreground-clipped border pixels.
    var borderIndices: [Int] = []
    borderIndices.reserveCapacity(4 * side - 4)
    for i in 0..<side {
        let candidates = (i > 0 && i < side - 1)
            ? [i, (side - 1) * side + i, i * side, i * side + (side - 1)]
            : [i, (side - 1) * side + i]
        for idx in candidates {
            if let mb = maskBytes, mb[idx] >= 64 { continue }
            borderIndices.append(idx)
        }
    }
    guard borderIndices.count >= 48 else { return false }

    var bins: [Int: [Int]] = [:]
    for idx in borderIndices {
        let o = idx * 4
        let key = ((Int(rgbx[o]) >> 5) << 6) | ((Int(rgbx[o + 1]) >> 5) << 3) | (Int(rgbx[o + 2]) >> 5)
        bins[key, default: []].append(idx)
    }
    // Equal-size modes must resolve identically across helper restarts.
    guard let bestCluster = bins.max(by: {
        $0.value.count == $1.value.count ? $0.key > $1.key : $0.value.count < $1.value.count
    })?.value, !bestCluster.isEmpty else {
        return false
    }

    func medianInt(_ xs: [Int]) -> Double {
        let s = xs.sorted()
        return Double(s[s.count >> 1])
    }
    let mr = medianInt(bestCluster.map { Int(rgbx[$0 * 4]) })
    let mg = medianInt(bestCluster.map { Int(rgbx[$0 * 4 + 1]) })
    let mb = medianInt(bestCluster.map { Int(rgbx[$0 * 4 + 2]) })

    var dists: [Double] = []
    dists.reserveCapacity(borderIndices.count)
    for idx in borderIndices {
        let o = idx * 4
        let dr = Double(rgbx[o]) - mr
        let dg = Double(rgbx[o + 1]) - mg
        let db = Double(rgbx[o + 2]) - mb
        dists.append(sqrt((dr * dr + dg * dg + db * db) / 3.0))
    }
    let sortedDists = dists.sorted()
    let mad = sortedDists[sortedDists.count >> 1]
    let p90 = sortedDists[min(sortedDists.count - 1, Int(Double(sortedDists.count) * 0.90))]
    let threshold = min(28.0, max(13.0, mad * 3.0 + 6.0))
    let supported = Double(sortedDists.filter { $0 <= threshold }.count) / Double(sortedDists.count)
    return supported >= 0.86 && p90 <= 28.0
}

// A modelling preview uses the same full-resolution foreground as the
// detector. Quantising the search descriptor into 96-pixel squares makes
// stair steps on a mesh. Keep a separate bit plane for projection only.
// Row-major, MSB first, normalised top-left coordinates, fixed 18 KiB.
private func modelSupport(_ buffer: CVPixelBuffer) -> String? {
    let width = CVPixelBufferGetWidth(buffer), height = CVPixelBufferGetHeight(buffer)
    guard width > 0, height > 0,
          CVPixelBufferGetPixelFormatType(buffer) == kCVPixelFormatType_OneComponent32Float,
          CVPixelBufferLockBaseAddress(buffer, .readOnly) == kCVReturnSuccess else { return nil }
    defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
    guard let base = CVPixelBufferGetBaseAddress(buffer) else { return nil }
    let stride = CVPixelBufferGetBytesPerRow(buffer)
    let side = 384
    var bits = [UInt8](repeating: 0, count: side * side / 8)
    for y in 0..<side {
        let y0 = height * y / side
        let y1 = max(y0 + 1, height * (y + 1) / side)
        for x in 0..<side {
            let x0 = width * x / side
            let x1 = max(x0 + 1, width * (x + 1) / side)
            var area: Float = 0
            for j in y0..<y1 {
                let row = base.advanced(by: j * stride).assumingMemoryBound(to: Float.self)
                for i in x0..<x1 where row[i].isFinite { area += min(1, max(0, row[i])) }
            }
            if area * 2 >= Float((x1 - x0) * (y1 - y0)) {
                bits[(y * side + x) >> 3] |= 0x80 >> (x & 7)
            }
        }
    }
    return Data(bits).base64EncodedString()
}

private func renderDeclutteredSquare(_ canonical: CGImage, maskBuf: CVPixelBuffer, box: [Double]) -> CGImage? {
    let w = canonical.width
    let h = canonical.height
    guard w >= kMinCompositionSubjectPx, h >= kMinCompositionSubjectPx else { return nil }

    let bx = max(0.0, min(1.0, box[0]))
    let by = max(0.0, min(1.0, box[1]))
    let bw = max(0.0, min(1.0 - bx, box[2]))
    let bh = max(0.0, min(1.0 - by, box[3]))
    let sw = bw * Double(w)
    let sh = bh * Double(h)
    guard min(sw, sh) >= Double(kMinCompositionSubjectPx) else { return nil }

    let origCI = CIImage(cgImage: canonical)
    let maskRawCI = CIImage(cvPixelBuffer: maskBuf)
    let mw = maskRawCI.extent.width
    let mh = maskRawCI.extent.height
    guard mw > 0, mh > 0 else { return nil }

    let sxScale = Double(w) / Double(mw)
    let syScale = Double(h) / Double(mh)
    let maskScaledCI = maskRawCI
        .transformed(by: CGAffineTransform(scaleX: sxScale, y: syScale))
        .cropped(to: CGRect(x: 0, y: 0, width: w, height: h))

    // Moderate soft-bokeh background defocus (never hallucinates artificial letterbox margins outside image bounds).
    let blurRadius = max(6.0, min(32.0, 0.025 * Double(min(w, h))))
    let blurredCI = origCI
        .clampedToExtent()
        .applyingFilter("CIGaussianBlur", parameters: [kCIInputRadiusKey: blurRadius])
        .cropped(to: CGRect(x: 0, y: 0, width: w, height: h))

    let blendedCI = origCI.applyingFilter("CIBlendWithMask", parameters: [
        kCIInputBackgroundImageKey: blurredCI,
        kCIInputMaskImageKey: maskScaledCI,
    ])

    // Aspect-preserving in-bounds square crop centered on subject (8% per-side context padding).
    // Strictly stays inside [0, w] x [0, h] — zero smeared edge-clamped letterbox bars!
    let padW = sw * 1.16
    let padH = sh * 1.16
    let minDim = Double(min(w, h))
    let cx = (bx + bw * 0.5) * Double(w)
    let cy = (by + bh * 0.5) * Double(h)

    let cropW: Double
    let cropH: Double
    if max(padW, padH) <= minDim {
        let side = max(Double(kMinCompositionSubjectPx), ceil(max(padW, padH)))
        cropW = side
        cropH = side
    } else {
        // Expand shorter axis toward square up to image bounds without synthesizing out-of-frame pixels.
        let targetSide = max(padW, padH)
        cropW = min(Double(w), max(padW, min(targetSide, Double(w))))
        cropH = min(Double(h), max(padH, min(targetSide, Double(h))))
    }

    let rx = max(0.0, min(Double(w) - cropW, cx - cropW * 0.5))
    let ry = max(0.0, min(Double(h) - cropH, cy - cropH * 0.5))

    // Convert top-left pixel rect [rx, ry, cropW, cropH] into CoreImage bottom-left coordinate space.
    let ciRect = CGRect(
        x: floor(rx),
        y: max(0.0, floor(Double(h) - (ry + cropH))),
        width: min(Double(w) - floor(rx), ceil(cropW)),
        height: min(Double(h) - max(0.0, floor(Double(h) - (ry + cropH))), ceil(cropH))
    )
    guard ciRect.width >= Double(kMinCompositionSubjectPx),
          ciRect.height >= Double(kMinCompositionSubjectPx),
          let rendered = kCIContext.createCGImage(blendedCI, from: ciRect) else {
        return nil
    }
    return try? renderOpaqueSRGB(rendered, targetWidth: rendered.width, targetHeight: rendered.height)
}

private func analyzeComposition(
    _ canonical: CGImage,
    computeMode: String,
    precomputedFg: ([String: Any], CVPixelBuffer?)?
) -> [String: Any] {
    guard #available(macOS 14.0, *) else {
        return ["state": "unavailable", "reason": "requires_macos_14_or_newer"]
    }

    // Fast uniform-backdrop guard (<0.1ms): leave clean studio shots unchanged before even invoking Vision FG.
    if isUniformBorderBackground(canonical) {
        return ["state": "unchanged", "reason": "uniform_background"]
    }

    let (fg, scaledBuf) = precomputedFg ?? analyzeForegroundMaskWithBuffer(canonical, computeMode: computeMode)
    let status = (fg["status"] as? String) ?? "vision_failed"
    if status == "unsupported_os" || status == "vision_failed" {
        return ["state": "unavailable", "reason": status]
    }
    guard fg["usableSingleSubject"] as? Bool == true,
          let box = fg["box"] as? [Double], box.count == 4,
          let maskBuf = scaledBuf else {
        return ["state": "unchanged", "reason": status]
    }

    // Secondary background uniformity check excluding foreground-clipped border pixels (catches wide studio objects).
    if let mask96 = fg["mask96"] as? String, isUniformBorderBackground(canonical, mask96Base64: mask96) {
        return ["state": "unchanged", "reason": "uniform_background"]
    }

    let bw = box[2]
    let bh = box[3]
    let boxArea = bw * bh
    let coverage = (fg["coverage"] as? Double) ?? 0.0
    let touches = fg["touchesBorder"] as? [String: Any]
    let edgeCount = (touches?["edgeCount"] as? Int) ?? 0

    // Only de-clutter when background actually occupies substantial area and subject isn't already a near-full-frame hero shot.
    if boxArea >= 0.65 || max(bw, bh) >= 0.86 {
        return ["state": "unchanged", "reason": "subject_fills_frame"]
    }
    if min(bw, bh) < 0.12 || coverage < 0.03 {
        return ["state": "unchanged", "reason": "subject_too_small"]
    }
    if edgeCount >= 2 {
        return ["state": "unchanged", "reason": "subject_border_clipped"]
    }

    guard let squareImg = renderDeclutteredSquare(canonical, maskBuf: maskBuf, box: box) else {
        return ["state": "unchanged", "reason": "subject_crop_too_small"]
    }
    guard let emb = try? extractUnitFeatureBase64(squareImg) else {
        return ["state": "unavailable", "reason": "composition_featureprint_failed"]
    }

    return [
        "state": "applied",
        "reason": "cluttered_single_subject",
        "box": box,
        "embedding": emb,
    ]
}

// MARK: - Request Execution

private func handleRequest(_ req: RequestSpec) -> [String: Any] {
    return autoreleasepool {
        do {
            let decoded = try loadCanonicalImage(fromPath: req.path)
            let features = try encodeFeatures(decoded.cgImage, includeRegions: req.regions, guided: req.detailRegions)
            var resp: [String: Any] = [
                "id": req.id,
                "ok": true,
                "model": kModelId,
                "space": kSpaceId,
                "dimensions": kExpectedDimensions,
                "width": decoded.uprightWidth,
                "height": decoded.uprightHeight,
                "features": features,
                "featureBackend": featureBackend.rawValue,
            ]
            if req.detailRegions { resp["detailRegions"] = "guided-v1" }
            if req.raster {
                resp["rgb96"] = try encodeRGBBase64(decoded.cgImage, size: kRasterSize)
            }
            if req.raster256 {
                resp["rgb256"] = try encodeRGBBase64(decoded.cgImage, size: 256)
            }
            if req.studyImage {
                // Redraw from upright sRGB pixels. Never forward original EXIF,
                // a source path, the camera serial number or GPS to a picker.
                resp["studyImage"] = try encodePreviewJpegBase64(decoded.cgImage, maxEdge: 1440, quality: 0.94)
            }
            if req.preview {
                resp["preview"] = try encodePreviewJpegBase64(decoded.cgImage)
            }
            var precomputedFg: ([String: Any], CVPixelBuffer?)? = nil
            if req.foreground {
                let res = analyzeForegroundMaskWithBuffer(decoded.cgImage, computeMode: req.fgCompute)
                precomputedFg = res
                resp["foreground"] = res.0
                if req.modelMask, res.0["status"] as? String == "isolated_single", let buffer = res.1 {
                    resp["support384"] = modelSupport(buffer)
                }
            }
            if req.composition {
                var result = analyzeComposition(decoded.cgImage, computeMode: req.fgCompute, precomputedFg: precomputedFg)
                result["version"] = kCompositionVersion
                resp["composition"] = result
            }
            return resp
        } catch let err as EncodeError {
            return [
                "id": req.id,
                "ok": false,
                "error": err.rawValue,
            ]
        } catch {
            return [
                "id": req.id,
                "ok": false,
                "error": EncodeError.visionFailed.rawValue,
            ]
        }
    }
}

// MARK: - Entry Point

signal(SIGPIPE, SIG_IGN)

if CommandLine.arguments.contains("--info") {
    let fgAvail: Bool
    if #available(macOS 14.0, *) { fgAvail = true } else { fgAvail = false }
    let info: [String: Any] = [
        "ok": true,
        "version": kToolVersion,
        "model": kModelId,
        "space": kSpaceId,
        "dimensions": kExpectedDimensions,
        "dtype": "float32le",
        "coordinateSpace": "top_left_normalized",
        "detailRegions": "guided-v1",
        "foreground": [
            "available": fgAvail,
            "version": kFgMaskVersion,
            "maskSize": kRasterSize,
            "dtype": "uint8",
            "coordinateSpace": "top_left_normalized_scalefill",
            "maxInstances": kMaxFgInstances,
            "computeModes": ["auto", "gpu"],
        ],
        "composition": [
            "available": fgAvail,
            "version": kCompositionVersion,
            "space": kSpaceId,
            "states": ["applied", "unchanged", "unavailable"],
        ],
        "limits": [
            "maxLineBytes": kMaxLineBytes,
            "maxFileBytes": kMaxFileBytes,
            "maxHeaderEdge": kMaxHeaderEdge,
            "maxHeaderPixels": kMaxHeaderPixels,
            "maxWorkingEdge": kMaxWorkingEdge,
            "maxRegions": 6,
            "rasterSize": kRasterSize,
            "detailSize": 256,
            "previewMaxEdge": kPreviewMaxEdge,
            "studyImageMaxEdge": 1440,
        ],
    ]
    _ = emitJSONLine(info)
    exit(0)
}

private let reader = BoundedStdinLineReader()
while true {
    switch reader.nextLine() {
    case .eof:
        exit(0)
    case .tooLarge:
        if !emitError(id: nil, code: .lineTooLarge) { exit(0) }
    case .line(let lineData):
        // Ignore completely empty/whitespace lines.
        if lineData.allSatisfy({ $0 == 0x20 || $0 == 0x09 || $0 == 0x0D }) {
            continue
        }
        switch parseRequest(lineData) {
        case .err(let reqId, let err):
            if !emitError(id: reqId, code: err) { exit(0) }
        case .ok(let spec):
            let response = handleRequest(spec)
            if !emitJSONLine(response) { exit(0) }
        }
    }
}
