# Optional single-image shape estimates on Apple Silicon

Companion Capture runs the local Rust path by default. To try extra shape estimation, build BlueDraft with the matching `spatial shape-input` command and `spatial photo --shape-prior` option. Use the normal local depth model if available. No uploaded picture or API parameter can enable a helper.

From this directory, with Xcode, the Metal toolchain and the pinned Swift dependencies available, run

```sh
xcodebuild -scheme ShapeWorker -configuration Release -destination 'platform=macOS,arch=arm64' -derivedDataPath "$TMPDIR/bd-shape" build
export BLUEDRAFT_BIN=/absolute/path/to/bluedraft
export BLUEDRAFT_SHAPE_HELPER="$TMPDIR/bd-shape/Build/Products/Release/ShapeWorker"
export BLUEDRAFT_SHAPE_WEIGHTS=/absolute/path/to/triposr_swift_ready.safetensors
cd ../..
pnpm serve --host 127.0.0.1 --port 4189
```

Keep `mlx-swift_Cmlx.bundle` beside the executable. Use regular files owned by the current user or root, without group or world write access. The worker verifies the [converted weights](https://huggingface.co/signalNotNoise/triposr-mlx/resolve/76f3028746d0b5f39b6ba0205ede9e28835f106d/triposr_swift_ready.safetensors) against SHA-256 `83563625f39180f505a3ccb855e67b59b65989f6545015672465d7487c4bc2cb`. The dependencies and model need to be installed once. Inference runs offline. See [TripoSR](https://github.com/VAST-AI-Research/TripoSR) and [the Swift runtime](https://github.com/signalnotnoise/triposr-mlx-swift/tree/458d657912cfc2b7576cc4b18998837fd6214aba).

In Capture, use Object with one photo. A second photograph bypasses this estimator. Clear the two SHAPE variables and relaunch to disable it. Room and video reconstruction are unchanged.

- `scene.json → shape.status` is retained if a sufficiently supported rounded or planar solution skips inference, unavailable if the optional worker is missing or fails, or evaluated when the result reaches the solver.
- `photo.json → object.fit.shape_field` records applied or abstained, inferred provenance, estimated profile and available evidence. The solver can still preserve its structural solution after inference. Model output never certifies a measured dimension.
- Rust prepares an RGB8 512² cutout. The resident worker accepts one JSON path pair per line, replies ok, failed or storage, and emits transient BDV1 bytes. The header contains four ASCII magic bytes, grid dimension as u8 and 32 raw SHA-256 bytes of the RGB input. The remaining n³ unsigned densities are ordered x fastest, then y, then z. The model coordinates are (z,x,y) in the BlueDraft convention. Do not treat a matching input hash as proof of geometry quality.
- The field adjusts the extent along each viewing ray. The front silhouette, projected colour and texture work remain local. Underconstrained backs, multiple surfaces on one ray, occluded legs and open handles can still fail. Inspect an oblique or side view before reuse. Provide a real side image when possible.

