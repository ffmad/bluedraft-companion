import Foundation
import Darwin
import CryptoKit
import Metal
import MLX
import TripoSRRuntime

// One trusted offline worker. Frame a fixed RGB cutout with the digest of
// exactly the image the model saw. No file paths in the returned prior.
enum Failure: Error { case badInput, badOutput, missingGPU, badWeights }

func now() -> Double { ProcessInfo.processInfo.systemUptime * 1000 }

func positions(_ n: Int) -> [MLXArray] {
    var result: [MLXArray] = []
    var batch: [Float] = []
    batch.reserveCapacity(3 * 32768)
    let step = 1.74 / Float(n)
    for i in 0..<(n*n*n) {
        let x = (Float(i % n) + 0.5) * step - 0.87
        let y = (Float(i / n % n) + 0.5) * step - 0.87
        let z = (Float(i / (n*n)) + 0.5) * step - 0.87
        batch.append(contentsOf: [z, x, y])
        if batch.count == 3 * 32768 || i == n*n*n - 1 {
            result.append(MLXArray(batch, [1,batch.count / 3,3]))
            batch.removeAll(keepingCapacity: true)
        }
    }
    return result
}

func run() throws {
    guard CommandLine.arguments.count == 2, let gpu = MTLCreateSystemDefaultDevice() else { throw Failure.missingGPU }
    // The upstream runtime logs block progress on stdout. Reserve the
    // original pipe exclusively for framed replies before loading it.
    let fd = dup(STDOUT_FILENO)
    guard fd >= 0, dup2(STDERR_FILENO, STDOUT_FILENO) >= 0 else { throw Failure.badOutput }
    let pipe = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
    func reply(_ status: String) { pipe.write(Data((status+"\n").utf8)) }
    let start = now()
    let file = URL(fileURLWithPath: CommandLine.arguments[1])
    let data = try Data(contentsOf: file, options: .mappedIfSafe)
    let hash = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    guard hash == "83563625f39180f505a3ccb855e67b59b65989f6545015672465d7487c4bc2cb" else { throw Failure.badWeights }
    Memory.cacheLimit = 256 * 1024 * 1024
    let model = TripoSRModel()
    try model.loadWeights(from: file)
    MLX.eval(model.parameters())
    let n = 64
    let grid = positions(n)
    func log(_ s: String) { FileHandle.standardError.write(Data((s+"\n").utf8)) }
    log("gpu=\(gpu.name) load_ms=\(now()-start)")
    while let line = readLine() {
        do {
            let pairs = try JSONDecoder().decode([[String]].self, from: Data(line.utf8))
            guard pairs.count == 1, let pair = pairs.first, pair.count == 2 else { throw Failure.badInput }
            let input = try Data(contentsOf: URL(fileURLWithPath: pair[0]))
            guard input.count == 512*512*3 else { throw Failure.badInput }
            let t0 = now()
            let image = MLXArray([UInt8](input), [1,512,512,3]).asType(Float.self) / 255.0
            let features = model.forwardTriplanes(image: image)
            MLX.eval(features)
            let t1 = now()
            var blob = Data("BDV1".utf8)
            blob.append(UInt8(n))
            blob.append(contentsOf: SHA256.hash(data: input))
            for points in grid {
                let field = model.evaluate(triplanes: features, positions: points).density
                let values = field.asArray(Float.self)
                guard values.allSatisfy({$0.isFinite && $0 >= 0}) else { throw Failure.badOutput }
                blob.append(contentsOf: values.map { UInt8(min(255, $0.rounded())) })
            }
            guard blob.count == 37 + n*n*n else { throw Failure.badOutput }
            try blob.write(to: URL(fileURLWithPath: pair[1]), options: .withoutOverwriting)
            log("inference_ms=\(t1-t0) sample_ms=\(now()-t1)")
            reply("ok")
        } catch {
            log(String(describing: error))
            reply((error as NSError).code == NSFileWriteOutOfSpaceError ? "storage" : "failed")
        }
    }
}
try run()
