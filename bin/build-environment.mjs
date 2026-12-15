// Compile the same terrain kernel used by the native CLI. No wasm-bindgen runtime.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = resolve(root, process.env.BLUEDRAFT_ROOT || "../bluedraft");
const target = "wasm32-unknown-unknown";
const dir = resolve(repo, process.env.CARGO_TARGET_DIR || "target");
const cargoHome = process.env.CARGO_HOME || join(os.homedir(), ".cargo");
const rustupHome = process.env.RUSTUP_HOME || join(os.homedir(), ".rustup");
const existingFlags = process.env.CARGO_ENCODED_RUSTFLAGS
  ? process.env.CARGO_ENCODED_RUSTFLAGS.split("\x1f").filter(Boolean)
  : (process.env.RUSTFLAGS || "").split(/\s+/).filter(Boolean);
const remap = [
  `--remap-path-prefix=${cargoHome}=/cargo`,
  `--remap-path-prefix=${rustupHome}=/rustup`,
  `--remap-path-prefix=${repo}=/bluedraft`,
  `--remap-path-prefix=${os.homedir()}=/home`,
];
const env = { ...process.env, CARGO_ENCODED_RUSTFLAGS: [...existingFlags, ...remap].join("\x1f") };
delete env.RUSTFLAGS;
const run = spawnSync(
  "cargo",
  ["build", "--locked", "-p", "bluedraft-environment", "--target", target, "--release", "--target-dir", dir],
  { cwd: repo, env, stdio: "inherit" },
);
if (run.status !== 0) throw run.error || Error("Install the Rust target with rustup target add " + target);
const data = readFileSync(join(dir, target, "release/bluedraft_environment.wasm"));
if (!WebAssembly.validate(data)) throw Error("Invalid Wasm");
writeFileSync(join(root, "src/environment/kernel.wasm"), data);
console.log("Built terrain kernel", data.length, "bytes");
