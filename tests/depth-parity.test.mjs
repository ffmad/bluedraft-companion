// Exercise the optional local model without network access, cached captures
// or test media. Opt in with BLUEDRAFT_DEPTH_TEST_DIR=<local Small snapshot>.
import test from "node:test";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const snapshot = process.env.BLUEDRAFT_DEPTH_TEST_DIR;
test(
  "direct relative depth keeps the reference output and rejects other architectures",
  {
    skip: snapshot ? false : "Set BLUEDRAFT_DEPTH_TEST_DIR to run the offline parity check",
    timeout: 90_000,
  },
  async () => {
    const python = process.env.BLUEDRAFT_DEPTH_PYTHON;
    const script = fileURLToPath(new URL("../server/offline_depth.py", import.meta.url));
    const args = python
      ? []
      : [
          "run",
          "--offline",
          "--no-project",
          "--no-config",
          "--python",
          "3.12",
          "--with",
          "torch==2.15.0",
          "--with",
          "transformers==5.27.0",
          "--with",
          "pillow",
          "--with",
          "numpy",
          "python",
        ];
    await promisify(execFile)(
      python || "uv",
      [
        ...args,
        "-I",
        "-B",
        "-c",
        String.raw`
import json, os, runpy, sys, tempfile
from pathlib import Path
from PIL import Image, ImageDraw

script, root = sys.argv[1], Path(sys.argv[2])
m = runpy.run_path(script)
cfg = json.loads((root / "config.json").read_text())
validate = m["_validate_fast_config"]
assert validate(cfg)
for edit in ({"depth_estimation_type": "metric"}, {"auto_map": {"Depth": "bad"}},
             {"head_in_index": 2}, {"new_architecture_option": True},
             {"backbone_config": dict(cfg["backbone_config"], out_indices=[2,3,4,4])}):
    assert validate({**cfg, **edit}) is None
os.environ["BLUEDRAFT_DEPTH_DIRECT"] = "1"
assert m["_load_runner"](root, "cpu")[-1] == "direct"
with tempfile.TemporaryDirectory() as tmp:
    paths = []
    for i, (w, h) in enumerate([(240, 320), (300, 175)]):
        photo = Image.new("RGBA", (w,h), (40,52,97,255 if i else 0))
        d = ImageDraw.Draw(photo)
        d.ellipse((24,14,w-20,h-14), fill=(192,153,86))
        d.rectangle((69,25,w-51,h-42), fill=(144,70,24))
        paths.append(str(Path(tmp) / f"{i}.png"))
        photo.save(paths[-1])
    for mode in ["1", "0"]:
        os.environ["BLUEDRAFT_DEPTH_DIRECT"] = mode
        m["main"]([str(root)] + [x for f in paths for x in [f,f+"."+mode]])
    for f in paths:
        a = Path(f+".1").read_bytes()
        assert len(a) > 8 and a == Path(f+".0").read_bytes()
`,
        script,
        snapshot,
      ],
      {
        env: { ...process.env, UV_OFFLINE: "1", UV_PYTHON_DOWNLOADS: "never" },
        timeout: 85_000,
      },
    );
  },
);
