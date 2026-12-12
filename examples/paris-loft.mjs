// A reproducible agent session, using only the public stdio tool interface.
// Coordinates are mm. The open south and east walls form a dollhouse cutaway.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const oak = { finish: "oak", shape: "rounded" };
const brass = { metal: 0.78, roughness: 0.29, shape: "rounded" };
const dark = "#283033",
  warm = "#eee6d6",
  trim = "#f4eedf",
  sage = "#49665e",
  bronze = "#c49652";
export function kitchen() {
  const items = [];
  const part = (id, x, y, z, w, h, d, color, extra = {}) =>
    items.push({ id, positionMm: [x, z], baseMm: y, sizeMm: [w, h, d], color, ...extra });
  const round = (id, x, y, z, d, h, color, extra = {}) =>
    part(id, x, y, z, d, h, d, color, { ...extra, shape: "cylinder" });
  const board = ["#cb9768", "#dbac78", "#daaa79", "#d2a16f", "#cf9c71"];
  for (let i = 0; i < 18; i++)
    part("parquet_" + i, 0, 0, -1785 + 210 * i, 4800, 32, 209, board[(i * 7) % 5], oak);
  part("wall", 0, 32, -1930, 4800, 2790, 80, warm);
  part("apron", 40, 32, -1862, 4720, 126, 56, trim);
  part("cornice", 40, 2690, -1840, 4720, 132, 100, trim);
  part("moulding", 40, 2650, -1820, 4720, 40, 140, trim);
  // Two tall, divided French casements and their shallow wrought-iron guards.
  for (const [i, z] of [-1675, 0, 1675].entries())
    part("pier_" + i, -2360, 32, z, 80, 2790, i === 1 ? 320 : 430, warm);
  for (const [i, z] of [-810, 810].entries()) {
    const k = "bay" + i;
    part(k + "_kick", -2360, 32, z, 80, 225, 1300, warm);
    part(k + "_lintel", -2360, 2530, z, 80, 292, 1300, warm);
    part(k + "_sill", -2290, 257, z, 220, 65, 1300, trim);
    part(k + "_head", -2300, 2470, z, 120, 60, 1300, trim);
    for (let j = 0; j < 3; j++) part(k + "_stile" + j, -2330, 322, z + 625 * (j - 1), 52, 2148, 50, dark);
    for (const dir of [-1, 1]) {
      const f = k + (dir < 0 ? "_l" : "_r");
      for (let j = 0; j < 4; j++)
        part(f + "_pane" + j, -2350, 352 + j * 527, z + 312.5 * dir, 8, 497, 574, "#c4dae0", {
          roughness: 0.19,
          metal: 0.18,
        });
      for (let j = 0; j <= 4; j++)
        part(f + "_rail" + j, -2330, 322 + j * 527, z + 312.5 * dir, 52, 30, 575, dark);
    }
    part(k + "_guard", -2260, 920, z, 35, 34, 1300, dark);
    for (let j = 0; j < 13; j++) part(k + "_bar" + j, -2260, 322, z - 600 + j * 100, 13, 598, 13, dark);
  }
  // Full-depth units with narrow reveals, raised cabinet panels and brass pulls.
  const cabinet = (n, x, y, h, z, w) => {
    part(n + "_front", x, y, z, w - 4, h - 5, 21, sage, { shape: "rounded" });
    part(n + "_inset", x, y + 55, z + 14, w - 112, h - 115, 7, "#526f65");
    part(n + "_pull", x, y + h - 44, z + 22, 118, 10, 21, bronze, brass);
  };
  part("kick", -100, 32, -1520, 3950, 95, 520, dark);
  part("base", -100, 127, -1510, 4000, 745, 566, "#283e39");
  for (let i = 0; i < 8; i++) {
    const x = -1850 + i * 500;
    if (i === 5) {
      part("oven", x, 127, -1216, 494, 740, 22, dark);
      part("oven_glass", x, 199, -1203, 412, 383, 4, "#141c20", { metal: 0.3, roughness: 0.12 });
      part("oven_pull", x, 642, -1188, 424, 28, 34, bronze, brass);
      for (let j = 0; j < 4; j++) part("dial_" + j, x - 153 + 102 * j, 752, -1189, 40, 40, 30, bronze, brass);
    } else cabinet("unit" + i, x, 127, 745, -1216, 500);
  }
  part("stone", -100, 872, -1515, 4040, 52, 670, "#f2ebdc", { shape: "rounded" });
  // Staggered glazed backsplash.
  for (let j = 0; j < 4; j++)
    for (let i = 0; i < 10; i++)
      part(
        "tile" + j + "_" + i,
        -1880 + 390 * i + (j % 2) * 140,
        927 + j * 130,
        -1879,
        387,
        127,
        22,
        j === 1 ? "#dce2d7" : "#e8e8d9",
        { roughness: 0.24 },
      );
  part("sink", -1170, 924, -1502, 680, 8, 380, "#747d7b", { metal: 0.75 });
  part("basin", -1170, 932, -1502, 633, 3, 338, "#394946");
  round("tap", -1170, 924, -1735, 34, 302, bronze, brass);
  part("spout", -1170, 1226, -1645, 34, 30, 230, bronze, brass);
  round("nozzle", -1170, 1170, -1547, 28, 56, bronze, brass);
  part("hob", 650, 924, -1502, 580, 17, 455, "#141b1c", { roughness: 0.13 });
  for (let i = 0; i < 4; i++)
    round("ring" + i, 510 + (i % 2) * 280, 941, -1610 + 215 * Math.floor(i / 2), 176, 12, "#434e4b");
  part("hood", 650, 1650, -1640, 810, 180, 496, "#d7d2c7", { metal: 0.25 });
  part("hood_band", 650, 1610, -1640, 826, 40, 499, bronze, brass);
  part("flue", 650, 1830, -1715, 392, 818, 350, "#e3dfd1");
  for (let n = 0; n < 2; n++) {
    const y = 1480 + 423 * n;
    part("shelf" + n, -990, y, -1740, 2090, 42, 300, "#b87840", oak);
    for (let j = 0; j < 6; j++) {
      const f = "vessel" + n + "_" + j,
        x = -1830 + 305 * j;
      const h = 124 + ((j * 53 + n * 13) % 119);
      round(f, x, y + 42, -1730, 150, h, [trim, "#b76943", "#394c46"][j % 3]);
      round(f + "_lid", x, y + 42 + h, -1730, 153, 15, bronze, brass);
    }
  }
  part("upper", 1580, 1450, -1710, 890, 1000, 353, "#384e46");
  for (let i = 0; i < 2; i++) cabinet("upper" + i, 1357 + i * 446, 1450, 997, -1522, 446);
  // A free-standing oak table and stools. Every contact is a separate solid.
  part("tabletop", 0, 740, 345, 1500, 42, 700, "#daa16a", oak);
  for (const x of [-1, 1])
    for (const z of [-1, 1])
      part("leg_" + (x + 1) + (z + 1), x * 654, 32, 345 + z * 265, 72, 708, 72, "#bb8753", oak);
  for (const z of [-1, 1]) part("rail_" + (z + 1), 0, 644, 345 + z * 265, 1236, 96, 32, "#b37a48", oak);
  for (const [i, [x, z]] of [
    [-560, 980],
    [380, 1110],
  ].entries()) {
    round("stool" + i, x, 460, z, 416, 48, "#c88644", { ...oak, roughness: 0.42 });
    round("stool" + i + "_ring", x, 442, z, 336, 18, "#1b2024", {
      metal: 0.42,
      roughness: 0.40,
    });
    for (let j = 0; j < 4; j++)
      round("stool" + i + "_" + j, x + (j % 2 ? 1 : -1) * 108, 32, z + (j < 2 ? 1 : -1) * 108, 34, 410, "#181c1f", {
        metal: 0.38,
        roughness: 0.38,
      });
  }
  items.push(
    { id: "machine", asset: "coffee", support: "tabletop", positionMm: [-240, -50], marginMm: 100 },
    {
      id: "rangefinder",
      asset: "camera",
      support: "tabletop",
      positionMm: [210, 115],
      rotationDeg: 24,
      marginMm: 100,
    },
  );
  return items;
}

