import { spawn } from 'node:child_process';
// Back-pressure is intentional. Only the frame being transferred is held
// by the driver, even when the video encoder lags the GPU.
export function movieEncoder(path, fps) {
  const ff = spawn(
    'ffmpeg',
    [
      '-nostdin',
      '-xerror',
      '-loglevel',
      'error',
      '-n',
      '-threads',
      '2',
      '-filter_threads',
      '2',
      '-f',
      'image2pipe',
      '-c:v',
      'png',
      '-framerate',
      String(fps),
      '-i',
      'pipe:0',
      '-an',
      '-vf',
      'scale=in_range=full:out_range=tv:out_color_matrix=bt709,format=yuv420p,setparams=range=tv:color_primaries=bt709:colorspace=bt709:color_trc=iec61966-2-1',
      '-c:v',
      'libx264',
      '-threads:v',
      '4',
      '-preset',
      'fast',
      '-crf',
      '16',
      '-colorspace',
      'bt709',
      '-color_trc',
      'iec61966-2-1',
      '-color_primaries',
      'bt709',
      '-movflags',
      '+faststart',
      path,
    ],
    { stdio: ['pipe', 'ignore', 'pipe'] },
  );
  let failure,
    done = false,
    errors = '';
  const closed = new Promise((resolve) => {
    ff.on('error', (e) => {
      failure = e;
    });
    ff.stdin.on('error', (e) => {
      failure ??= e;
    });
    ff.stderr.on('data', (b) => {
      errors = (errors + b.toString()).slice(-4096);
    });
    ff.on('close', (code) => {
      if (code !== 0) failure ??= Error('FFmpeg exit ' + code);
      done = true;
      resolve();
    });
  });
  function check() {
    if (failure) throw Error('Cannot encode clip. ' + failure.message + ' ' + errors);
  }
  return {
    async write(bytes) {
      check();
      if (done) throw Error('Encoder closed early');
      await new Promise((resolve, reject) =>
        ff.stdin.write(bytes, (e) => (e ? reject(failure ?? e) : resolve())),
      );
      check();
    },
    async end() {
      if (!done) ff.stdin.end();
      await closed;
      check();
    },
    abort() {
      if (!done) ff.kill();
    },
  };
}
