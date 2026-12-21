# Character motion

Open **Direct motion → Character** and choose an embedded, uncompressed GLB, up to 20 MB. Use a single neutral character with the head up (+Y), distinct protruding limbs and enough space between them. The front camera looks down the negative Z axis. An existing hierarchy is flattened at rest and previous clips stay in the source. Use the original workflow for rigged machines. This mode rejects previously skinned models, shape keys, mirrored transforms and non-triangle primitives.

**Build rig** works without a video. Orbit the result, turn on **Show skeleton** and save the GLB. To add a performance to this rig later, reopen that version in Recent takes. Use the unskinned original when starting a separate performance.

**Recover motion** takes a 0.5–8 second clip of that character. Use the first frame to show the rest pose. Keep feet, hands and the entire silhouette in view, with a clean border and a solid, contrasting background. Use a fixed, level camera with little perspective. For depth, add a second video from the right (+X) with the same start, duration and speed. Frame the views independently. A front view alone recovers in-plane rotation and translation and holds the original depth.

**Inspect lowest fit** pauses at the weakest silhouette agreement. Inspect deformations, hidden limbs and timing from several angles. Overlap is measured on the same frames used to drive the fit. It does not validate internal twist, anatomy, joint limits, ground contacts, facial motion or depth. The method assumes a consistent subject and stationary cameras. Camera motion can resemble body movement. Complex footage can produce an incorrect pose or be refused.

To change pacing, select one of four regions and use **−** or **+**. **Protect through** locks an opening section. **Apply timing** writes a new take with the same poses and total duration. Use **Previous** to go back. Save the take as a GLB with a skinned character and a single editable clip.

## Processing

The browser decodes short local clips to uniformly spaced JPEG samples. Host-side processing uses the matching Rust CLI and glTF validator on the host. It does not call a model provider. Input geometry, derived skeleton, motion, numerical evidence and the capture digest live in a local performance folder. Original video and sampled images are not required after fitting.

The CLI reads one JSON request from stdin. Run `bluedraft motion --model rest.glb --out new.glb` with an unused output path. Use `{"op":"organic_rig"}` for rigging or `{"op":"recover_motion","duration_s":3,"front":[...],"side":[...]}` for capture. Supply bare base64 JPEG or PNG samples without data URL prefixes. The app uses 13–145 frames, including both endpoints, with four equal intervals of samples. The right view is optional. `retime_capture` takes the SHA-256 of the prior output as `source_digest` and four lengths in 48 Hz ticks as `frames`. It preserves total duration. The app checks the protected clock and every previous pose before retaining the result.

The geometry solver sees world-space positions, triangle index data and opaque row identifiers. It never needs an animation from the model. The video solver sees decoded pixels, the newly bound skin and its skeleton. Neither uses character-specific mappings or learned weights.
