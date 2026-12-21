// Offline event suggestions from movie audio only. No microphone or network.
import Foundation
import SoundAnalysis
import AVFoundation

final class Listener: NSObject, SNResultsObserving {
    var windows = [[String: Any]]()
    var failed = false
    func request(_ request: SNRequest, didProduce result: SNResult) {
        guard let r = result as? SNClassificationResult else { return }
        let labels = r.classifications.prefix(3).filter { $0.confidence >= 0.12 }
        windows.append(["time": r.timeRange.start.seconds, "length": r.timeRange.duration.seconds,
                        "candidates": labels.map { ["name": $0.identifier, "confidence": $0.confidence] as [String:Any] }])
    }
    func request(_ request: SNRequest, didFailWithError error: Error) { failed = true }
    func requestDidComplete(_ request: SNRequest) {}
}
do {
    guard CommandLine.arguments.count == 2 else { exit(2) }
    let listener = Listener()
    let analyzer = try SNAudioFileAnalyzer(url: URL(fileURLWithPath: CommandLine.arguments[1]))
    let request = try SNClassifySoundRequest(classifierIdentifier: .version1)
    request.overlapFactor = 0.65
    try analyzer.add(request, withObserver: listener)
    analyzer.analyze()
    if listener.failed { exit(1) }
    FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: listener.windows))
} catch { exit(1) }
