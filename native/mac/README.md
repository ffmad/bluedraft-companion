# Bluedraft for Mac

## Install the local preview

Requires Apple silicon and macOS 26 or later. Open the disk image, drag **Bluedraft** to **Applications**, then open the app. The local build is ad hoc signed. A downloaded copy may be blocked by Gatekeeper. Public distribution still needs Developer ID signing and notarization. An existing BlueDraft launcher is a separate app.

The disk image contains a ready-to-run application. Packaging builds the Vue workbench, bundles the Node server and its production dependencies, and includes BlueDraft Core, MCP, Baker, Brain and its native vision encoder, Sculta, Jolteon, BoneDry, Caulker, Hullyeah, the ECAD bridge, the Codex client and glTF validation. Launching the app starts a private loopback server and creates local data folders. It does not clone repositories, compile Rust or install packages. Your existing Brain, projects, provider credentials and AI model weights are outside the installer.

## Move a project to another computer

Open **Export → Editable project + model**. Select **Include reference photos** to include the original images. Check the contents before sharing. The archive can contain design instructions, materials, artwork and local project notes.

Use **Projects → Open .bdproject** on the other computer, then **Save project**. The finished preview is embedded data. Importing it runs the blueprint solver and leaves geometry and textures unchecked. The assembly tab shows the layout independently. Source edits invalidate the preview. Older source-only archives cannot reproduce missing rendered data. Re-export from the original finished project to include it. If the bundle exceeds 32 MiB of decoded files, download the source and GLB separately.

The electronics tools Bun, tsci and KiCad are optional separate installs. The app can discover them in the usual local executable folders.

## Start a project

