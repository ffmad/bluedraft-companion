#!/usr/bin/env node
// Rebuild the checked-in preview only when its Rust source/ABI changes.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, renameSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
const companion = fileURLToPath(new URL("../", import.meta.url));
const cwd = path.resolve(process.argv[2] || path.resolve(companion, "../bluedraft"));
const cargoHome = process.env.CARGO_HOME || path.join(os.homedir(), ".cargo");
const rustupHome = process.env.RUSTUP_HOME || path.join(os.homedir(), ".rustup");
const existingFlags = process.env.CARGO_ENCODED_RUSTFLAGS
  ? process.env.CARGO_ENCODED_RUSTFLAGS.split("\x1f").filter(Boolean)
  : (process.env.RUSTFLAGS || "").split(/\s+/).filter(Boolean);
const remap = [
  `--remap-path-prefix=${cargoHome}=/cargo`,
  `--remap-path-prefix=${rustupHome}=/rustup`,
  `--remap-path-prefix=${cwd}=/bluedraft`,
  `--remap-path-prefix=${os.homedir()}=/home`,
];
const env = { ...process.env, CARGO_ENCODED_RUSTFLAGS: [...existingFlags, ...remap].join("\x1f") };
delete env.RUSTFLAGS;
const args = ["build","--release","--locked","--target","wasm32-unknown-unknown","-p","bluedraft-spatial","--example","capture_preview","--message-format=json-render-diagnostics"];
const lines = execFileSync("cargo",args,{cwd, env, encoding:"utf8",stdio:["ignore","pipe","inherit"],maxBuffer:8*1024*1024});
const artifact = lines.trim().split("\n").map(line=>JSON.parse(line)).find(o=>o.reason==="compiler-artifact" && o.target.name==="capture_preview");
const wasm = readFileSync(artifact.filenames.find(f=>f.endsWith(".wasm")));
const {exports:api} = new WebAssembly.Instance(new WebAssembly.Module(wasm));
if (!api.memory || !api.reserve_rgba || !api.solve || api.reserve_rgba(2048,1)) throw Error("Unexpected capture ABI");
const target = path.join(companion, "src/capture/preview.wasm");
writeFileSync(target+".tmp",wasm);
renameSync(target+".tmp",target);
console.log("Verified capture preview", wasm.length, "bytes");
