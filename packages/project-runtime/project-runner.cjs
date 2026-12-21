// Runtime shared by Companion and the isolated Studio worker. No project code
// runs here. The Rust project preview subcommand only consumes declarative data.
const { policy, provenance, requireTool, requireProject } = require("./compatibility.mjs");
const { execFileSync } = require("node:child_process");
const { projectLook, lookFile } = require("@bluedraft/brain/shaders.mjs");
function validLook(bytes) {
  if (bytes.length > 16384) return false;
  try { return !!projectLook(JSON.parse(new TextDecoder("utf-8", {fatal:true}).decode(bytes))); }
  catch { return false; }
}
function cliVersion(command = process.env.BLUEDRAFT_BIN || "bluedraft") {
  let output;
  try {
    output = execFileSync(command, ["--version"], {
      encoding: "utf8", stdio: "pipe", timeout: 3000, maxBuffer: 4096,
    }).trim();
  } catch (error) {
    throw Error("Cannot check " + command + " --version (" + (error.code || error.status || "failed") +
      "). Install bluedraft " + policy.cliRange + " or set BLUEDRAFT_BIN.");
  }
  return requireTool("bluedraft", /^bluedraft\s+(\S+)$/.exec(output)?.[1]);
}
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const { promisify } = require("node:util");
const execute = promisify(require("node:child_process").execFile);
const hash = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const limit = 48 * 1024 * 1024;
function check(ok, message) {
  if (!ok) throw Error(message);
}
function safe(name) {
  return (
    typeof name === "string" &&
    name.length <= 240 &&
    name.split("/").every((s) => /^[a-zA-Z0-9 _-][a-zA-Z0-9 _.-]*$/.test(s) && !/[. ]$/.test(s))
  );
}
function revision(root, files) {
  return hash(
    "bluedraft.project/1\n" + root + "\n" + files.map((f) => f.path + "\t" + f.sha256 + "\n").join(""),
  );
}
function validate(pkg) {
  check(
    pkg?.version === policy.projectFormat && pkg.format === "bluedraft.project" && safe(pkg.root) && pkg.root.endsWith(".bp.toml"),
    "Unsupported BlueDraft project",
  );
  requireProject(pkg);
  check(
    Object.keys(pkg).every((k) => ["version", "format", "engine", "minEngine", "files", "revision", "root"].includes(k)) &&
      Array.isArray(pkg.files) &&
      pkg.files.length <= 512,
    "Invalid project manifest",
  );
  let total = 0,
    previous = "";
  const names = new Set();
  for (const f of pkg.files) {
    check(
      Object.keys(f).every((k) => ["path", "sha256", "data"].includes(k)) &&
        safe(f.path) &&
        f.path > previous &&
        typeof f.data === "string" &&
        !names.has(f.path.toLowerCase()),
      "Duplicate or unsafe project path",
    );
    previous = f.path;
    names.add(f.path.toLowerCase());
    const bytes = Buffer.from(f.data, "base64");
    if (f.path === lookFile) check(validLook(bytes), "Invalid project look");
    total += bytes.length;
    check(
      total <= 32 * 1024 * 1024 && bytes.toString("base64") === f.data && f.sha256 === hash(bytes),
      "Source checksum or size mismatch",
    );
  }
  check(
    pkg.files.some((f) => f.path === pkg.root) && revision(pkg.root, pkg.files) === pkg.revision,
    "Project revision mismatch",
  );
  check(Buffer.byteLength(JSON.stringify(pkg)) <= limit, "Project too large");
  return pkg;
}
function applyChanges(pkg, edits, engine) {
  if (pkg) validate(pkg);
  const files = new Map((pkg?.files || []).map((f) => [f.path, f]));
  for (const [name, text] of Object.entries(edits || {})) {
    check(
      safe(name) &&
        typeof text === "string" &&
        ((name === lookFile && validLook(Buffer.from(text))) ||
          (name.endsWith(".bp.toml") && Buffer.byteLength(text) <= 2097152) ||
          (/^knowledge\/[a-zA-Z0-9_-]+\.md$/.test(name) && Buffer.byteLength(text) <= 65536)),
      "Expected a .bp.toml blueprint under 2 MiB or a knowledge note under 64 KiB or a valid project look",
    );
    files.set(name, { path: name, data: Buffer.from(text).toString("base64"), sha256: hash(text) });
  }
  // A finished GLB is evidence for exactly one source revision.
  if (pkg && Object.keys(edits || {}).some(key =>
      pkg.files.find(f=>f.path===key)?.sha256 !== files.get(key)?.sha256)) {
    for (const key of files.keys()) if (key.startsWith("presentation/finish-")) files.delete(key);
  }
  const root = pkg?.root || "main.bp.toml";
  const entries = Array.from(files.values()).sort((a, b) => (a.path < b.path ? -1 : 1));
  const digest = revision(root, entries);
  return validate({
    format: "bluedraft.project",
    version: policy.projectFormat,
    ...provenance(pkg, engine, digest !== pkg?.revision),
    root,
    revision: digest,
    files: entries,
  });
}
const execOpts = { timeout: 30000, killSignal: "SIGKILL", maxBuffer: 1024 * 1024 };
async function scratch(fn) {
  const dir = await fs.mkdtemp(path.join(process.env.BD_WORK_ROOT || os.tmpdir(), "bd-run-"));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
async function pack(spec, includes = []) {
  const engine = cliVersion();
  const rootDir = path.dirname(path.resolve(spec));
  return scratch(async (dir) => {
    const target = path.join(dir, "project.bdproject");
    let packed;
    const realRoot = await fs.realpath(rootDir).catch(() => rootDir);
    const realDir = await fs.realpath(dir).catch(() => dir);
    try {
      await execute(
        process.env.BLUEDRAFT_BIN || "bluedraft",
        ["project", "pack", spec, "--out", target, ...includes.flatMap((f) => ["--include", f])],
        execOpts,
      );
      packed = validate(JSON.parse(await fs.readFile(target, "utf8")));
    } catch (e) {
      const raw = String(e.stderr || e.message || "Could not pack project.").trim();
      const cleaned = raw
        .replace(/^Command failed:[^\n]*\n?/i, "")
        .replaceAll(realDir + path.sep, "")
        .replaceAll(dir + path.sep, "")
        .replaceAll(realDir, "[workspace]")
        .replaceAll(dir, "[workspace]")
        .replaceAll(realRoot + path.sep, "")
        .replaceAll(rootDir + path.sep, "")
        .replaceAll(realRoot, "[project]")
        .replaceAll(rootDir, "[project]")
        .trim();
      throw Error((cleaned || "Could not pack project.").slice(0, 600));
    }
    for (const f of packed.files) {
      const file = path.join(rootDir, f.path);
      const st = await fs.lstat(file).catch(() => null);
      if (!st?.isFile() || st.nlink !== 1 || (await fs.realpath(file)) !== path.join(realRoot, f.path)) {
        throw Error("Only local regular files can be packed.");
      }
    }
    requireProject(packed, engine);
    return packed;
  });
}
async function render(pkg, { cloud = false, image, detail = false } = {}) {
  validate(pkg);
  const isolated = cloud && image;
  const local = !cloud || (process.env.NODE_ENV !== "production" && process.env.BD_ALLOW_LOCAL_WORKER === "1");
  check(isolated || local, "A Studio worker image is required");
  let inputPackage = pkg;
  if (!isolated) {
    const engine = cliVersion();
    requireProject(pkg, engine);
    // The original v1 reader rejects unknown fields. Only omit this field in
    // its temporary input after checking the declared minimum ourselves.
    if (engine === "0.10.0" && pkg.minEngine !== undefined) {
      inputPackage = { ...pkg };
      delete inputPackage.minEngine;
    }
  }
  return scratch(async (dir) => {
    const input = path.join(dir, "project.bdproject");
    const out = path.join(dir, "result");
    await fs.writeFile(input, JSON.stringify(inputPackage), { mode: 0o600 });
    const args = ["project", "preview", "project.bdproject", "--out", "result"];
    if (detail) {
      check(cloud && image, "Detailed builds require an isolated worker with Sculta");
      args.push("--detail");
    }
    try {
      if (cloud && image) {
        check(/^(?:[\w./:-]+@)?sha256:[a-f0-9]{64}$/.test(image), "Runner requires a digest-pinned image");
        const name = "bd-" + crypto.randomUUID();
        try {
          await execute(
            "docker",
            [
              "run",
              "--rm",
              "--name",
              name,
              "--pull=never",
              "--network=none",
              "--read-only",
              "--cap-drop=ALL",
              "--security-opt=no-new-privileges",
              "--memory=512m",
              "--cpus=2",
              "--pids-limit=32",
              "--user",
              process.getuid() + ":" + process.getgid(),
              "--tmpfs",
              "/tmp:rw,nosuid,nodev,size=64m",
              "--mount",
              "type=bind,src=" + dir + ",dst=/job",
              "-w",
              "/job",
              image,
              ...args,
            ],
            { ...execOpts, timeout: detail ? 90000 : 30000 },
          );
        } catch (error) {
          if (error.killed) await execute("docker", ["rm", "-f", name], { timeout: 5000 }).catch(() => {});
          throw error;
        }
      } else {
        await execute(process.env.BLUEDRAFT_BIN || "bluedraft", args, {
          ...execOpts,
          cwd: dir,
          env: { PATH: process.env.PATH, TMPDIR: dir, HOME: dir },
        });
      }
    } catch (e) {
      throw Error((e.stderr || e.message || "Build failed").replaceAll(dir, "[workspace]").slice(0, 1200));
    }
    check((await fs.lstat(out)).isDirectory(), "Invalid worker output directory");
    const manifest = path.join(out, "build.json");
    const meta = await fs.lstat(manifest);
    check(meta.isFile() && meta.size < 4 * 1024 * 1024, "Invalid worker manifest");
    const report = JSON.parse(await fs.readFile(manifest, "utf8"));
    check(typeof report.engine === "string", "Missing worker engine version");
    requireProject(pkg, report.engine);
    check(report.revision === pkg.revision, "Worker returned a stale revision");
    const result = { report };
    const artifacts = [
      ["blueprint", "blueprint.json"],
      ["model", "model.glb"],
      ["svg", "blueprint_2d.svg"],
    ];
    if (detail) artifacts.push(["geo", "verify_geo.json"]);
    for (const [slot, key] of artifacts) {
      const filename = path.join(out, key);
      const meta = await fs.lstat(filename);
      check(meta.isFile() && meta.size <= 32 * 1024 * 1024, "Invalid worker output");
      const data = await fs.readFile(filename);
      check(hash(data) === report.checksums[key], "Output mismatch");
      result[slot] =
        slot === "model" ? data.toString("base64") : slot === "svg" ? data.toString("utf8") : JSON.parse(data);
    }
    return result;
  });
}
module.exports = { revision, cliVersion, validate, applyChanges, pack, render, hash };
