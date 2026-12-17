import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { encode, decode } from "fast-png";
import { parse, select } from "../src/svg.js";
import { Store } from "../src/workspace.js";
import { setup } from "../src/images.js";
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
import { actions } from "../src/schemas.js";
import { views, extraActions } from "../src/capabilities.js";
import { price } from "../src/limits.js";
const art =
  '<rect id="body" x="10" y="10" width="60" height="60" fill="#ff0000"/><rect id="eye" x="30" y="30" width="20" height="20" fill="#ffffff"/><rect id="shade" x="40" y="30" width="10" height="20" fill="#333333"/>';
const line =
  '<path id="line" d="M10 70 L50 30 L90 70" fill="none" stroke="#000"/>';
const op = (action, params, selector = "#line") => ({
  action,
  params,
  ...(selector ? { selector } : {}),
});
const set = (selector, attributes) => ({ action: "set", selector, attributes });
const tx = (s, operations, opts = {}) =>
  s.execute("transaction", { ...a, operations, dryRun: false, ...opts });
const inspect = (s, opts) => s.execute("inspect", { name, ...opts });
const el = (s, id) => parse(s.get(name).svg).ids.get(id);
test("operation discovery includes executable examples for all advanced edits", () => {
  const s = store(art);
  const all = s.execute("workspace", { capabilities: true }).capabilities;
  for (const schema of extraActions) {
    const operation = schema.shape.action.value;
    assert(all.some((item) => item.name === operation));
    const { example, input } = s.execute("workspace", {
      operation,
    }).capabilities;
    assert(input.properties.params);
    assert.deepEqual(actions.parse(example), example);
  }
  assert(
    s
      .execute("workspace", { search: "brush" })
      .capabilities.some((o) => o.name === "apply_brush"),
  );
  assert.throws(() => s.execute("workspace", { operation: "unknown" }));
  assert.throws(() =>
    tx(s, [op("apply_brush", { width: 1, brush: "ink", invalid: 1 })]),
  );
});
test("inspection modes return actual PNGs without mutating the document", () => {
  const s = store(art + line),
    initial = s.get(name).svg;
  for (const view of views) {
    const result = s.execute("render", {
      ...a,
      view,
      selector: view === "regions" ? "rect" : "#line",
    });
    assert.equal(decode(result.png).width, result.width, view);
    if (view === "node_map") assert.equal(result.labels.length, 3);
    if (view === "regions") assert(result.labels.length >= 3);
  }
  const sheet = s.execute("render", {
    ...a,
    view: "contact_sheet",
    sizes: [16, 32],
    backgrounds: ["#000000", "#ffffff"],
  });
  assert.equal(sheet.width, 192);
  assert.equal(sheet.height, 192);
  assert.deepEqual([...decode(sheet.png).data.slice(0, 4)], [0, 0, 0, 255]);
  assert.equal(s.get(name).svg, initial);
  assert.equal(
    inspect(s, { paint: "#ffffff", region: [30, 30, 1, 1] }).elements[0].id,
    "eye",
  );
});
test("visibility accounts for stacked alpha, transforms, display, mask and clipping", () => {
  const s = store(
    art +
      '<defs><clipPath id="clip"><rect width="10" height="20"/></clipPath><mask id="mask"><rect width="20" height="20" fill="#fff" opacity=".5"/></mask></defs><g transform="translate(75 75)"><rect id="partial" width="20" height="20" clip-path="url(#clip)" mask="url(#mask)"/></g><circle id="hidden" r="8" display="none"/>',
  );
  const fraction = (selector) =>
    inspect(s, { analysis: "visibility", selector, proofSize: 100 })
      .visibility[0].visibleFraction;
  assert.equal(fraction("#eye"), 0.5);
  assert(Math.abs(fraction("#partial") - 0.25) < 0.02);
  assert.equal(fraction("#hidden"), 0);
  tx(s, [set("#shade", { opacity: 0.5 })]);
  assert(Math.abs(fraction("#eye") - 0.75) < 0.01);
});
test("a failed visual guard rejects saves and shared drafts while a dry run reports the reason", () => {
  const s = store(art),
    operations = [set("#shade", { x: 30, width: 20 })];
  const checks = [
    { selector: "#eye", minimumVisibility: 0.4 },
    { selector: "#eye", centeredOn: "#body", containedWithin: "#body" },
    { preserve: "viewBox" },
    { preserve: "element", selector: "#body" },
  ];
  const report = tx(s, operations, {
    checks,
    dryRun: true,
    proofSize: 100,
  }).checks;
  assert(!report.passed);
  assert(report.results.slice(1).every((r) => r.passed));
  assert.throws(() => tx(s, operations, { checks }), /checks failed/);
  assert.throws(
    () => tx(s, operations, { checks, dryRun: true, showInReview: true }),
    /failing/,
  );
  assert.equal(s.get(name).revision, 1);
  assert.equal(s.drafts(name).length, 0);
  tx(s, [set("#shade", { fill: "#ababab" })], { checks, proofSize: 100 });
  const r = inspect(s, {
    beforeRevision: 1,
    proofSize: 100,
    checks: [
      { preserve: "outside", region: [40, 30, 10, 20] },
      { preserve: "silhouette" },
      { preserve: "palette" },
      { preserve: "pixels" },
    ],
  });
  assert.deepEqual(
    r.checks.results.map((v) => v.passed),
    [true, true, false, false],
  );
});
test("symmetry scores distinguish mirrored silhouettes from asymmetric marks", () => {
  const s = store(art + line);
  const scores = inspect(s, {
    selector: "#body",
    analysis: "symmetry",
    proofSize: 100,
  }).symmetry;
  assert.equal(scores.vertical, 1);
  assert.equal(scores.rotation180, 1);
  assert(
    inspect(s, { selector: "#line", analysis: "symmetry", proofSize: 100 })
      .symmetry.horizontal < 0.5,
  );
});
test("persistent alignment survives later edits and respects locked layers", () => {
  const s = store(art);
  const rule = { target: "#shade", reference: "#body", type: "center_on_axis" };
  tx(s, [
    op("apply_constraints", { constraints: [rule], persist: true }, null),
  ]);
  assert.equal(
    s.execute("measure", { name, selector: "#shade" }).bounds[0],
    35,
  );
  tx(s, [set("#body", { x: 20 })], { revision: 2 });
  assert.equal(
    s.execute("measure", { name, selector: "#shade" }).bounds[0],
    45,
  );
  assert.equal(
    inspect(s, { analysis: "library" }).library.constraints.length,
    1,
  );
  assert.throws(
    () =>
      tx(store(art.replace('id="shade"', 'id="shade" data-locked="true"')), [
        op("apply_constraints", { constraints: [rule] }, null),
      ]),
    /Unlock/,
  );
});
test("edit handles, pin nodes during local smoothing and fit original raster edges", () => {
  const s = store(line);
  tx(s, [
    op("edit_curve_nodes", {
      nodes: [{ index: 1, type: "symmetric", handleOut: [9, 2] }],
    }),
  ]);
  const nodes = () => s.execute("measure", { name, selector: "#line" }).nodes;
  assert.deepEqual(nodes()[1].handleIn, [-9, -2]);
  tx(s, [op("refine_region", { region: [40, 10, 20, 30] })], { revision: 2 });
  assert.deepEqual(nodes()[0].point, [10, 70]);
  assert.equal(nodes()[1].handleOut[1], 0);
  const data = new Uint8Array(40000);
  for (let i = 0; i < 10000; i++) if (i % 100 > 53) data[i * 4 + 3] = 255;
  s.sql.exec(
    "INSERT INTO originals VALUES(?,?)",
    name,
    encode({ width: 100, height: 100, data }),
  );
  tx(s, [op("refine_region", { region: [40, 10, 20, 30], sourceRadius: 10 })], {
    revision: 3,
  });
  assert(nodes()[1].point[0] > 50);
});
test("shape builder preview and commit agree on separated regions", () => {
  const s = store(
    '<rect x="10" width="30" height="30"/><rect x="20" width="10" height="40"/>',
  );
  const regions = inspect(s, { selector: "rect", analysis: "regions" }).regions;
  assert.equal(regions.length, 4);
  const i = regions.find((r) => r.inputs.length === 2).index;
  tx(s, [
    op(
      "shape_builder",
      { keep: [i], id: "cross", fill: "#ff00ff", preserveSources: true },
      "rect",
    ),
  ]);
  assert.equal(
    Math.abs(s.execute("measure", { name, selector: "#cross" }).area),
    300,
  );
  assert.equal(el(s, "cross").getAttribute("fill"), "#ff00ff");
});
test("width profiles and all brush presets produce closed filled paths", () => {
  for (const [action, params] of [
    [
      "variable_width_stroke",
      {
        profile: [
          [0, 0],
          [0.5, 6],
          [1, 0],
        ],
      },
    ],
    ...["ink", "calligraphy", "wave", "taper"].map((brush) => [
      "apply_brush",
      { brush, width: 5 },
    ]),
  ]) {
    const s = store(line);
    tx(s, [op(action, params)]);
    assert.match(el(s, "line").getAttribute("d"), /z$/i);
    assert.equal(el(s, "line").getAttribute("stroke"), "none");
    assert(
      Math.abs(s.execute("measure", { name, selector: "#line" }).area) > 5,
    );
  }
});
test("envelopes and live effects support add, reorder, update, remove and expand", () => {
  const s = store(line),
    effect = (mode, props) => op("apply_live_effect", { mode, ...props });
  tx(s, [
    op("warp_geometry", {
      corners: [
        [0, 0],
        [100, 0],
        [90, 90],
        [10, 90],
      ],
    }),
  ]);
  const original = el(s, "line").getAttribute("d");
  tx(
    s,
    [
      effect("add", { effect: { type: "rotate", degrees: 20 } }),
      effect("add", { effect: { type: "scale", x: 1, y: 2 } }),
      effect("reorder", { index: 1, to: 0 }),
      effect("update", { index: 1, effect: { type: "mirror", axis: "y" } }),
    ],
    { revision: 2 },
  );
  assert.notEqual(el(s, "line").getAttribute("d"), original);
  tx(s, [effect("remove", { index: 0 }), effect("remove", { index: 0 })], {
    revision: 3,
  });
  assert.equal(el(s, "line").getAttribute("d"), original);
  tx(
    s,
    [
      effect("add", { effect: { type: "rotate", degrees: 20 } }),
      effect("expand", {}),
    ],
    { revision: 4 },
  );
  assert(!el(s, "line").hasAttribute("data-fw-effects"));
});
test("appearance stacks restore original geometry and paint", () => {
  const s = store(line);
  tx(s, [
    op("manage_appearance", {
      layers: [
        { paint: { stroke: "red" }, dx: 1 },
        { paint: { stroke: "blue" } },
      ],
    }),
  ]);
  assert.equal(el(s, "line").tagName, "g");
  tx(s, [op("manage_appearance", { restore: true })], { revision: 2 });
  assert.equal(el(s, "line").getAttribute("stroke"), "#000");
  assert.equal(el(s, "line").tagName, "path");
});
test("symbols stay linked until detached and pinned styles can be reused across files", () => {
  const s = store(art);
  tx(s, [
    op("manage_symbols", { mode: "define", id: "master" }, "#eye"),
    op(
      "manage_symbols",
      {
        mode: "place",
        id: "master",
        instance: "copy",
        transform: "translate(30 0)",
      },
      "svg",
    ),
    op(
      "manage_styles",
      { mode: "define", id: "ink", paint: { stroke: "blue" } },
      "#body",
    ),
    op("manage_styles", { mode: "apply", id: "ink" }, "#shade"),
  ]);
  assert.equal(el(s, "copy").getAttribute("href"), "#master");
  tx(
    s,
    [
      op("manage_symbols", { mode: "detach" }, "#copy"),
      op(
        "manage_styles",
        { mode: "define", id: "ink", paint: { stroke: "red" } },
        "#body",
      ),
    ],
    { revision: 2 },
  );
  assert.equal(el(s, "copy").tagName, "g");
  assert.equal(el(s, "shade").getAttribute("stroke"), "red");
  assert.equal(inspect(s, { analysis: "library" }).library.styles[0].id, "ink");
  s.save("other.svg", 1, canvas + line + "</svg>", "Other");
  tx(
    s,
    [
      op("manage_styles", { mode: "apply", id: "ink", fromFile: f }),
      op("manage_symbols", { mode: "place", id: "master", fromFile: f }, "svg"),
    ].map((x) => ({
      ...x,
      params: { ...x.params, fromFile: { name, revision: 2 } },
    })),
    { name: "other.svg" },
  );
  assert.match(s.get("other.svg").svg, /stroke="blue"/);
});
test("variants are isolated and recipes are workspace-scoped, immutable and revalidated", () => {
  const s = store(art),
    steps = [set("#body", { fill: "red" })];
  tx(s, steps, { saveRecipe: "style", dryRun: true });
  assert.throws(() => s.execute("workspace", { recipe: "style" }));
  tx(s, steps, { saveRecipe: "style" });
  assert.deepEqual(
    s.execute("workspace", { recipe: "style" }).operations,
    steps,
  );
  const recipe = op("apply_recipe", { id: "style" }, null);
  assert.throws(() => tx(store(art), [recipe]), /Unknown recipe/);
  assert.throws(
    () => tx(s, steps, { saveRecipe: "style", revision: 2 }),
    /already exists/,
  );
  const variants = ["blue", "green"].map((color) => ({
    name: color + ".svg",
    bindings: { red: color },
  }));
  tx(s, [recipe], { variants, revision: 2 });
  assert.equal(s.get(name).revision, 2);
  for (const color of ["blue", "green"])
    assert(s.get(color + ".svg").svg.includes('fill="' + color + '"'));
  assert.throws(
    () => tx(s, [recipe], { variants, revision: 2 }),
    /already exists/,
  );
  assert.throws(
    () =>
      tx(
        s,
        [
          op(
            "apply_recipe",
            { id: "style", bindings: { red: "url(https://example.org)" } },
            null,
          ),
        ],
        { revision: 2 },
      ),
    /External/,
  );
  assert(
    price("transaction", { operations: steps, variants })[1] >
      price("transaction", { operations: steps })[1],
  );
});
test("linked instances render master updates, detached instances keep their own geometry", () => {
  const s = store('<circle id="dot" cx="20" cy="20" r="10" fill="#ff0000"/>');
  tx(s, [
    op("manage_symbols", { mode: "define", id: "shared" }, "#dot"),
    op(
      "manage_symbols",
      {
        mode: "place",
        id: "shared",
        instance: "copy",
        transform: "translate(40 0)",
      },
      "svg",
    ),
  ]);
  const pixel = (x) =>
    Array.from(
      decode(s.execute("render", { name, size: 100 }).png).data.slice(
        4 * (2000 + x),
        4 * (2000 + x + 1),
      ),
    );
  assert.deepEqual(pixel(20), [255, 0, 0, 255]);
  assert.deepEqual(pixel(60), pixel(20));
  tx(
    s,
    [
      op("manage_symbols", { mode: "detach" }, "#copy"),
      set("#" + el(s, "shared").firstChild.getAttribute("id"), {
        fill: "#0000ff",
      }),
    ],
    { revision: 2 },
  );
  assert.deepEqual(pixel(20), [0, 0, 255, 255]);
  assert.deepEqual(pixel(60), [255, 0, 0, 255]);
});
test("persistent constraints sort dependencies and reject cycles", () => {
  const s = store(art);
  const first = { type: "center_on_axis", target: "#eye", reference: "#shade" };
  const second = {
    type: "center_on_axis",
    target: "#shade",
    reference: "#body",
    offset: 10,
  };
  const apply = (constraints) =>
    tx(s, [op("apply_constraints", { constraints, persist: true }, null)]);
  assert.throws(
    () => apply([first, { ...second, reference: "#eye" }]),
    /Cyclic/,
  );
  apply([first, second]);
  assert.equal(s.execute("measure", { name, selector: "#eye" }).bounds[0], 40);
});
test("inspection lists covering objects and discovery routes for non-edit operations", () => {
  const s = store(art);
  assert.deepEqual(
    inspect(s, { analysis: "visibility", selector: "#eye", proofSize: 100 })
      .visibility[0].occludedBy,
    ["shade"],
  );
  assert.equal(
    s.execute("workspace", { operation: "validate_preservation" }).capabilities
      .via,
    "inspect",
  );
  assert.equal(
    s.execute("workspace", { operation: "generate_variants" }).capabilities.via,
    "transaction",
  );
  assert.equal(
    s.execute("workspace", { operation: "render_contact_sheet" }).capabilities
      .via,
    "render",
  );
});
test("legacy tools also run advanced operations and recipes with limits and locks", () => {
  const s = store(line);
  const brush = op("apply_brush", { width: 4, brush: "ink" });
  assert(
    s.execute("preview_edit", {
      ...a,
      operations: [brush],
      showInReview: false,
    }).png,
  );
  tx(s, [set("#line", { stroke: "red" })], { saveRecipe: "red" });
  const operations = [
    op("apply_recipe", { id: "red", bindings: { red: "green" } }, null),
  ];
  s.execute("edit", { name, revision: 2, operations, dryRun: false });
  assert.equal(el(s, "line").getAttribute("stroke"), "green");
  assert.throws(
    () => tx(store('<g data-locked="true">' + line + "</g>"), [brush]),
    /Unlock/,
  );
  assert.throws(
    () =>
      tx(store(line), [
        op("variable_width_stroke", {
          profile: [
            [1, 2],
            [0, 5],
          ],
        }),
      ]),
    /ordered/,
  );
});
test("optimized outputs retain the evaluated appearance without editor state", () => {
  const s = store(line);
  tx(s, [
    op("apply_live_effect", {
      mode: "add",
      effect: { type: "rotate", degrees: 30 },
    }),
  ]);
  const exported = s.execute("export_artwork", {
    name,
    format: "optimized_svg",
  });
  const svg = Buffer.from(exported.base64, "base64").toString();
  assert(!svg.includes("data-fw-"));
  const before = s.execute("render", { name, size: 100 }).png;
  assert.deepEqual(s.execute("preview_svg", { svg, size: 100 }).png, before);
});
test("variant previews include all results, and one failing variant blocks the entire set", () => {
  const s = store(art);
  const options = {
    variants: [
      { name: "left.svg", bindings: { 40: 20 } },
      { name: "right.svg", bindings: { 40: 45 } },
    ],
  };
  const steps = [set("#shade", { x: 40 })];
  const proof = tx(s, steps, { ...options, dryRun: true });
  assert.equal(proof.columns, 2);
  assert.equal(proof.width, proof.cell * 2);
  assert.throws(
    () =>
      tx(s, steps, {
        ...options,
        checks: [{ selector: "#eye", minimumVisibility: 0.95 }],
      }),
    /checks failed/,
  );
  assert.equal(s.files().length, 1);
});
