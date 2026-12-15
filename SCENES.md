# From a model to a movie

Open a finished model in Companion. Choose **View → Product film** to make an editable ten-second sequence, or press **Cmd/Ctrl + K** and type `product film`. On a portrait phone this shortcut makes a vertical movie. For a different format, open **Animate**, choose the format at the top, then **Motion → Product film**. The close-ups are composed for that frame.

Use **Export → Export MP4** for a playable movie. No sign-in or external rendering service is needed. A ten-second movie describes playback length. Export time depends on the model, graphics device and encoder.

## Look around

In **Model**, drag to turn. Scroll or pinch to zoom. To pan, choose the hand in **View** or drag with two fingers. Use **Fit** to recover a lost object. **Reset view** returns to the opening angle. The cube and the face buttons in **View** give standard angles.

- Click a part to see its controls. Double-click to frame it. **Parts** searches by name. **Focus** frames the selection. **Isolate** hides the rest until you restore it.
- When a part has a controllable joint, drag its handle. **Interact** is for operating the model itself. Press **Esc** to go back to navigating. **Motion** lists available movements, and **Play** runs the model’s demonstration when available.
- **View → Saved** remembers points of view on this revision. Use **Save current view** or **V**. Recall a thumbnail, or include several views in a tour and choose **Animate views**.
- **View → Animate this view** starts from the current angle. Selecting a moving part and choosing **Animate** builds a close-up around its motion. **Record a move** starts timing when movement starts. Turn, zoom or operate the part, then choose **Edit take**. This captures up to 15 seconds of control data. There is no camera, microphone or screen recording.
- **Cmd/Ctrl + K** searches actions and available parts. Try the name of an actual part, for example `animate platter` on a controller with a platter.

## Edit without losing a favorite version

**Animate** opens the take editor. The project name at the top opens **Takes**. Choose **Duplicate** to keep an alternative or **New take** for a fresh start. The direct film and recording shortcuts from Model start separate takes. In the editor, **Motion → Starting moves** changes the active take's shot sequence. Hover and move across a preview to inspect the motion. **Undo** restores the previous edit.

**Camera → Try an angle** or **E** lets you orbit and pan without writing to the take. Use the grid to compose. **Compare** puts the earlier framing on the left. Drag the divider to compare. Choose **Use view** on a shot, **Add shot** between shots or **Esc** to discard.

Moving the camera directly in the regular editor writes to the current shot. Between two shots it creates a new one. An edit is undoable in one step when you release the pointer.

### Make a sequence

1. Choose a thumbnail, or scrub the playhead. Position the camera and pose your objects. **Add shot** on an existing key adds two seconds of time. Between keys it captures the current pose.
2. Click the duration between thumbnails, or open **Timing**, to set arrival time, easing, camera turns or a cut. Drag thumbnails to reorder them. The same controls are available in **Timing**. Long recordings use the filmstrip by default.
3. In **Camera**, the top and front maps show where the camera is looking. Drag a camera or aim point, or adjust it with the arrow keys. **Fly through views** smooths travel through several views. **Steady camera** reduces shakes in a recorded path.
4. In **Lighting**, choose a look, change contact shading, or move the light. **Per shot** and **Light sweep** let it move during playback. To shift focus, increase **Depth of field** and use **Pick focus** on different surfaces at two shots.
5. Choose **Trim** and move the handles to restrict playback and export. **Reset trim** restores the full range. **Preview** hides the editor. The native fullscreen option requires browser permission.

### Direct an object

With the side panels closed, tap a surface in **Orbit**. **Focus** pushes the camera toward that point. **Track** keeps the exact surface point targeted across the take, including when a part rotates. Release tracking before panning freely. **Move part** targets the real editable joint where available. **Actions** opens the other object movements.

Use **Add object** to combine local models. **Objects → Place on surface** lets you put a model on a supported surface, such as a table. Turn on **Apply to all shots** to move its whole path. Use **Move**, **Lift**, **Rotate** or **Scale** to adjust by hand.

**Motion → Object actions** layers movement onto a take. Drag a colored bar to shift its timing or drag an end to change its duration. Mute a layer to compare. **Draw a path** lets you draw a stroke or tap waypoints from above or from the front. Adjust the points, preview the result, try **Smooth** or **Return trip**, and choose **Apply**. **Fit full motion** can widen the view to contain the motion. Check clearance visually. A sketched object path can pass through other objects.

### Walk a linked scene

Choose **Scenes** in the library. Filter by **Takes**, **Linked scenes** or **Models**. Search by name, project or aspect ratio. Open a linked scene to explore it at eye level. **Room film** looks for a continuous area of supported floor and clear camera moves. It needs geometry at the right physical scale. Review the generated shot sequence before export.

For a route of your own, choose **Walk**. Drag to look, tap the floor or a destination on the map, or use the thumbstick or **W A S D**. Check eye height and the movie frame. **Use view** adopts one angle. **Animate walk** applies the recorded route. The walk map approximates clearance from the current meshes. A narrow or disconnected path can be unavailable.

## Files and privacy

- Takes and saved views live in this browser's IndexedDB, tied to the Companion origin and the source revision. Another browser, a different hostname or clearing site data may make them unavailable. Use **Download scene JSON** for a backup before rebuilding or clearing storage.
- **Open scene JSON** needs the same source models and revisions. The file contains camera and motion data and references to local assets. It cannot recreate a missing model. Importing a take does not grant permission to run additional screen code. Use **Run local display** only for projects you trust.
- **MP4** is a silent H.264 movie at 30 fps. It uses local WebCodecs on a supported browser in a secure context such as localhost. The smaller resolution uses fewer resources. **PNG** saves the current frame. Neither includes editor controls.
- **Animated GLB** includes geometry, materials, baked motion and a camera. It carries a snapshot of a live display. Lighting, lens blur and changing display content are best viewed in the MP4. Some players ignore animated field of view via [KHR_animation_pointer](https://github.com/KhronosGroup/glTF/blob/main/extensions/2.0/Khronos/KHR_animation_pointer/README.md) or start with a different camera.
- Downloads stay on the device until you share them. A GLB carries the models, even if the project itself is private. Opening the editor or exporting a file does not publish the project.

## Keyboard shortcuts

| Where | Keys | Action |
| --- | --- | --- |
| Both | Cmd/Ctrl + K | Find an action |
| Model | F, Home, V | Fit, reset, save view |
| Editor | E, P, Space, L | Try an angle, preview, play or pause, loop |
| Editor | Left or right, Shift + left or right | Step one frame or ten |
| Editor | Up or down, Home or End | Previous or next shot, beginning or end |
| Editor | I, Delete | Add a shot, remove the current shot |
| Editor | 1, 2, 3, 4, 5 | Orbit, move, rotate, scale, lift |
| Editor | Cmd/Ctrl + Z, Cmd/Ctrl + Shift + Z | Undo, redo |

## Verify a local installation

With Companion running, use `pnpm verify:scenes --project <model-id>` from this repository. Supply `--port` if the local service is on a different port. Set `CHROME_EXE` for a nonstandard Chrome location.

The check opens a disposable Chrome profile. It goes from Model to Animate, edits shots, checks that rendering stops on the covered model and resumes on return, tests Undo and Redo, opens the path editor, checks the angle comparison in phone layouts, makes a product film, reads back the JSON, PNG, animated GLB and MP4, and reopens the take. It removes its own temporary files on exit. It complements the unit tests and visual review of the actual result.