export async function paris(call, project = "paris-loft") {
  for (const [query, alias, slug] of [
    ["espresso machine", "coffee", "espresso-bd03"],
    ["rangefinder camera", "camera", "rangefinder-m35"],
  ]) {
    const list = await call("studio_search", { query, reusable: true });
    const selected = list.models.find((m) => m.slug === slug);
    if (!selected) throw Error("This Studio has no reusable " + slug);
    const { sha256 } = await call("studio_inspect", { slug, revision: selected.revision });
    await call("studio_import", { project, slug, alias, sha256, revision: selected.revision });
  }
  const placed = await call("project_place", { project, items: kitchen() });
  if (!placed.saved) throw Error(JSON.stringify(placed.issues));
  const checked = await call("project_validate", { project, expectedRevision: placed.revision });
  if (!checked.valid) throw Error(JSON.stringify(checked.issues));
  return call("project_preview", { project, expectedRevision: checked.revision });
}

// Exercise the real stdio server, including framing, rather than simulating MCP.
export async function session(run, env = process.env) {
  const child = spawn(
    process.execPath,
    [fileURLToPath(new URL("../bin/bluedraft-companion.mjs", import.meta.url)), "registry", "mcp"],
    { env, stdio: ["pipe", "pipe", "inherit"] },
  );
  const reader = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let id = 0;
  async function request(method, params) {
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) + "\n");
    const line = await reader.next();
    if (line.done) throw Error("Registry MCP exited unexpectedly");
    const result = JSON.parse(line.value);
    if (result.id !== id || result.error) throw Error(result.error?.message || "Wrong request ID");
    return result.result;
  }
  try {
    await request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "paris-loft", version: "1" },
    });
    child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    const { tools } = await request("tools/list", {});
    return await run(async (name, args) => {
      const out = await request("tools/call", { name, arguments: args });
      if (out.isError) throw Error(out.content[0].text);
      return out.structuredContent;
    }, tools);
  } finally {
    child.stdin.end();
  }
}

if (resolve(process.argv[1] || "") === fileURLToPath(import.meta.url)) {
  const { surfaces, ...result } = await session((call) => paris(call, process.argv[2] || "paris-loft"));
  console.log(JSON.stringify(result, null, 2));
}
