#!/usr/bin/env node
/**
 * BlueDraft Agnostic Headless ECAD Runner (`bluedraft-ecad`)
 *
 * Bridges BlueDraft's pure-Rust MCAD->ECAD contract (`pcb_constraints.json`) with
 * code-first declarative ECAD (`tscircuit` / `tsci`) and optional factory ERC/DRC
 * verification (`kicad-cli`).
 *
 * Usage:
 *   bluedraft-ecad \
 *     --constraints pcb_constraints.json \
 *     --board main_pcb \
 *     --source ecad/main_pcb.tsx \
 *     --out-dir ecad/main_pcb \
 *     --report ecad_report.json \
 *     [--strict]
 */

import { execFile, execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

function parseArgs(argv) {
  const out = { strict: false };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--strict") out.strict = true;
    else if (a === "--constraints") out.constraints = argv[++i];
    else if (a === "--board") out.board = argv[++i];
    else if (a === "--source") out.source = argv[++i];
    else if (a === "--out-dir") out.outDir = argv[++i];
    else if (a === "--report") out.report = argv[++i];
    else if (a === "--help" || a === "-h") out.help = true;
  }
  return out;
}

function findBin(name, extraCandidates = []) {
  const home = process.env.HOME || "";
  const searchDirs = [
    path.join(home, ".local/bin"),
    path.join(home, ".bun/bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    ...(process.env.PATH || "").split(path.delimiter),
  ].filter(Boolean);
  for (const cand of extraCandidates) {
    try {
      fs.accessSync(cand, fs.constants.X_OK);
      return cand;
    } catch {}
  }
  for (const dir of [...new Set(searchDirs)]) {
    const cand = path.join(dir, name);
    try {
      fs.accessSync(cand, fs.constants.X_OK);
      return cand;
    } catch {}
  }
  return null;
}

async function runCmdAsync(bin, args, opts = {}) {
  const env = {
    ...process.env,
    PATH: [
      path.join(process.env.HOME || "", ".local/bin"),
      path.join(process.env.HOME || "", ".bun/bin"),
      "/opt/homebrew/bin",
      "/usr/local/bin",
      process.env.PATH || "",
    ].join(path.delimiter),
  };
  try {
    const { stdout, stderr } = await execFileAsync(bin, args, {
      cwd: opts.cwd,
      env,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      timeout: opts.timeoutMs || 180_000,
    });
    return { ok: true, code: 0, stdout: stdout || "", stderr: stderr || "" };
  } catch (err) {
    return {
      ok: false,
      code: typeof err.code === "number" ? err.code : 1,
      stdout: (err.stdout || "").toString(),
      stderr: (err.stderr || err.message || "").toString(),
    };
  }
}

function runCmd(bin, args, opts = {}) {
  const env = {
    ...process.env,
    PATH: [
      path.join(process.env.HOME || "", ".local/bin"),
      path.join(process.env.HOME || "", ".bun/bin"),
      "/opt/homebrew/bin",
      "/usr/local/bin",
      process.env.PATH || "",
    ].join(path.delimiter),
  };
  try {
    const stdout = execFileSync(bin, args, {
      cwd: opts.cwd,
      env,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
      timeout: opts.timeoutMs || 180_000,
    });
    return { ok: true, code: 0, stdout, stderr: "" };
  } catch (err) {
    return {
      ok: false,
      code: typeof err.status === "number" ? err.status : 1,
      stdout: (err.stdout || "").toString(),
      stderr: (err.stderr || err.message || "").toString(),
    };
  }
}

/**
 * Convert a 3x3 right-handed rotation matrix (columns c0, c1, c2) to a unit glTF quaternion [x, y, z, w].
 */
function mat3ColsToQuat(c0, c1, c2) {
  const m00 = c0[0], m01 = c1[0], m02 = c2[0];
  const m10 = c0[1], m11 = c1[1], m12 = c2[1];
  const m20 = c0[2], m21 = c1[2], m22 = c2[2];
  const tr = m00 + m11 + m22;
  let qx, qy, qz, qw;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1.0) * 2.0;
    qw = 0.25 * s;
    qx = (m21 - m12) / s;
    qy = (m02 - m20) / s;
    qz = (m10 - m01) / s;
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1.0 + m00 - m11 - m22) * 2.0;
    qw = (m21 - m12) / s;
    qx = 0.25 * s;
    qy = (m01 + m10) / s;
    qz = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = Math.sqrt(1.0 + m11 - m00 - m22) * 2.0;
    qw = (m02 - m20) / s;
    qx = (m01 + m10) / s;
    qy = 0.25 * s;
    qz = (m12 + m21) / s;
  } else {
    const s = Math.sqrt(1.0 + m22 - m00 - m11) * 2.0;
    qw = (m10 - m01) / s;
    qx = (m02 + m20) / s;
    qy = (m12 + m21) / s;
    qz = 0.25 * s;
  }
  const len = Math.hypot(qx, qy, qz, qw) || 1;
  return [qx / len, qy / len, qz / len, qw / len];
}