Bluedraft uses the same Vue composer, model picker and local Node server in both the Mac app and the [local web app](http://127.0.0.1:4177/). The Mac installer bundles its own production build in a Swift window with WebKit. It starts a private copy of the server on a random loopback port and does not require the development server on 4177. The two processes share the saved app and model choice for your user account. The packaged app uses its own live folder. The web server keeps the project roots it was started with.

1. Describe an object or scene, or attach photos or a video. The app prepares up to four reference images locally. Check the previews and remove any you do not want to send. A video contributes sampled stills without audio.
2. Click **Build with** beside **Photos or videos**. Choose an app on the left, then search for a model and click its name. Bluedraft remembers the app and model together. Use **Refresh** after installing another client, changing accounts or adding a model.
3. For models with adjustable reasoning, click **Effort** beside the model or click the level on its row. Codex uses the effort configured on this Mac when supported, then the model default. Claude Code and Grok Build supply their supported levels for each model. Higher effort can take longer and cost more. Bluedraft remembers your choice without editing the client’s configuration.
4. Choose **Review & create** to set the detail, use, scale, movement and finish. For photos choose which subjects to keep, add captions or leave them blank. Choose which suggested Memory notes, reusable patterns and warnings to add. Only selected entries join the brief. Go back to edit without losing your inputs.
5. **Generate 3D** starts the selected workflow. **Generate now** skips the questions and uses the current defaults. The host saves the draft before sending. Both paths stop at the clay checkpoint.
6. In **Creation** check the provider, model and effort beside the running status. Examine the shape before choosing **Approve clay**, request an adjustment, or stop. A failed draft can be retried with a fresh confirmation. On completion use **Review** to inspect the result. A technical pass leaves visual approval open.

**Full studio** is selected initially. A review stage keeps its own conversation. Codex resumes the exact local CLI thread and saves local session history. Claude Code keeps one stream open. Antigravity and Grok Build each keep one ACP session. Direct Gemini carries message history in memory. Resuming after an approval or adjustment starts a new conversation with the current editable files and observations. No provider gets a general shell.

The shared tools include the bundled BlueDraft and Studio workflows, native schema and Sculta documentation, approved memory, local photo sampling, material calibration and recipe inspection. Photo measurements describe visible pixels including shadows and glare. The final WebGPU view uses saved project finish settings from `look.bdlook.json`. The review renders show baked materials, so inspect the interactive view before visual approval.

The chosen model can author free-form Sculta, parent and child blueprints, assemblies, editable materials and vector artwork. Bluedraft runs the local tools, feeds back compiler errors and rendered views, and waits for your clay review. Choose **Adjust** to send feedback, or **Approve clay** to lock the shape and continue to materials. Open **Agent observations** to read what the agent noticed. A technical success leaves visual approval to you.

For photo projects, a model with vision can inspect up to three part close-ups alongside the four-view sheet at each successful preview. The model chooses parts and angles. These views can still be occluded. Check the shape before approving clay. If your photo contains a print, the model can use a rectangular or elliptical crop as a decal. The exported model can therefore contain recognizable pixels from that photo. Review artwork before sharing. A crop preserves lighting from the photo and may distort details viewed at an angle.

Bluedraft saves material preset names, seeds, crop coordinates and source hashes in `studio.surfaces.json` alongside generated textures. The bundled material generator produces local albedo, normal and ORM maps. The material suggestions are inferred from the brief and do not establish the actual material. A standalone server without the helper can still use photos, vector artwork and Baker finishes.

A full run can make up to 12 model calls including shape and finish. Each adjustment or **Retry finish** starts a new allowance. If finishing pauses, you can retry it with the current clay while the local builder stays open. The provider receives the brief, selected Memory entries, captions, supported photo previews, editable project text, relevant bundled guidance and patterns, check results and rendered previews. On existing designs it can also receive the current source, your requested changes and review pins. Provider account charges and retention policies apply. The agent uses Bluedraft's project-scoped tools. It has no general terminal or access to the entire private Design Brain. Stop cancels the local run. Already submitted requests may consume your allowance.

Select **Quick study** for a single model call that returns a simple plan of up to 32 parts with basic hinge or slide movement. This is an explicit choice. A failed Full studio run never switches methods automatically. Photo dimensions are estimates unless you supply measurements. Both paths use strict build checks.

**Guided setup** opens the detailed intake. **Projects** returns to the library, with the full workbench and its existing tools. The app stores new designs under `~/.bluedraft/live`. Removing the application leaves local projects intact. Use the application menu to manage the Gemini key.

## Antigravity

On this Mac, choose **Build with → Antigravity** in the app or on [localhost](http://localhost:4177/?create=1). Bluedraft checks for `agy` in the user and Homebrew binary directories. If it is missing, click **Install agy**. This downloads the pinned Google client (about 100 MB), verifies SHA-512 and the Google LLC Developer ID signature, and installs it at `~/.local/bin/agy`. Both interfaces use that executable. This step requires no administrator access or shell profile changes. An existing file at that path is never replaced.

If prompted, select **Sign in to Antigravity**, finish Google's sign-in in your browser and return to Bluedraft. The [Google client](https://antigravity.google/docs/cli/acp/) handles credentials. The Gemini API connection is separate. **Refresh** reloads the models for the current account. Choose the level beside a model or use **Effort** in the composer. Fixed-effort models have no effort button.

Bluedraft asks [ACP](https://antigravity.google/docs/ide/extensions/acp/) for each model’s choices in a disposable profile. Browsing sends no brief or photos. **Generate 3D** sends the approved inputs above to Antigravity and may use your plan allowance. Video contributes still frames only. Bluedraft checks the actual session's model, effort and image capability again before sending. It passes no other project folders or MCP servers, requests sandboxing, denies tools and only accepts declarative source files through the normal build checks. Cancel stops the active turn. Provider-side retention follows Google's terms.

If a client cannot list models, check sign-in and [update the CLI](https://antigravity.google/docs/cli/reference/) before refreshing. Remote browsers cannot install software, sign in or run the host agent.

## Claude Code

Choose **Build with → Claude Code** in the Mac app or on [localhost](http://localhost:4177/?create=1). If the CLI is missing, **Install Claude Code** downloads the native executable from Anthropic for your Mac. Bluedraft checks the pinned [release checksum](https://code.claude.com/docs/en/setup) and Anthropic’s Developer ID signature before making the executable available at `~/.local/bin/claude`. It uses Claude Code’s normal version directory and keeps existing installations. The Mac installer does not bundle Claude Code. The Claude desktop app by itself is a separate installation.

Choose **Sign in to Claude Code** and complete the [Claude Code sign-in](https://code.claude.com/docs/en/cli-reference) in your browser. The unmodified CLI runs `claude auth login` and manages its own credentials. Bluedraft checks sign-in status and refreshes when you return. If your organization requires managed login, sign in through Claude Code and use **Refresh**. If an older native release is installed at the standard path, **Update Claude Code** asks Anthropic’s own installer to update it on this Mac. Bluedraft offers this only for the native launcher and checks the publisher and new binary. Updates require a separate click. Use the original package manager for other installations.

Choose the model or click its effort level. **Auto** leaves the level to the CLI. Other choices come from the installed client’s [live model list](https://code.claude.com/docs/en/agent-sdk/typescript) and may change with the client version or account. Browsing initializes the client without a user prompt. Bluedraft stores just the selected provider, model ID and effort and checks them again before sending a build. If an option disappears, select another one.

**Generate 3D** sends the approved inputs above to Claude Code and may use your allowance. The CLI receives these inputs in a temporary empty folder with tools and hooks disabled. Bluedraft accepts only the design files allowed by the build workflow. A host sign-in, installation or build cannot be started from a remote browser.

## Grok Build

On this Mac, open **Build with → Grok Build**. Click **Install Grok Build** if needed, then **Sign in to Grok Build**. The signed [unified CLI](https://docs.grok.com/build/whats-new) handles browser sign-in with `grok login --oauth`. Return to Bluedraft to select a model and its effort. Refresh after switching accounts.

Bluedraft detects the standard unified `agent-host` installation. Otherwise it can install a private copy of Grok Build 2.0.21 at `~/.local/share/bluedraft-companion/bin/grok`. It verifies the release checksum and xAI’s Apple signature before making it available. Your shell aliases, Cursor installation and Grok configuration stay in place.

Bluedraft uses [ACP](https://docs.grok.com/build/cli/headless-scripting) for model discovery, effort selection, reference images and cancellation. It starts a sandboxed client in an empty working directory with no inherited API key, no tools, no web search and no subagents. No brief or image is sent when browsing. **Generate 3D** sends the approved inputs to the provider and can use your allowance. Model availability and data retention depend on your account.

If you already use Cursor Agent or Grok CLI 1.x, **Earlier connections** inside Grok Build keeps those text-only clients accessible. Bluedraft preserves existing selections and never switches the account used for a build automatically. Choose a model in Grok Build to move to the unified client.

## Which apps appear?

The Mac app includes Codex. You can also use Antigravity, Claude Code and Grok Build. The picker checks the selected client on demand. Sign in to see available models. If a model cannot accept photos, the app keeps your previews attached while you choose another model.

**Gemini** uses a Google AI Studio key entered in the Mac dialog and saved in Keychain. The Gemini desktop app alone does not grant API access. Checking a model list may contact the provider for account or model metadata. Your prompt and reference images stay out of these checks. Provider permissions and charges depend on your account.

The standalone web server can use a separately configured `BLUEDRAFT_GEMINI_API_KEY`. It has no access to the app's Keychain entry. Use `localhost` or `127.0.0.1` on the computer hosting Bluedraft for model access. Remote LAN and Tailscale browsers can save a brief and references but cannot sign in, list host models or launch a build.

## Build and verify locally

Build the native material helper from the Baker checkout with `cargo build --locked --release --manifest-path tools/material/Cargo.toml`. Include `tools/material/target/release` on PATH for the web server and Mac packaging. For packaging alone you can also set `BD_MAC_BLUEDRAFT_MATERIAL` to the full executable path.

Run `pnpm build:mac` in the Bluedraft checkout on Apple silicon with the Swift command line tools, Node 24+, workspace dependencies, the linked Brain package, and local release builds of BlueDraft, its MCP server, Baker, Sculta, Jolteon and BoneDry. Install the standalone caulker-3d and hullyeah-3d WASM packages on the build machine as well. The build locates binaries on PATH and their license files relative to their release directories. It downloads pinned Codex and validator archives into the build cache and checks their SHA-512 digests. Set `BD_MAC_CACHE` to reuse an existing cache or `BD_MAC_OUT` to change the output directory.

The build writes the app and DMG under `release/mac`. It does not install over an existing app. Run `pnpm typecheck`, `pnpm test` and verify the disk image with `hdiutil verify`. Test a copy in an empty Applications directory with a fresh user data folder. Check first launch, provider connection, file import, selected model forwarding, progress, cancellation and reopening Projects. The desktop regression tests stop at a local provider stand-in. A live provider test is a separate action.

The app includes the pinned Brain starter library, its example blueprints and the offline reader. Packaging runs the staged Studio lookups and both the passing and failing static fit examples using the bundled CLI. Set `BD_MAC_BLUEDRAFT` and `BD_MAC_BLUEDRAFT_MCP` to matching release binaries if older installations come first on PATH. To check a finished app without launching its window, run `BD_MAC_APP=/path/to/Bluedraft.app node --test --test-name-pattern='pinned Brain' native/mac/tests/independence.mjs`.

## Distribution

The default DMG is a local test artifact. For an authorized distribution build set BD_MAC_IDENTITY to a Developer ID Application identity and BD_MAC_NOTARY_PROFILE to a configured Keychain profile. Running node native/mac/build.mjs --distribution sends the signed image to Apple for notarization and requires a stapled ticket and a successful assessment. Verify on a clean Mac before publishing.
