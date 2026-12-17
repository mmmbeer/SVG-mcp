import { createHash } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { encode, decode } from "fast-png";
import { parse, select } from "../src/svg.js";
import { Store } from "../src/workspace.js";
import { setup } from "../src/images.js";
import { lab } from "../src/paints.js";
const req = createRequire(import.meta.url);
await setup(
  readFileSync(req.resolve("@resvg/resvg-wasm/index_bg.wasm")),
  ...[
    ["inter", "Inter"],
    ["lora", "Lora"],
    ["roboto-mono", "RobotoMono"],
  ].flatMap(([family, file]) =>
    ["400Regular", "700Bold", "400Regular_Italic", "700Bold_Italic"].map(
      (face) =>
        readFileSync(
          req.resolve(
            "@expo-google-fonts/" +
              family +
              "/" +
              face +
              "/" +
              file +
              "_" +
              face +
              ".ttf",
          ),
        ),
    ),
  ),
);
const name = "test.svg",
  f = { name, revision: 1 },
  a = { ...f, size: 96 },
  canvas = '<svg viewBox="0 0 100 100" width="1in" height="1in">';
function store(body) {
  const db = new DatabaseSync(":memory:");
  const s = new Store({
    exec(query, ...args) {
      if (!args.length && !/^(SELECT|PRAGMA)/.test(query))
        return db.exec(query);
      const rows = db.prepare(query).all(...args);
      return { toArray: () => rows };
    },
  });
  if (body) s.save(name, 1, canvas + body + "</svg>", "First");
  return s;
}
const near = (a, b, t = 1e-5) => assert.ok(Math.abs(a - b) < t, a + " != " + b);
const black = [0, 0, 0, 255],
  white = [255, 255, 255, 255];
