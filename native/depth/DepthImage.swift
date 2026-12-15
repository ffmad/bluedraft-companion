import CoreGraphics
import Foundation
import ImageIO

enum DepthIOError: Error {
    case badImage, excessiveSize, badResult, invalidRequest
}

// Preserve the trained camera input. Cubic sampling runs on encoded bytes,
// including the 8-bit clamp between the two axes. A CG interpolation quality
// setting is not a reproducible resampling kernel across OS and GPU versions.
private struct CubicTaps {
    let starts: [Int]
    let offsets: [Int]
    let taps: [Int]
    static let bits = 22

    private static func cubic(_ t: Double) -> Double {
        let x = abs(t)
        if x < 1 { return (1.5 * x - 2.5) * x * x + 1 }
        if x < 2 { return ((-0.5 * x + 2.5) * x - 4) * x + 2 }
        return 0
    }

    init(input: Int, count: Int) {
        let spacing = Double(input) / Double(count)
        let scale = max(1, spacing)
        var starts = [Int](), offsets = [0], taps = [Int]()
        for k in 0..<count {
            let centre = (Double(k) + 0.5) * spacing
            let lo = max(0, Int(centre - 2 * scale + 0.5))
            let hi = min(input, Int(centre + 2 * scale + 0.5))
            var ww = [Double]()
            var sum = 0.0
            for j in lo..<hi {
                let w = Self.cubic((Double(j) + 0.5 - centre) / scale)
                ww.append(w)
                sum += w
            }
            starts.append(lo)
            for w in ww {
                taps.append(Int(((w / sum) * Double(1 << Self.bits)).rounded()))
            }
            offsets.append(taps.count)
        }
        self.starts = starts
        self.offsets = offsets
        self.taps = taps
    }

    @inline(__always)
    func pixel(_ src: [UInt8], _ base: Int, _ stride: Int, _ pos: Int) -> (UInt8, UInt8, UInt8) {
        var i = base + stride * starts[pos]
        var r = 1 << (Self.bits - 1), g = r, b = r
        for k in offsets[pos]..<offsets[pos + 1] {
            let w = taps[k]
            r += w * Int(src[i])
            g += w * Int(src[i + 1])
            b += w * Int(src[i + 2])
            i += stride
        }
        return (UInt8(clamping: r >> Self.bits), UInt8(clamping: g >> Self.bits), UInt8(clamping: b >> Self.bits))
    }
}

struct DepthImage {
    let width: Int
    let height: Int
    let channels: [Float]

    init(_ data: Data) throws {
        guard !data.isEmpty, data.count <= 24 * 1024 * 1024 else { throw DepthIOError.excessiveSize }
        let opts: [CFString: Any] = [kCGImageSourceShouldCache: false]
        guard let source = CGImageSourceCreateWithData(data as CFData, opts as CFDictionary),
              let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let w = (props[kCGImagePropertyPixelWidth] as? NSNumber)?.intValue,
              let h = (props[kCGImagePropertyPixelHeight] as? NSNumber)?.intValue,
              w > 0, h > 0, w <= 65535, h <= 65535, w <= 48_000_000 / h
        else { throw DepthIOError.badImage }

        let orientation = (props[kCGImagePropertyOrientation] as? NSNumber)?.intValue ?? 1
        let srcW = (5...8).contains(orientation) ? h : w
        let srcH = (5...8).contains(orientation) ? w : h
        let size = min(518.0 / Double(min(w,h)), 868.0 / Double(max(w,h)))
        func axis(_ n: Int) -> Int { max(1, Int((Double(n) * size / 14).rounded(.toNearestOrEven))) * 14 }
        let cols = axis(srcW), rows = axis(srcH)
        let image: CGImage?
        if orientation == 1 {
            image = CGImageSourceCreateImageAtIndex(source, 0, opts as CFDictionary)
        } else {
            let upright: [CFString: Any] = [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: max(w,h)
            ]
            image = CGImageSourceCreateThumbnailAtIndex(source, 0, upright as CFDictionary)
        }
        guard let image, image.width == srcW, image.height == srcH,
              let space = CGColorSpace(name: CGColorSpace.sRGB)
        else { throw DepthIOError.badImage }

        // Composite on neutral 110 grey before resizing. Drawing directly into
        // RGBX avoids keeping a second copy of a phone-size RGBA photo.
        var rgbx = [UInt8](repeating: 110, count: srcW * srcH * 4)
        try rgbx.withUnsafeMutableBytes { pixels in
            let layout = CGImageAlphaInfo.noneSkipLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue
            guard let ctx = CGContext(data: pixels.baseAddress, width: srcW, height: srcH,
                      bitsPerComponent: 8, bytesPerRow: srcW * 4, space: space, bitmapInfo: layout)
            else { throw DepthIOError.badImage }
            ctx.interpolationQuality = .none
            ctx.draw(image, in: CGRect(x: 0, y: 0, width: srcW, height: srcH))
        }
        let across = CubicTaps(input: srcW, count: cols)
        let down = CubicTaps(input: srcH, count: rows)
        var bands = [UInt8](repeating: 0, count: cols * srcH * 3)
        for y in 0..<srcH {
            for x in 0..<cols {
                let i = (y * cols + x) * 3
                let (r,g,b) = across.pixel(rgbx, y * srcW * 4, 4, x)
                bands[i] = r
                bands[i+1] = g
                bands[i+2] = b
            }
        }
        let count = cols * rows
        var planes = [Float](repeating: 0, count: 3 * count)
        for y in 0..<rows {
            for x in 0..<cols {
                let i = y * cols + x
                let (r,g,b) = down.pixel(bands, x * 3, cols * 3, y)
                planes[i]           = (Float(r) / 255 - 0.485) / 0.229
                planes[i + count]   = (Float(g) / 255 - 0.456) / 0.224
                planes[i + 2*count] = (Float(b) / 255 - 0.406) / 0.225
            }
        }
        width = cols
        height = rows
        channels = planes
    }
}

