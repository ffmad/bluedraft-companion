import {
  AudioBufferSource,
  BufferTarget,
  CanvasSource,
  Mp4OutputFormat,
  Output,
  canEncodeAudio,
  canEncodeVideo,
} from "mediabunny";
import { FPS, type editFilm } from "./edit";
interface RenderRequest {
  frame: HTMLCanvasElement;
  render: (time: number, fps: number) => void;
  edit: Pick<ReturnType<typeof editFilm>, "duration" | "keys">;
  audio: AudioBuffer | null;
  signal: AbortSignal;
  progress: (p: number) => void;
}

/** Frame clock independent of display refresh, hidden controls and interaction.
 * No microphone, screen capture, file upload, MediaRecorder or remote service. */
export async function encodeFilm({ frame, render, audio, signal, progress, edit }: RenderRequest) {
  const { width, height } = frame;
  const bitrate = width * height > 1800000 ? 18_000_000 : 14_000_000;
  const mix = { numberOfChannels: 2, sampleRate: 48_000, bitrate: 192000 };
  const [avc, aac] = await Promise.all([
    canEncodeVideo("avc", { width, height, bitrate }),
    !audio || canEncodeAudio("aac", mix),
  ]);
  if (!avc)
    throw Error(
      "H.264 export is unavailable in this browser. Open Companion on localhost in a browser with video encoding.",
    );
  if (!aac) throw Error("AAC encoding is unavailable here. Turn off the soundtrack to save a silent MP4.");
  signal.throwIfAborted();
  const target = new BufferTarget();
  const output = new Output({ target, format: new Mp4OutputFormat({ fastStart: "in-memory" }) });
  const film = new CanvasSource(frame, { codec: "avc", bitrate, keyFrameInterval: 2, latencyMode: "quality" });
  const music = audio ? new AudioBufferSource({ codec: "aac", bitrate: mix.bitrate }) : null;
  output.addVideoTrack(film, { frameRate: FPS });
  if (music) output.addAudioTrack(music);
  const total = Math.round(edit.duration * FPS);
  const cuts = new Set(edit.keys.map((t) => Math.ceil(t * FPS - 1e-7)));
  const stop = () => {
    void output.cancel().catch(() => {});
  };
  signal.addEventListener("abort", stop, { once: true });
  try {
    await output.start();
    const picture = async () => {
      let last = performance.now();
      for (let i = 0; i < total; i++) {
        signal.throwIfAborted();
        render(i / FPS, FPS);
        await film.add(i / FPS, 1 / FPS, { keyFrame: cuts.has(i) });
        if (performance.now() - last > 81) {
          progress((i + 1) / total);
          await new Promise((resolve) => setTimeout(resolve, 0));
          last = performance.now();
        }
      }
      film.close();
    };
    const sound = async () => {
      if (!music || !audio) return;
      await music.add(audio);
      music.close();
    };
    await Promise.all([picture(), sound()]);
    signal.throwIfAborted();
    await output.finalize();
    signal.throwIfAborted();
    if (!target.buffer) throw Error("The encoder returned an empty film.");
    progress(1);
    return new Blob([target.buffer], { type: "video/mp4" });
  } catch (e) {
    await output.cancel().catch(() => {});
    throw e;
  } finally {
    signal.removeEventListener("abort", stop);
  }
}