function norm3(v) {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

function cross3(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function readGlb(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.length < 20 || buf.toString("ascii", 0, 4) !== "glTF") {
    throw new Error(`Invalid GLB: ${filePath}`);
  }
  const jsonLen = buf.readUInt32LE(12);
  const gltf = JSON.parse(buf.subarray(20, 20 + jsonLen).toString("utf8"));
  const binOff = 20 + jsonLen;
  let bin = Buffer.alloc(0);
  if (binOff + 8 <= buf.length && buf.toString("ascii", binOff + 4, binOff + 8) === "BIN\0") {
    const binLen = buf.readUInt32LE(binOff);
    bin = Buffer.from(buf.subarray(binOff + 8, Math.min(buf.length, binOff + 8 + binLen)));
  }
  return { gltf, bin };
}

function writeGlb(filePath, gltf, bin) {
  let jsonBuf = Buffer.from(JSON.stringify(gltf), "utf8");
  const jsonPad = (4 - (jsonBuf.length % 4)) % 4;
  if (jsonPad) jsonBuf = Buffer.concat([jsonBuf, Buffer.alloc(jsonPad, 0x20)]);
  let binBuf = bin;
  const binPad = (4 - (binBuf.length % 4)) % 4;
  if (binPad) binBuf = Buffer.concat([binBuf, Buffer.alloc(binPad, 0x00)]);
  if (gltf.buffers?.[0]) gltf.buffers[0].byteLength = binBuf.length;

  const totalLen = 12 + 8 + jsonBuf.length + 8 + binBuf.length;
  const header = Buffer.alloc(12);
  header.write("glTF", 0, 4, "ascii");
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(totalLen, 8);

  const jh = Buffer.alloc(8);
  jh.writeUInt32LE(jsonBuf.length, 0);
  jh.write("JSON", 4, 4, "ascii");

  const bh = Buffer.alloc(8);
  bh.writeUInt32LE(binBuf.length, 0);
  bh.write("BIN\0", 4, 4, "ascii");

  fs.writeFileSync(filePath, Buffer.concat([header, jh, jsonBuf, bh, binBuf]));
}

/**
 * Normalize a tscircuit `circuit-json-to-gltf` GLB (millimeters, local convention:
 * glb_x = -pcbX, glb_y = +boardNormal, glb_z = +pcbY) into BlueDraft world meters
 * aligned to the board's exact `pcb_constraints.json` `[u_axis_world, v_axis_world, normal_world, world_center_mm]`.
 */
function normalizeBoardGlb(inGlbPath, outWorldGlbPath, outPreviewGlbPath, boardConstraint, boardId) {
  const { gltf, bin } = readGlb(inGlbPath);

  // Tag every node & material so PBR baker skips ECAD nodes and verify-tex recognizes ECAD packages cleanly
  for (const m of gltf.materials || []) {
    if (!m.name) m.name = "ECAD_mat";
    else if (!m.name.startsWith("ECAD_")) m.name = `ECAD_${m.name}`;
    m.extras = { ...(m.extras || {}), bluedraft_ecad: true, board_id: boardId };
  }
  for (const nd of gltf.nodes || []) {
    nd.extras = { ...(nd.extras || {}), bluedraft_ecad: true, board_id: boardId };
  }

  // Write clean standalone centered preview GLB (in meters, flat horizontal)
  const prevGltf = structuredClone(gltf);
  const prevSceneIdx = prevGltf.scene ?? 0;
  const prevRoots = prevGltf.scenes?.[prevSceneIdx]?.nodes || [];
  const prevWrapIdx = (prevGltf.nodes = prevGltf.nodes || []).length;
  prevGltf.nodes.push({
    name: `${boardId}_preview`,
    scale: [0.001, 0.001, 0.001],
    children: prevRoots,
    extras: { bluedraft_ecad: true, board_id: boardId },
  });
  if (prevGltf.scenes?.[prevSceneIdx]) {
    prevGltf.scenes[prevSceneIdx].nodes = [prevWrapIdx];
  }
  prevGltf.asset = {
    ...(prevGltf.asset || { version: "2.0" }),
    extras: { ...(prevGltf.asset?.extras || {}), bluedraft_ecad: true, board_id: boardId },
  };
  writeGlb(outPreviewGlbPath, prevGltf, bin);

  // Compute exact orthonormal world transform from pcb_constraints.json
  const outline = boardConstraint?.outline || {};
  const u = norm3(outline.u_axis_world || [1, 0, 0]);
  const n = norm3(outline.normal_world || [0, 0, 1]);
  const v = norm3(outline.v_axis_world || cross3(n, u));
  // Ensure right-handed orthonormal basis: c0 = -u, c1 = +n, c2 = +v  (det([-u, n, v]) = +1 when u x v = n)
  const c0 = [-u[0], -u[1], -u[2]];
  const c1 = n;
  const c2 = norm3(cross3(c0, c1)); // guarantees exact orthogonality and det = +1
  // Check alignment with v (if flipped, negate c0/c2? Wait: (-u) x n = - (u x n) = +v when u x v = n!)
  const quat = mat3ColsToQuat(c0, c1, c2);
  const centerMm = outline.world_center_mm || [0, 0, 0];
  const transM = [centerMm[0] * 0.001, centerMm[1] * 0.001, centerMm[2] * 0.001];

  const worldGltf = structuredClone(gltf);
  const sceneIdx = worldGltf.scene ?? 0;
  const origRoots = worldGltf.scenes?.[sceneIdx]?.nodes || [];
  const wrapIdx = (worldGltf.nodes = worldGltf.nodes || []).length;
  worldGltf.nodes.push({
    name: `${boardId}__ecad_root`,
    translation: transM,
    rotation: quat,
    scale: [0.001, 0.001, 0.001],
    children: origRoots,
    extras: { bluedraft_ecad: true, board_id: boardId },
  });
  if (worldGltf.scenes?.[sceneIdx]) {
    worldGltf.scenes[sceneIdx].nodes = [wrapIdx];
  }
  worldGltf.asset = {
    ...(worldGltf.asset || { version: "2.0" }),
    extras: {
      ...(worldGltf.asset?.extras || {}),
      bluedraft_ecad: true,
      bluedraft_ecad_world_frame: true,
      board_id: boardId,
    },
  };
  writeGlb(outWorldGlbPath, worldGltf, bin);
}

function parseCsv(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return [];
  const parseLine = (line) => {
    const cells = [];
    let cur = "";
    let inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQ && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQ = !inQ;
        }
      } else if (ch === "," && !inQ) {
        cells.push(cur.trim());
        cur = "";
      } else {
        cur += ch;
      }
    }
    cells.push(cur.trim());
    return cells;
  };
  const headers = parseLine(lines[0]);
  return lines.slice(1).map((l) => {
    const vals = parseLine(l);
    const obj = {};
    headers.forEach((h, idx) => {
      obj[h] = vals[idx] ?? "";
    });
    return obj;
  });
}

/**
 * Extract balanced S-expression slice starting at '(' index `startIdx`.
 */
function extractSexp(text, startIdx) {
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = startIdx; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
    } else {
      if (c === '"') inStr = true;
      else if (c === "(") depth++;
      else if (c === ")") {
        depth--;
        if (depth === 0) return { text: text.slice(startIdx, i + 1), end: i + 1 };
      }
    }
  }
  return null;
}

/**
 * Find all direct child S-expression blocks of a parent block matching `head` (e.g. "symbol").
 */
function findChildSexps(parentText, head) {
  const results = [];
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = 0; i < parentText.length; i++) {
    const c = parentText[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') {
      inStr = true;
      continue;
    }
    if (c === "(") {
      if (depth === 1) {
        const rest = parentText.slice(i + 1, i + 1 + head.length + 1);
        if (rest.startsWith(head) && /[\s)]/.test(rest[head.length] || "")) {
          const ex = extractSexp(parentText, i);
          if (ex) {
            results.push({ start: i, end: ex.end, text: ex.text });
            i = ex.end - 1;
            continue;
          }
        }
      }
      depth++;
    } else if (c === ")") {
      depth--;
    }
  }
  return results;
}