function png(width, height, pixel) {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) data.set(pixel(x, y), 4 * (y * width + x));
  return Buffer.from(encode({ width, height, data })).toString("base64");
}
const save = { ...a, dryRun: false };
test("high-resolution transparent proofs and output tiles", () => {
  const s = store(
    '<rect width="50" height="100" fill="#ff0000"/><text x="58" y="20" opacity=".5">Hi</text>',
  );
  const image = s.execute("render_high_resolution", { name, size: 2048 });
  const { width, height, data } = decode(image.png);
  assert.equal(width, 2048);
  assert.equal(height, 2048);
  assert.equal(data.at(-1), 0);
  assert.equal(data[data.length - width * 4], 255);
  const tile = decode(
    s.execute("render_high_resolution", {
      name,
      size: 2048,
      tile: [1000, 990, 64, 24],
    }).png,
  );
  for (let i = 0; i < 24; i++)
    assert.deepEqual(
      tile.data.slice(i * 256, i * 256 + 256),
      data.slice(
        ((i + 990) * width + 1000) * 4,
        ((i + 990) * width + 1064) * 4,
      ),
    );
  assert.throws(
    () =>
      s.execute("render_high_resolution", {
        name,
        size: 64,
        tile: [2, 2, 64, 64],
      }),
    /outside/,
  );
});
test("region retains original detail, coordinates and preview isolation", () => {
  const base64 = png(1800, 120, (x, y) =>
    x === 1001 && y > 10 && y < 80 ? black : white,
  );
  const s = store(),
    args = { name, base64, region: [950, 0, 100, 100], engine: "outline" };
  const img = s.execute("trace_region", args);
  assert.deepEqual(img.report.sampled, [100, 100]);
  assert.equal(s.files().length, 0);
  s.execute("trace_region", { ...args, dryRun: false });
  assert.doesNotMatch(s.get(name).svg, /transform=/);
  const p = decode(
    s.execute("render", { name, crop: args.region, size: 100 }).png,
  );
  assert.equal(p.data[(50 * 100 + 51) * 4 + 3], 255);
  assert.equal(p.data[(50 * 100 + 52) * 4 + 3], 0);
});
test("outline handles islands, holes and diagonal contacts", () => {
  const base64 = png(32, 32, (x, y) =>
    (x < 20 && y < 20 && !(x > 3 && x < 10 && y > 3 && y < 10)) ||
    (x === 20 && y === 20)
      ? black
      : white,
  );
  const s = store();
  const result = s.execute("trace_outline", {
    name,
    base64,
    size: 32,
    dryRun: false,
  });
  const img = decode(result.png);
  for (const [x, y, expected] of [
    [0, 0, 255],
    [7, 7, 0],
    [14, 10, 255],
    [20, 20, 255],
    [21, 21, 0],
  ])
    assert.equal(img.data[4 * (y * 32 + x) + 3], expected);
});
test("centerlines are open strokes and preserve junction branches", () => {
  const s = store();
  s.execute("trace_centerline", {
    name,
    base64: png(40, 40, (x, y) =>
      Math.abs(y - 20) <= 2 || Math.abs(x - 20) <= 2 ? black : white,
    ),
    strokeWidth: 5,
    dryRun: false,
  });
  const e = select(parse(s.get(name).svg), "path")[0];
  assert.equal(e.getAttribute("stroke-width"), "5");
  assert.equal(e.getAttribute("d").match(/M/g).length, 4);
  assert.doesNotMatch(e.getAttribute("d"), /Z/);
});
test("adaptive contrast, preprocessing modes and guided segmentation", () => {
  const s = store(),
    base64 = png(40, 40, (x, y) =>
      x > 5 && x < 35 && y > 5 && y < 35
        ? [90, 90, 90, 255]
        : [170, 170, 170, 255],
    );
  for (const preprocess of ["denoise", "sharpen", "auto", "contrast"]) {
    const m = s.execute("preprocess_image", { base64, preprocess });
    assert(
      m.adjustments[
        preprocess === "denoise"
          ? "smooth"
          : preprocess === "sharpen"
            ? "sharp"
            : "contrast"
      ],
    );
  }
  const seg = s.execute("segment_subject", {
    base64,
    foregroundSeeds: [[20, 20]],
  });
  assert.equal(seg.pixels, 29 * 29);
  const maskBase64 = png(40, 40, (x, y) => (x > 20 ? white : black));
  assert.equal(
    s.execute("segment_subject", { base64, maskBase64 }).pixels,
    19 * 40,
  );
  assert.throws(
    () => s.execute("segment_subject", { base64, foregroundSeeds: [[41, 1]] }),
    /outside/,
  );
  const adaptive = s.execute("trace_adaptive", {
    name,
    base64,
    engine: "outline",
  });
  assert(adaptive.report.adjustments.contrast);
});
test("gradient fit produces directly usable gradient operations", () => {
  const s = store('<rect width="100" height="100"/>');
  for (const mode of ["linear", "radial"]) {
    const base64 = png(81, 81, (x, y) => {
      const v = Math.round(
        255 *
          (mode === "linear"
            ? x / 80
            : Math.hypot(x - 40, y - 40) / Math.hypot(40, 40)),
      );
      return [v, 0, 255 - v, 255];
    });
    const { operation, rmse } = s.execute("reconstruct_gradient", { base64 });
    assert.equal(operation.mode, mode);
    assert(rmse < 3, rmse);
    s.execute("transaction", {
      ...a,
      operations: [{ ...operation, id: "shade", selector: "rect" }],
    });
  }
});
test("perceptual mapping covers stops, inline styles and protected paints", () => {
  near(lab(255, 255, 255)[0], 1);
  const s = store(
    '<defs><linearGradient id="g"><stop stop-color="#dd1100"/></linearGradient></defs><rect width="100" height="100" style="fill:#eeeeee;stroke:#1100cc"/>',
  );
  s.execute("map_palette", {
    ...save,
    palette: ["#ff0000", "#0000ff"],
    protect: ["#eeeeee"],
  });
  assert.match(s.get(name).svg, /fill:#eeeeee;stroke:#0000ff/);
  assert.match(s.get(name).svg, /stop-color="#ff0000"/);
});
test("font audit, assignment and outline preserve transform and paint", () => {
  const s = store(
    '<text id="label" transform="translate(5 2)" x="6" y="30" fill="#dd5511" font-family="Missing">Hello</text>',
  );
  const list = s.execute("list_fonts", { name });
  assert.equal(list.available.length, 12);
  assert.equal(list.missing.length, 1);
  assert.throws(() => s.execute("outline_text", a), /set_font/);
  s.execute("set_font", {
    ...save,
    family: "Lora",
    weight: 700,
    italic: true,
    fontSize: 18,
  });
  const before = s.execute("render", { name, size: 256 });
  s.execute("outline_text", { ...save, revision: 2 });
  assert.doesNotMatch(s.get(name).svg, /<text/);
  assert.match(s.get(name).svg, /aria-label="Hello"/);
  const stats = s.execute("validate_rendering", {
    name,
    size: 256,
    renderer: "fixture",
    referenceBase64: Buffer.from(before.png).toString("base64"),
  });
  assert(stats.percentChanged < 0.25, stats.percentChanged);
});
test("primitive recovery with negative control", () => {
  const s = store(
    '<path d="M1 1h20v25h-20Z"/><path d="M10 50A20 20 0 1 1 50 50A20 20 0 1 1 10 50Z"/><path d="M0 0L15 20H30Z"/>',
  );
  assert.deepEqual(
    s.execute("detect_primitives", f).found.map((x) => x.kind),
    ["rect", "circle"],
  );
  s.execute("reconstruct_shapes", save);
  assert.match(s.get(name).svg, /<circle/);
  assert.match(s.get(name).svg, /<rect/);
});
test("stroke expansion respects caps and creates fill paths", () => {
  const s = store(
    '<line x1="10" y1="30" x2="90" y2="30" stroke="#118844" stroke-width="6" stroke-linecap="round"/><rect width="5" height="6"/>',
  );
  s.execute("expand_appearance", { ...save, tolerance: 0.01 });
  const svg = s.get(name).svg;
  assert.match(svg, /fill="#118844"/);
  assert.doesNotMatch(svg, /<line|<rect/);
  assert(
    s.execute("compare", { name, mode: "diff", size: 256 }).percentChanged <
      0.5,
  );
  const dashed = store(
    '<path stroke="red" stroke-dasharray="2 2" d="M1 1H40"/>',
  );
  assert.throws(() => dashed.execute("expand_stroke", save), /dasharray/);
});
test("two-way bounded optimization retains corners and removes redundant nodes", () => {
  const s = store(
    '<path d="M0 0L5 0L10 0L15 0L20 0L25 0L30 0L35 0L40 0L45 0L50 0"/>',
  );
  const r = s.execute("optimize_to_tolerance", { ...save, tolerance: 0.25 });
  assert(r.nodesRemoved > 0);
  assert(r.maxBound <= 0.25);
  assert.throws(
    () => s.execute("optimize_to_tolerance", { ...save, tolerance: 0.25 }),
    /Stale/,
  );
});
test("repairs are explicit and preserve small intentional openings by default", () => {
  const s = store(
    '<rect width="10" height="10"/><rect width="10" height="10"/><circle r=".1"/><path d="M0 0L20 5L5 25L0 .1"/>',
  );
  assert.equal(s.execute("detect_artifacts", f).found.length, 3);
  assert.equal(
    s.execute("repair_artifacts", {
      ...save,
      removeDuplicates: true,
      removeSpecks: true,
    }).changed,
    2,
  );
  assert.match(s.get(name).svg, /L0 .1"/);
  assert.equal(
    s.execute("repair_artifacts", { ...save, revision: 2, closeGaps: true })
      .changed,
    1,
  );
});
test("trace metrics and independent reference comparison reject size mismatch", () => {
  const s = store(),
    base64 = png(64, 64, (x, y) => (x < 32 ? black : [0, 0, 0, 0]));
  s.execute("trace_outline", { name, base64, dryRun: false });
  const result = s.execute("evaluate_trace", { name, size: 64 });
  near(result.ssim, 1);
  near(result.edgeF1, 1);
  near(result.rmse, 0);
  assert(result.passed);
  assert.throws(
    () =>
      s.execute("validate_rendering", {
        name,
        renderer: "browser",
        size: 48,
        referenceBase64: base64,
      }),
    /dimensions/,
  );
  const fail = s.execute("validate_rendering", {
    name,
    renderer: "browser",
    size: 64,
    referenceBase64: png(64, 64, () => white),
  });
  assert(!fail.passed);
  assert(fail.meanAlphaError > 100);
});
test("region scoring excludes unrelated content and keeps source pixels aligned", () => {
  const s = store(),
    base64 = png(160, 100, (x, y) => (x < 105 ? black : [0, 0, 0, 0]));
  const region = [80, 10, 50, 50];
  s.execute("trace_region", {
    name,
    base64,
    region,
    engine: "outline",
    dryRun: false,
  });
  assert(!s.execute("evaluate_trace", { name, size: 160 }).passed);
  const report = s.execute("evaluate_trace", { name, size: 50, region });
  assert.equal(report.changedPixels, 0);
});
test("all new mutating tools respect layer locks and draft revisions", () => {
  const s = store(
    '<g id="locked" data-locked="true"><path d="M5 5H50V50H5Z" fill="#dd1111"/></g>',
  );
  assert.throws(() => s.execute("reconstruct_shapes", save), /Unlock layer/);
  assert.throws(
    () => s.execute("map_palette", { ...save, palette: ["#00ff00"] }),
    /Unlock layer/,
  );
  assert.equal(s.history(name).length, 1);
});
test("high-resolution export is PNG-only and preserves appearance across strips", () => {
  const s = store(
    '<defs><linearGradient id="grad" x2="0" y2="1"><stop offset="0" stop-color="#ff0000"/><stop offset="1" stop-color="#0000ff"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#grad)"/>',
  );
  const data = decode(
    Buffer.from(
      s.execute("export_artwork", { name, format: "png", size: 1400 }).base64,
      "base64",
    ),
  ).data;
  for (const y of [0, 500, 920, 1399]) {
    const i = y * 4 * 1400;
    near(data[i + 2], (255 * y) / 1400, 1);
    assert.equal(data[i + 3], 255);
  }
  assert.throws(
    () => s.execute("export_artwork", { name, format: "webp", size: 1400 }),
    /Only PNG/,
  );
});

test("tile culling keeps strokes, transformed fills and curves crossing the tile", () => {
  const s = store(
    '<path fill="red" d="M1 1L4 1L4 4Z"/><path fill="blue" d="M1 2Q50 98 99 2Z"/><path stroke="#00ff00" stroke-width="6" d="M0 39H100"/><g transform="translate(42 45)"><path d="M0 0L16 0L16 10Z"/></g>',
  );
  // The previous renderer's decoded RGBA bytes for this tile. A crop of a
  // separate full render has slightly different curve antialiasing.
  const { data } = decode(
    s.execute("render_high_resolution", {
      name,
      size: 800,
      tile: [320, 320, 160, 160],
    }).png,
  );
  assert.equal(
    createHash("sha256").update(data).digest("hex"),
    "ae9d77c32c57d769d3fad3d1995fc9854777ac96efab95bc191bf822a518eb28",
  );
});
