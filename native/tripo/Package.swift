// swift-tools-version: 6.3
import PackageDescription

let package = Package(
    name: "ShapeWorker",
    platforms: [.macOS(.v14)],
    dependencies: [
        .package(url: "https://github.com/signalnotnoise/triposr-mlx-swift.git", revision: "458d657912cfc2b7576cc4b18998837fd6214aba"),
        .package(url: "https://github.com/ml-explore/mlx-swift", exact: "0.33.1"),
    ],
    targets: [
        .executableTarget(name: "ShapeWorker", dependencies: [
            .product(name: "TripoSRRuntime", package: "triposr-mlx-swift"),
            .product(name: "MLX", package: "mlx-swift")
        ])
    ]
)