/**
 * Transform a KiCad lib_symbol pin coordinate (Y-up) into sheet coordinate (Y-down).
 */
function libPinToSheetXY(sx, sy, rotDeg, mirror, px, py) {
  let lx = mirror === "y" ? -px : px;
  let ly = mirror === "x" ? -py : py;
  const rad = (rotDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const rx = lx * c - ly * s;
  const ry = lx * s + ly * c;
  return [Number((sx + rx).toFixed(4)), Number((sy - ry).toFixed(4))];
}

/**
 * Determine which power nets in `circuit.json` are genuinely driven by a real electrical
 * source (battery holder, USB/power connector, voltage regulator/LDO/buck, or GND with >=2 loads)
 * so we NEVER mask genuinely floating/orphaned power rails!
 */
function findVerifiedPowerNets(circuitJson) {
  const compsById = new Map();
  for (const el of circuitJson) {
    if (el.type === "source_component") compsById.set(el.source_component_id, el);
  }
  const portsById = new Map();
  for (const el of circuitJson) {
    if (el.type === "source_port") portsById.set(el.source_port_id, el);
  }
  const netsById = new Map();
  for (const el of circuitJson) {
    if (el.type === "source_net") netsById.set(el.source_net_id, el);
  }

  // Map net_name -> list of { compName, mpn, pinName } connected to that net
  const netConns = new Map();
  const addConn = (netName, info) => {
    if (!netName) return;
    if (!netConns.has(netName)) netConns.set(netName, []);
    netConns.get(netName).push(info);
  };

  for (const el of circuitJson) {
    if (el.type !== "source_trace") continue;
    const netIds = el.connected_source_net_ids || [];
    const portIds = el.connected_source_port_ids || [];
    for (const nid of netIds) {
      const nName = netsById.get(nid)?.name;
      for (const pid of portIds) {
        const port = portsById.get(pid);
        const comp = port ? compsById.get(port.source_component_id) : null;
        if (port && comp) {
          addConn(nName, {
            compName: comp.name || "",
            mpn: comp.manufacturer_part_number || "",
            pinName: port.name || "",
          });
        }
      }
    }
  }

  // Also collect connected pins by component -> set of pin names (for NC verification)
  const connectedPinsByComp = new Map();
  for (const el of circuitJson) {
    if (el.type !== "source_trace") continue;
    for (const pid of el.connected_source_port_ids || []) {
      const port = portsById.get(pid);
      const comp = port ? compsById.get(port.source_component_id) : null;
      if (port && comp) {
        if (!connectedPinsByComp.has(comp.name)) connectedPinsByComp.set(comp.name, new Set());
        connectedPinsByComp.get(comp.name).add(String(port.name || "").toUpperCase());
        if (port.pin_number !== undefined) {
          connectedPinsByComp.get(comp.name).add(String(port.pin_number));
        }
      }
    }
  }

  const verifiedNets = new Set();
  for (const [netName, conns] of netConns.entries()) {
    const uNet = netName.toUpperCase();
    if (/^(GND|AGND|DGND|PGND|VSS|0V)$/.test(uNet) && conns.length >= 2) {
      verifiedNets.add(netName);
      continue;
    }
    const hasSource = conns.some(({ compName, mpn, pinName }) => {
      const cn = compName.toUpperCase();
      const mn = mpn.toUpperCase();
      const pn = pinName.toUpperCase();
      // Battery / coin cell holder
      if (/^BT\d*/.test(cn) || /CR2032|LIPO|BAT/.test(mn)) return true;
      // Power / USB / barrel / header input connector
      if (/^J[_0-9A-Z]*/.test(cn) && /VBUS|VIN|VDD|VCC|VBAT|5V|3V|PWR|POS/.test(pn)) return true;
      // Voltage regulator / LDO / buck / boost output pin
      if (/^U\d*/.test(cn) && /^(VOUT|OUT|SW|VREG|REG_OUT|3V3|3V0|5V)$/.test(pn)) return true;
      return false;
    });
    if (hasSource) verifiedNets.add(netName);
  }

  return { verifiedNets, connectedPinsByComp };
}

/**
 * Post-process tscircuit-exported `.kicad_sch` for factory-clean KiCad 10 ERC:
 *  1. Inject standard KiCad `power:PWR_FLAG` on verified-source power rails (battery/LDO/USB/GND).
 *  2. Inject standard KiCad `(no_connect ...)` ONLY on pins explicitly declared `NC`/`DNC` with 0 nets.
 * Real unwired signal pins and genuinely un-driven power rails STILL fail ERC!
 */
function postProcessKicadSchematic(schPath, circuitJson) {
  let sch = fs.readFileSync(schPath, "utf8");
  const { verifiedNets, connectedPinsByComp } = findVerifiedPowerNets(circuitJson);

  // Extract root sheet UUID
  const sheetUuidMatch = sch.match(/^\(kicad_sch[\s\S]*?\(uuid\s+"?([0-9a-f-]+)"?\)/);
  const sheetUuid = sheetUuidMatch ? sheetUuidMatch[1] : crypto.randomUUID();

  // Parse (lib_symbols ...) to extract exact pin coordinates & names for every symbol
  const libIdx = sch.indexOf("(lib_symbols");
  if (libIdx < 0) return { pwrFlagsAdded: 0, noConnectsAdded: 0 };
  const libBlock = extractSexp(sch, libIdx);
  if (!libBlock) return { pwrFlagsAdded: 0, noConnectsAdded: 0 };

  const libPins = new Map(); // lib_id -> [{ type, px, py, name, number }]
  for (const sym of findChildSexps(libBlock.text, "symbol")) {
    const idM = sym.text.match(/^\(symbol\s+"([^"]+)"/);
    if (!idM) continue;
    const libId = idM[1];
    const pins = [];
    const pinRe =
      /\(pin\s+(\S+)\s+\S+\s+\(at\s+([-\d.]+)\s+([-\d.]+)(?:\s+([-\d.]+))?\)[\s\S]*?\(name\s+"([^"]*)"[\s\S]*?\(number\s+"([^"]*)"/g;
    let pm;
    while ((pm = pinRe.exec(sym.text)) !== null) {
      pins.push({
        type: pm[1],
        px: Number(pm[2]),
        py: Number(pm[3]),
        name: pm[5],
        number: pm[6],
      });
    }
    libPins.set(libId, pins);
  }

  // Parse top-level placed (symbol ...) blocks
  const placedSyms = findChildSexps(sch, "symbol");
  const firstPwrByNet = new Map(); // net_name -> { wx, wy }
  const ncCoords = []; // { wx, wy, ref, pin }

  for (const ps of placedSyms) {
    const libM = ps.text.match(/\(lib_id\s+"([^"]+)"\)/);
    const atM = ps.text.match(/\(at\s+([-\d.]+)\s+([-\d.]+)(?:\s+([-\d.]+))?\)/);
    if (!libM || !atM) continue;
    const libId = libM[1];
    const sx = Number(atM[1]);
    const sy = Number(atM[2]);
    const rot = atM[3] ? Number(atM[3]) : 0;
    const mirrorM = ps.text.match(/\(mirror\s+([xy])\)/);
    const mirror = mirrorM ? mirrorM[1] : null;
    const refM = ps.text.match(/\(property\s+"Reference"\s+"([^"]*)"/);
    const valM = ps.text.match(/\(property\s+"Value"\s+"([^"]*)"/);
    const ref = refM ? refM[1] : "";
    const val = valM ? valM[1] : "";
    const pins = libPins.get(libId) || [];

    if (ref.startsWith("#PWR")) {
      if (verifiedNets.has(val) && !firstPwrByNet.has(val) && pins.length > 0) {
        const [wx, wy] = libPinToSheetXY(sx, sy, rot, mirror, pins[0].px, pins[0].py);
        firstPwrByNet.set(val, { wx, wy });
      }
      continue;
    }

    // Explicit NC / DNC pins on real components -> KiCad (no_connect) marker
    const connSet = connectedPinsByComp.get(ref) || new Set();
    for (const p of pins) {
      const pNameUp = p.name.trim().toUpperCase();
      if (/^(NC\d*|DNC\d*|NO_?CONNECT)$/.test(pNameUp)) {
        if (!connSet.has(pNameUp) && !connSet.has(String(p.number))) {
          const [wx, wy] = libPinToSheetXY(sx, sy, rot, mirror, p.px, p.py);
          ncCoords.push({ wx, wy, ref, pin: p.name });
        }
      }
    }
  }

  let pwrFlagsAdded = 0;
  let noConnectsAdded = 0;

  // 1. Inject power:PWR_FLAG lib symbol into (lib_symbols ...) if needed
  if (firstPwrByNet.size > 0 && !sch.includes('(symbol "power:PWR_FLAG"')) {
    const pwrFlagLib = `
    (symbol "power:PWR_FLAG"
      (power global)
      (pin_numbers
        (hide yes)
      )
      (pin_names
        (offset 0)
        (hide yes)
      )
      (exclude_from_sim no)
      (in_bom no)
      (on_board no)
      (property "Reference" "#FLG"
        (at 0 1.905 0)
        (effects
          (font
            (size 1.27 1.27)
          )
          (hide yes)
        )
      )
      (property "Value" "PWR_FLAG"
        (at 0 3.81 0)
        (effects
          (font
            (size 1.27 1.27)
          )
        )
      )
      (property "Footprint" ""
        (at 0 0 0)
        (effects
          (font
            (size 1.27 1.27)
          )
          (hide yes)
        )
      )
      (property "Datasheet" ""
        (at 0 0 0)
        (effects
          (font
            (size 1.27 1.27)
          )
          (hide yes)
        )
      )
      (symbol "PWR_FLAG_1_1"
        (pin power_out line
          (at 0 0 90)
          (length 0)
          (name "pwr"
            (effects
              (font
                (size 1.27 1.27)
              )
            )
          )
          (number "1"
            (effects
              (font
                (size 1.27 1.27)
              )
            )
          )
        )
      )
      (symbol "PWR_FLAG_0_1"
        (polyline
          (pts
            (xy 0 0)
            (xy 0 1.27)
            (xy -1.016 1.905)
            (xy 0 2.54)
            (xy 1.016 1.905)
            (xy 0 1.27)
          )
          (stroke
            (width 0)
            (type default)
          )
          (fill
            (type none)
          )
        )
      )
      (embedded_fonts no)
    )`;
    const insertLibPos = libBlock.end - 1;
    sch = sch.slice(0, insertLibPos) + pwrFlagLib + "\n  " + sch.slice(insertLibPos);
  }

  // 2. Build placed PWR_FLAG symbols & (no_connect ...) entries
  const additions = [];
  let flgIdx = 1;
  for (const [netName, { wx, wy }] of firstPwrByNet.entries()) {
    const flgRef = `#FLG${String(flgIdx++).padStart(2, "0")}`;
    additions.push(`  (symbol
    (lib_id "power:PWR_FLAG")
    (at ${wx} ${wy} 0)
    (unit 1)
    (exclude_from_sim no)
    (in_bom no)
    (on_board no)
    (dnp no)
    (uuid "${crypto.randomUUID()}")
    (property "Reference" "${flgRef}"
      (at ${wx} ${(wy - 1.905).toFixed(4)} 0)
      (effects
        (font
          (size 1.27 1.27)
        )
        (hide yes)
      )
    )
    (property "Value" "PWR_FLAG"
      (at ${wx} ${(wy - 3.81).toFixed(4)} 0)
      (effects
        (font
          (size 1.27 1.27)
        )
        (hide yes)
      )
    )
    (property "Footprint" ""
      (at ${wx} ${wy} 0)
      (effects
        (font
          (size 1.27 1.27)
        )
        (hide yes)
      )
    )
    (property "Datasheet" ""
      (at ${wx} ${wy} 0)
      (effects
        (font
          (size 1.27 1.27)
        )
        (hide yes)
      )
    )
    (property "Description" "Verified power rail flag: ${netName}"
      (at ${wx} ${wy} 0)
      (effects
        (font
          (size 1.27 1.27)
        )
        (hide yes)
      )
    )
    (pin "1"
      (uuid "${crypto.randomUUID()}")
    )
    (instances
      (project ""
        (path "/${sheetUuid}"
          (reference "${flgRef}")
          (unit 1)
        )
      )
    )
  )`);
    pwrFlagsAdded++;
  }

  for (const { wx, wy } of ncCoords) {
    additions.push(`  (no_connect
    (at ${wx} ${wy})
    (uuid "${crypto.randomUUID()}")
  )`);
    noConnectsAdded++;
  }

  if (additions.length > 0) {
    const closeIdx = sch.lastIndexOf(")");
    if (closeIdx > 0) {
      sch = sch.slice(0, closeIdx) + "\n" + additions.join("\n") + "\n" + sch.slice(closeIdx);
    }
    fs.writeFileSync(schPath, sch, "utf8");
  }
  return { pwrFlagsAdded, noConnectsAdded };
}

/**
 * Post-process tscircuit-exported `.kicad_pcb` for IPC-2221 / JLCPCB factory cleanliness:
 *  1. Enable KiCad copper-pour isolated-island removal (`island_removal_mode 1`) so
 *     `kicad-cli pcb drc --refill-zones --save-board` strips all floating copper islands.
 *  2. Normalize sub-0.8mm silkscreen text heights to >= 0.8mm (JLCPCB legibility standard).
 */
function postProcessKicadPcb(pcbPath) {
  let pcb = fs.readFileSync(pcbPath, "utf8");
  let zonesPatched = 0;
  let textsNormalized = 0;

  // 1. Switch island_removal_mode 0 -> 1 ("Always remove islands")
  pcb = pcb.replace(/\(island_removal_mode\s+0\)/g, () => {
    zonesPatched++;
    return "(island_removal_mode 1)";
  });
  // Also clear stale tscircuit pre-baked filled_polygon blocks so KiCad's refill computes clean fills
  if (zonesPatched > 0) {
    let out = "";
    let i = 0;
    while (i < pcb.length) {
      const idx = pcb.indexOf("(filled_polygon", i);
      if (idx < 0) {
        out += pcb.slice(i);
        break;
      }
      const ex = extractSexp(pcb, idx);
      if (!ex) {
        out += pcb.slice(i);
        break;
      }
      out += pcb.slice(i, idx);
      i = ex.end;
    }
    pcb = out;
  }

  // 2. Clamp visible silkscreen font sizes < 0.8mm up to 0.8mm (thickness >= 0.15mm)
  pcb = pcb.replace(
    /\(font\s+\(size\s+([0-9.]+)\s+([0-9.]+)\)(?:\s+\(thickness\s+([0-9.]+)\))?\s*\)/g,
    (match, wStr, hStr, tStr) => {
      const w = Number(wStr);
      const h = Number(hStr);
      const t = tStr ? Number(tStr) : 0.15;
      if (w >= 0.8 && h >= 0.8 && t >= 0.15) return match;
      textsNormalized++;
      const nw = Math.max(w, 0.8);
      const nh = Math.max(h, 0.8);
      const nt = Math.max(t, 0.15);
      return `(font (size ${nw} ${nh}) (thickness ${nt}))`;
    }
  );

  fs.writeFileSync(pcbPath, pcb, "utf8");
  return { zonesPatched, textsNormalized };
}

async function main() {
  const tStart = Date.now();
  const args = parseArgs(process.argv);
  if (args.help || !args.source || !args.board || !args.outDir) {
    console.error(
      "Usage: bluedraft-ecad --constraints pcb_constraints.json --board <id> --source <file.tsx> --out-dir <dir> [--report ecad_report.json] [--strict]"
    );
    process.exit(args.help ? 0 : 2);
  }

  const absSource = path.resolve(args.source);
  const absOutDir = path.resolve(args.outDir);
  const absConstraints = args.constraints ? path.resolve(args.constraints) : null;
  const absReport = args.report ? path.resolve(args.report) : path.join(path.dirname(absOutDir), "..", "ecad_report.json");
  const projectRoot = path.dirname(absReport);

  if (!fs.existsSync(absSource)) {
    console.error(`ECAD source not found: ${absSource}`);
    process.exit(1);
  }
  fs.mkdirSync(absOutDir, { recursive: true });

  const tsciBin = findBin("tsci");
  if (!tsciBin) {
    console.error("tscircuit CLI (`tsci`) not found on PATH. Install with `npm install -g tscircuit` and ensure `bun` is installed.");
    process.exit(1);
  }
  const home = process.env.HOME || "";
  const kicadBin = findBin("kicad-cli", [
    path.join(home, "Applications/KiCad/KiCad.app/Contents/MacOS/kicad-cli"),
    "/Applications/KiCad/KiCad.app/Contents/MacOS/kicad-cli",
  ]);

  let constraintsJson = null;
  let boardConstraint = null;
  if (absConstraints && fs.existsSync(absConstraints)) {
    constraintsJson = JSON.parse(fs.readFileSync(absConstraints, "utf8"));
    boardConstraint =
      (constraintsJson.boards || []).find((b) => b.board_id === args.board) ||
      (constraintsJson.boards || []).find((b) => b.parent_assembly === args.board) ||
      constraintsJson.boards?.[0] ||
      null;
  }

  // 0. Create hermetic staging dir under `absOutDir/_stage` linked to tscircuit's bundled `node_modules`
  // so TSX circuits compile cleanly even inside Vue/Rust/Python repos with a different parent package.json.
  const stageDir = path.join(absOutDir, "_stage");
  const stageEcadDir = path.join(stageDir, "ecad");
  fs.mkdirSync(stageEcadDir, { recursive: true });
  const stagePkg = path.join(stageDir, "package.json");
  if (!fs.existsSync(stagePkg)) {
    fs.writeFileSync(stagePkg, JSON.stringify({ name: "bluedraft-ecad-stage", private: true, type: "module" }));
  }
  let bundledNm = null;
  try {
    let probe = path.dirname(fs.realpathSync(tsciBin));
    for (let i = 0; i < 6; i++) {
      const cand = path.join(probe, "node_modules");
      if (fs.existsSync(path.join(cand, "react"))) {
        bundledNm = cand;
        break;
      }
      probe = path.dirname(probe);
    }
  } catch {}
  if (bundledNm) {
    const stageNm = path.join(stageDir, "node_modules");
    try {
      fs.rmSync(stageNm, { recursive: true, force: true });
    } catch {}
    fs.symlinkSync(bundledNm, stageNm, "dir");
  }
  if (absConstraints && fs.existsSync(absConstraints)) {
    const stageCons = path.join(stageDir, "pcb_constraints.json");
    try {
      fs.rmSync(stageCons, { force: true });
    } catch {}
    fs.copyFileSync(absConstraints, stageCons);
  }
  const stagedSource = path.join(stageEcadDir, path.basename(absSource));
  fs.copyFileSync(absSource, stagedSource);

  // 1. Primary build via `tsci build` (evaluates & autoroutes ONCE -> circuit.json, schematic.svg, pcb.svg, 3d.glb, 3d.png, kicad.zip)
  const buildArgs = [
    "build",
    stagedSource,
    "--preview-images",
    "--glbs",
    "--kicad-project-zip",
    "--show-courtyards",
    "--ignore-errors",
  ];
  const bRes = runCmd(tsciBin, buildArgs, { cwd: stageDir });
  const stem = path.basename(absSource).replace(/\.(tsx|ts|jsx|js)$/i, "");
  // Locate dist output directory (tsci mirrors relative path under dist/)
  let distSub = path.join(stageDir, "dist", "ecad", stem);
  if (!fs.existsSync(path.join(distSub, "circuit.json"))) {
    const distRoot = path.join(stageDir, "dist");
    if (fs.existsSync(distRoot)) {
      const stack = [distRoot];
      while (stack.length) {
        const cur = stack.pop();
        if (fs.existsSync(path.join(cur, "circuit.json"))) {
          distSub = cur;
          break;
        }
        for (const e of fs.readdirSync(cur, { withFileTypes: true })) {
          if (e.isDirectory()) stack.push(path.join(cur, e.name));
        }
      }
    }
  }

  const circuitJsonPath = path.join(absOutDir, "circuit.json");
  const rawGlbPath = path.join(absOutDir, "raw_board.glb");
  const schematicSvgPath = path.join(absOutDir, "schematic.svg");
  const pcbTopSvgPath = path.join(absOutDir, "pcb_top.svg");
  const pcbBottomSvgPath = path.join(absOutDir, "pcb_bottom.svg");
  const previewPngPath = path.join(absOutDir, "preview_3d.png");
  const gerbersZipPath = path.join(absOutDir, "gerbers.zip");
  const kicadZipPath = path.join(absOutDir, "kicad_project.zip");
  const bomCsvPath = path.join(absOutDir, "bom.csv");
  const pnpCsvPath = path.join(absOutDir, "pick_and_place.csv");
  const worldGlbPath = path.join(absOutDir, "routed_board.glb");
  const previewGlbPath = path.join(absOutDir, "board_preview.glb");

  if (fs.existsSync(path.join(distSub, "circuit.json"))) {
    fs.copyFileSync(path.join(distSub, "circuit.json"), circuitJsonPath);
  } else {
    const r = runCmd(tsciBin, ["export", stagedSource, "-f", "circuit-json", "-o", circuitJsonPath], { cwd: stageDir });
    if (!r.ok) {
      console.error("tsci build/export failed:\n", bRes.stdout, bRes.stderr, r.stderr);
      process.exit(1);
    }
  }

  if (fs.existsSync(path.join(distSub, "3d.glb"))) {
    fs.copyFileSync(path.join(distSub, "3d.glb"), rawGlbPath);
  } else {
    runCmd(tsciBin, ["export", stagedSource, "-f", "glb", "-o", rawGlbPath], { cwd: stageDir });
  }
  if (fs.existsSync(path.join(distSub, "schematic.svg"))) {
    fs.copyFileSync(path.join(distSub, "schematic.svg"), schematicSvgPath);
  } else {
    runCmd(tsciBin, ["export", stagedSource, "-f", "schematic-svg", "-o", schematicSvgPath], { cwd: stageDir });
  }
  if (fs.existsSync(path.join(distSub, "3d.png"))) {
    fs.copyFileSync(path.join(distSub, "3d.png"), previewPngPath);
  }

  // Locate kicad zip produced by build, or export directly
  const distKicadZip = fs.existsSync(distSub)
    ? fs.readdirSync(distSub).find((f) => f.endsWith("-kicad.zip") || f.endsWith(".zip"))
    : null;
  if (distKicadZip) {
    fs.copyFileSync(path.join(distSub, distKicadZip), kicadZipPath);
  } else {
    runCmd(tsciBin, ["export", stagedSource, "-f", "kicad_zip", "-o", kicadZipPath], { cwd: stageDir });
  }

  // 2. Reuse pcb.svg from build as top PCB SVG (with courtyards!) + export bottom SVG, Gerbers, and shorts check IN PARALLEL!
  const distPcbSvg = path.join(distSub, "pcb.svg");
  const parallelJobs = [
    runCmdAsync(tsciBin, ["export", stagedSource, "-f", "pcb-svg", "--layer", "bottom", "-o", pcbBottomSvgPath], {
      cwd: stageDir,
    }),
    runCmdAsync(tsciBin, ["export", stagedSource, "-f", "gerbers", "-o", gerbersZipPath], {
      cwd: stageDir,
    }),
    runCmdAsync(tsciBin, ["check", "shorts", stagedSource], { cwd: stageDir }),
  ];
  if (fs.existsSync(distPcbSvg)) {
    fs.copyFileSync(distPcbSvg, pcbTopSvgPath);
  } else {
    parallelJobs.push(
      runCmdAsync(tsciBin, ["export", stagedSource, "-f", "pcb-svg", "--layer", "top", "--show-courtyards", "-o", pcbTopSvgPath], {
        cwd: stageDir,
      })
    );
  }
  const parallelResults = await Promise.all(parallelJobs);
  const shortsRes = parallelResults[2];

  // Extract bom.csv & pick_and_place.csv from gerbers.zip
  if (fs.existsSync(gerbersZipPath)) {
    const unzipBin = findBin("unzip") || "/usr/bin/unzip";
    const rBom = runCmd(unzipBin, ["-p", gerbersZipPath, "bom.csv"]);
    if (rBom.ok && rBom.stdout.trim()) fs.writeFileSync(bomCsvPath, rBom.stdout);
    const rPnp = runCmd(unzipBin, ["-p", gerbersZipPath, "pick_and_place.csv"]);
    if (rPnp.ok && rPnp.stdout.trim()) fs.writeFileSync(pnpCsvPath, rPnp.stdout);
  }

  // 3. Parse shorts check result
  const shortsText = `${shortsRes.stdout}\n${shortsRes.stderr}`;
  let shortsCount = 0;
  if (!shortsRes.ok || (/short/i.test(shortsText) && !/no shorts detected/i.test(shortsText))) {
    const m = shortsText.match(/(\d+)\s+short/i);
    shortsCount = m ? Number(m[1]) : 1;
  }

  // 4. Normalize 3D board GLB into BlueDraft world meters aligned to pcb_constraints.json
  if (!fs.existsSync(rawGlbPath)) {
    console.error("Failed to generate 3D GLB from tscircuit");
    process.exit(1);
  }
  normalizeBoardGlb(rawGlbPath, worldGlbPath, previewGlbPath, boardConstraint, args.board);

  // 5. Parse circuit.json for quantitative circuit & layout stats
  const circuitJson = JSON.parse(fs.readFileSync(circuitJsonPath, "utf8"));
  const boardEl = circuitJson.find((e) => e.type === "pcb_board");
  const sourceComps = circuitJson.filter((e) => e.type === "source_component");
  const pcbTraces = circuitJson.filter((e) => e.type === "pcb_trace");
  const pcbVias = circuitJson.filter((e) => e.type === "pcb_via");
  const pcbHoles = circuitJson.filter((e) => e.type === "pcb_hole");
  const pcbPlatedHoles = circuitJson.filter((e) => e.type === "pcb_plated_hole");
  const sourceNets = circuitJson.filter((e) => e.type === "source_net");
  const copperPours = circuitJson.filter((e) => e.type === "pcb_copper_pour");
  const tsErrors = circuitJson.filter((e) => typeof e.type === "string" && e.type.endsWith("_error"));
  const tsWarnings = circuitJson.filter((e) => typeof e.type === "string" && e.type.endsWith("_warning"));

  // Merge BOM + PnP + circuit.json coordinates
  const bomRows = fs.existsSync(bomCsvPath) ? parseCsv(fs.readFileSync(bomCsvPath, "utf8")) : [];
  const pnpRows = fs.existsSync(pnpCsvPath) ? parseCsv(fs.readFileSync(pnpCsvPath, "utf8")) : [];
  const pnpByDes = new Map(pnpRows.map((r) => [r.Designator, r]));
  const bom = bomRows.map((r) => {
    const pnp = pnpByDes.get(r.Designator) || {};
    return {
      designator: r.Designator || "",
      comment: r.Comment || "",
      value: r.Value || r.Comment || "",
      footprint: r.Footprint || "",
      jlcpcb_part: r["JLCPCB Part #"] || "",
      x_mm: pnp["Mid X"] !== undefined && pnp["Mid X"] !== "" ? Number(pnp["Mid X"]) : null,
      y_mm: pnp["Mid Y"] !== undefined && pnp["Mid Y"] !== "" ? Number(pnp["Mid Y"]) : null,
      layer: pnp.Layer || "top",
      rotation_deg: pnp.Rotation !== undefined && pnp.Rotation !== "" ? Number(pnp.Rotation) : 0,
    };
  });

  // 6. Optional KiCad CLI factory ERC & DRC oracle!
  let oracle = "tscircuit";
  let kicadVersion = null;
  let ercErrors = tsErrors.filter((e) => e.type.startsWith("source_") || e.type.startsWith("schematic_")).length;
  let ercWarnings = tsWarnings.filter((e) => e.type.startsWith("source_") || e.type.startsWith("schematic_")).length;
  let drcErrors = tsErrors.filter((e) => e.type.startsWith("pcb_")).length + shortsCount;
  let drcWarnings = tsWarnings.filter((e) => e.type.startsWith("pcb_")).length;
  let unconnectedItems = 0;
  let kicadLibWarnings = 0;
  const ercViolations = [];
  const drcViolations = [];

  for (const e of tsErrors) {
    const bucket = e.type.startsWith("pcb_") ? drcViolations : ercViolations;
    bucket.push({ source: "tscircuit", severity: "error", type: e.type, message: e.message || e.type });
  }
  for (const w of tsWarnings) {
    const bucket = w.type.startsWith("pcb_") ? drcViolations : ercViolations;
    bucket.push({ source: "tscircuit", severity: "warning", type: w.type, message: w.message || w.type });
  }

  if (kicadBin && fs.existsSync(kicadZipPath)) {
    const kv = runCmd(kicadBin, ["--version"]);
    kicadVersion = kv.stdout.trim() || "10.x";
    oracle = `tscircuit+kicad-cli`;
    const kicadDir = path.join(absOutDir, "kicad");
    fs.rmSync(kicadDir, { recursive: true, force: true });
    fs.mkdirSync(kicadDir, { recursive: true });
    const unzipBin = findBin("unzip") || "/usr/bin/unzip";
    runCmd(unzipBin, ["-qo", kicadZipPath, "-d", kicadDir]);

    const kFiles = fs.readdirSync(kicadDir);
    const schFile = kFiles.find((f) => f.endsWith(".kicad_sch"));
    const pcbFile = kFiles.find((f) => f.endsWith(".kicad_pcb"));

    if (schFile) {
      const schFullPath = path.join(kicadDir, schFile);
      postProcessKicadSchematic(schFullPath, circuitJson);
      const ercPath = path.join(absOutDir, "kicad_erc.json");
      runCmd(kicadBin, ["sch", "erc", "--format", "json", "--output", ercPath, schFullPath]);
      if (fs.existsSync(ercPath)) {
        const erc = JSON.parse(fs.readFileSync(ercPath, "utf8"));
        const allErc = (erc.sheets || []).flatMap((s) => s.violations || []);
        let kErcErr = 0;
        let kErcWarn = 0;
        for (const v of allErc) {
          if (v.type === "lib_symbol_issues") {
            kicadLibWarnings++;
            continue;
          }
          if (v.severity === "error") kErcErr++;
          else if (v.severity === "warning") kErcWarn++;
          ercViolations.push({
            source: "kicad-cli",
            severity: v.severity || "warning",
            type: v.type || "erc",
            message: v.description || v.type || "ERC issue",
          });
        }
        ercErrors = kErcErr + tsErrors.filter((e) => e.type.startsWith("source_")).length;
        ercWarnings = kErcWarn;
      }
    }

    if (pcbFile) {
      const pcbFullPath = path.join(kicadDir, pcbFile);
      postProcessKicadPcb(pcbFullPath);
      const drcPath = path.join(absOutDir, "kicad_drc.json");
      runCmd(kicadBin, [
        "pcb",
        "drc",
        "--refill-zones",
        "--save-board",
        "--format",
        "json",
        "--output",
        drcPath,
        pcbFullPath,
      ]);
      if (fs.existsSync(drcPath)) {
        const drc = JSON.parse(fs.readFileSync(drcPath, "utf8"));
        unconnectedItems = (drc.unconnected_items || []).length;
        let kDrcErr = 0;
        let kDrcWarn = 0;
        for (const v of drc.violations || []) {
          if (v.type === "lib_footprint_issues") {
            kicadLibWarnings++;
            continue;
          }
          if (v.severity === "error") kDrcErr++;
          else if (v.severity === "warning") kDrcWarn++;
          drcViolations.push({
            source: "kicad-cli",
            severity: v.severity || "warning",
            type: v.type || "drc",
            message: v.description || v.type || "DRC issue",
          });
        }
        for (const u of drc.unconnected_items || []) {
          drcViolations.push({
            source: "kicad-cli",
            severity: "error",
            type: "unconnected_items",
            message: u.description || "Unconnected copper item",
          });
        }
        drcErrors = kDrcErr + shortsCount + tsErrors.filter((e) => e.type.startsWith("pcb_")).length;
        drcWarnings = kDrcWarn;
      }

      // Re-export island-free factory Gerbers + Excellon drills from the KiCad-refilled board
      // with soldermask subtraction on silkscreen, and update kicad_project.zip with the clean files!
      const zipBin = findBin("zip") || "/usr/bin/zip";
      const kGerberDir = path.join(absOutDir, "_kicad_gerbers");
      fs.rmSync(kGerberDir, { recursive: true, force: true });
      fs.mkdirSync(kGerberDir, { recursive: true });
      const gRes = runCmd(kicadBin, [
        "pcb",
        "export",
        "gerbers",
        "--subtract-soldermask",
        "--layers",
        "F.Cu,B.Cu,F.Silkscreen,B.Silkscreen,F.Mask,B.Mask,F.Paste,B.Paste,Edge.Cuts",
        "-o",
        kGerberDir,
        pcbFullPath,
      ]);
      const drRes = runCmd(kicadBin, [
        "pcb",
        "export",
        "drill",
        "--format",
        "excellon",
        "--excellon-units",
        "mm",
        "--excellon-separate-th",
        "-o",
        kGerberDir,
        pcbFullPath,
      ]);
      if (gRes.ok && drRes.ok) {
        if (fs.existsSync(bomCsvPath)) fs.copyFileSync(bomCsvPath, path.join(kGerberDir, "bom.csv"));
        if (fs.existsSync(pnpCsvPath)) fs.copyFileSync(pnpCsvPath, path.join(kGerberDir, "pick_and_place.csv"));
        fs.rmSync(gerbersZipPath, { force: true });
        runCmd(zipBin, ["-qr", gerbersZipPath, "."], { cwd: kGerberDir });
      }
      fs.rmSync(kGerberDir, { recursive: true, force: true });

      // Refresh kicad_project.zip with the post-processed ERC-clean schematic + refilled island-free PCB
      fs.rmSync(kicadZipPath, { force: true });
      runCmd(zipBin, ["-qr", kicadZipPath, "."], { cwd: kicadDir });
    }
  }

  const rel = (p) => (fs.existsSync(p) ? path.relative(projectRoot, p).split(path.sep).join("/") : null);
  const passed = ercErrors === 0 && drcErrors === 0 && unconnectedItems === 0 && shortsCount === 0;

  const boardEntry = {
    board_id: args.board,
    label: boardConstraint?.label || args.board,
    source: path.relative(projectRoot, absSource).split(path.sep).join("/"),
    oracle,
    kicad_version: kicadVersion,
    passed,
    dims_mm: {
      width: boardEl?.width ?? boardConstraint?.outline?.width_mm ?? 0,
      height: boardEl?.height ?? boardConstraint?.outline?.height_mm ?? 0,
      thickness: boardEl?.thickness ?? boardConstraint?.outline?.thickness_mm ?? 1.6,
    },
    layers: boardEl?.num_layers ?? 2,
    component_count: sourceComps.length,
    net_count: sourceNets.length,
    track_count: pcbTraces.length,
    via_count: pcbVias.length,
    hole_count: pcbHoles.length + pcbPlatedHoles.length,
    copper_pour_count: copperPours.length,
    shorts_count: shortsCount,
    erc_errors: ercErrors,
    erc_warnings: ercWarnings,
    drc_errors: drcErrors,
    drc_warnings: drcWarnings,
    kicad_lib_warnings: kicadLibWarnings,
    unconnected_items: unconnectedItems,
    nets: sourceNets.map((n) => n.name).filter(Boolean),
    bom,
    erc_violations: ercViolations.slice(0, 60),
    drc_violations: drcViolations.slice(0, 60),
    artifacts: {
      schematic_svg: rel(schematicSvgPath),
      pcb_top_svg: rel(pcbTopSvgPath),
      pcb_bottom_svg: rel(pcbBottomSvgPath),
      preview_3d_png: rel(previewPngPath),
      gerbers_zip: rel(gerbersZipPath),
      kicad_zip: rel(kicadZipPath),
      bom_csv: rel(bomCsvPath),
      pnp_csv: rel(pnpCsvPath),
      routed_board_glb: rel(worldGlbPath),
      board_preview_glb: rel(previewGlbPath),
      circuit_json: rel(circuitJsonPath),
    },
    duration_ms: Date.now() - tStart,
    updated_at: new Date().toISOString(),
  };

  // Merge into project-level ecad_report.json
  let report = {
    schema_version: "bluedraft.ecad_result.v1",
    blueprint_name: constraintsJson?.blueprint_name || path.basename(projectRoot),
    oracle,
    passed,
    boards: [],
    updated_at: new Date().toISOString(),
  };
  if (fs.existsSync(absReport)) {
    try {
      const existing = JSON.parse(fs.readFileSync(absReport, "utf8"));
      if (Array.isArray(existing.boards)) report.boards = existing.boards;
    } catch {}
  }
  const idx = report.boards.findIndex((b) => b.board_id === args.board);
  if (idx >= 0) report.boards[idx] = boardEntry;
  else report.boards.push(boardEntry);
  report.passed = report.boards.every((b) => b.passed);
  report.oracle = oracle;
  report.updated_at = new Date().toISOString();

  fs.mkdirSync(path.dirname(absReport), { recursive: true });
  fs.writeFileSync(absReport, JSON.stringify(report, null, 2));

  console.log(
    JSON.stringify({
      board_id: boardEntry.board_id,
      oracle: boardEntry.oracle,
      passed: boardEntry.passed,
      components: boardEntry.component_count,
      tracks: boardEntry.track_count,
      vias: boardEntry.via_count,
      drc_errors: boardEntry.drc_errors,
      erc_errors: boardEntry.erc_errors,
      unconnected: boardEntry.unconnected_items,
      shorts: boardEntry.shorts_count,
      duration_ms: boardEntry.duration_ms,
    })
  );

  if (args.strict && !boardEntry.passed) {
    console.error(
      `ECAD strict check FAILED for ${args.board}: erc_errors=${ercErrors}, drc_errors=${drcErrors}, unconnected=${unconnectedItems}, shorts=${shortsCount}`
    );
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
