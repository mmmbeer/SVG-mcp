import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { encode, decode } from "fast-png";
import { unzipSync } from "fflate";
import { parse, select } from "../src/svg.js";
import { Store } from "../src/workspace.js";
import { setup } from "../src/images.js";
import { approve, session, newKey } from "../src/access.js";
import { versions } from "../public/review.js";
const req = createRequire(import.meta.url);
await setup(
  readFileSync(req.resolve("@resvg/resvg-wasm/index_bg.wasm")),
  readFileSync(
    req.resolve("@expo-google-fonts/inter/400Regular/Inter_400Regular.ttf"),
  ),
);
const name = "test.svg",
  f = { name, revision: 1 },
  a = { ...f, size: 96 },
  canvas = '<svg viewBox="0 0 100 100" width="1in" height="1in">';
const box = '<rect id="r" width="60" height="100" fill="#113355"/>',
  circle = '<circle id="c" cx="60" cy="50" r="25" fill="#ff3355"/>';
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
test("approval binds browser, scope, workspace and time", async () => {
  const now = Date.now(),
    key = "rs_" + "a".repeat(64) + "_" + now + "_" + newKey().slice(3);
  const { grant } = await session(key);
  assert.notEqual(grant, (await session(key, { "openai/session": "b" })).grant);
  const state = { fingerprint: "a", grants: [] };
  assert.throws(() => approve(state, "b", grant));
  assert.throws(() => approve(state, "a", grant, now + 600001));
  const accepted = approve(state, "a", grant);
  assert.throws(() => approve(accepted, "a", grant));
  assert.equal(accepted.grants[0].expires, now + 86400000);
});
test("draft before first save, private preview, stale protection", () => {
  const s = store(),
    svg = canvas + box + "</svg>";
  assert.ok(s.execute("preview_svg", { svg, size: 64 }).png);
  assert.equal(s.files().length, 0);
  const draft = s.execute("publish_draft", {
    name,
    revision: 0,
    svg,
    size: 64,
  }).draft;
  assert.equal(
    versions({ history: [], drafts: s.drafts(name) })[0].revision,
    -draft,
  );
  assert.equal(s.files()[0].draft, draft);
  assert.deepEqual(Object.keys(unzipSync(s.zip([name]))), []);
  s.execute("commit_draft", { name, revision: 0, draft });
  assert.equal(s.files()[0].draft, null);
  assert.throws(() => s.execute("commit_draft", { ...f, draft }));
});
test("checkpoints, sibling branch, stable IDs, selective restore and transactions", () => {
  const s = store("<g>" + box + circle + "</g>"),
    id = parse(s.get(name).svg).nodes[1].getAttribute("id");
  s.execute("checkpoint", { ...f, label: "Original" });
  assert.equal(s.history(name)[0].checkpoint, "Original");
  s.execute("branch", { ...f, as: "b.svg" });
  const operations = [
    { action: "set", selector: "#r", attributes: { fill: "red" } },
    { action: "manage_transparency", selector: "#c", opacity: 0.5 },
  ];
  assert.ok(s.execute("transaction", { ...a, operations }).png);
  assert.equal(s.history(name).length, 1);
  assert.throws(() =>
    s.execute("transaction", {
      ...a,
      dryRun: false,
      operations: [...operations, { action: "remove", selector: "#missing" }],
    }),
  );
  assert.equal(s.history(name).length, 1);
  s.execute("transaction", { ...a, dryRun: false, operations });
  assert.equal(s.execute("diff_elements", { name, from: 1 }).total, 2);
  assert.equal(parse(s.get(name).svg).nodes[1].getAttribute("id"), id);
  s.execute("restore_element", {
    name,
    revision: 2,
    selector: "#r",
    from: 1,
    dryRun: false,
  });
  assert.equal(s.execute("diff_elements", { name, from: 1 }).total, 1);
  assert.equal(s.get("b.svg").svg, s.get(name, 1).svg);
});
test("overlap silhouette, inset and exact final dimensions with actual cut gaps", () => {
  const s = store(
    '<g id="art" transform="translate(10 20)">' +
      box +
      '<rect x="40" width="60" height="100"/></g>',
  );
  const base = {
    ...a,
    selector: "#art",
    output: { layer: "Outline" },
    join: "miter",
  };
  const r = s.execute("create_offset_path", {
    ...base,
    offset: 0.0625,
    finalHeight: 1.5,
    nicks: { width: 0.02, spacing: 3, placement: "avoid_corners" },
    dryRun: false,
  });
  near(r.dimensions.height, 1.5);
  near(r.perimeter, 6);
  assert.equal(r.nicks[0].locations.length, 2);
  near(
    s.execute("measure_geometry", { name, selector: "#Outline" }).perimeter,
    5.96,
  );
  const inset = s.execute("offset_path", {
    ...base,
    revision: 2,
    offset: -0.1,
    output: { layer: "Inset" },
  });
  near(inset.dimensions.width, 1.175);
});
test("closed contours preserve holes on request and bevel is distinct from miter", () => {
  const s = store(
    '<path fill-rule="evenodd" d="M0 0H100V100H0ZM20 20H80V80H20Z"/>',
  );
  near(
    s.execute("extract_silhouette", { ...a, ignoreInteriorHoles: false })
      .perimeter,
    6.4,
  );
  near(s.execute("extract_silhouette", a).perimeter, 4);
  near(
    s.execute("offset_path", { ...a, join: "bevel", offset: 0.1 }).perimeter,
    4 + 0.4 * Math.SQRT2,
  );
  assert.throws(() => s.execute("offset_path", { ...a, offset: -0.8 }));
});
test("physical sizing, samples, cross-seam and open path nicks", () => {
  const s = store(box + '<path id="p" d="M0 0H100"/>');
  near(
    s.execute("set_physical_size", { ...a, height: 25.4, units: "mm" }).width,
    25.4,
  );
  const [sample] = s.execute("sample_path", {
    name,
    selector: "#p",
    distances: [0.2],
  }).samples;
  near(sample.point[0], 0.2);
  near(sample.tangent[0], 1);
  for (const [selector, positions, target] of [
    ["#r", [0], 3.18],
    ["#p", [0.5], 0.98],
  ]) {
    const r = s.execute("create_nicks", {
      ...a,
      selector,
      positions,
      width: 0.02,
    });
    near(r.nicks[0].cutLength, target);
  }
});
test("intersections, duplicates, clearances, distance and centroid", () => {
  const s = store(
    box +
      '<path id="q" d="M65 0V100"/><path d="M65 0V100"/><path d="M10 5L90 90L10 90L90 5Z"/>',
  );
  const result = s.execute("validate_geometry", { name, minClearance: 0.1 });
  assert.ok(result.intersections.find((h) => h.kind === "self"));
  assert.ok(result.duplicates.length && result.clearances.length);
  const r = s.execute("measure_geometry", {
    name,
    selector: "#r",
    other: "#q",
  });
  near(r.distance, 0.05);
  near(r.area, 0.6);
  near(r.centroid[0], 0.3);
});
test("split, join, fillet, distribute, curve fitting and sheet packing", () => {
  const s = store(
    '<path id="a" d="M0 0H50"/><path d="M50.1 0H100"/>' + box + circle,
  );
  near(
    s.execute("split_path", { ...a, selector: "#a", points: [[0.2, 0]] })
      .lengths[0],
    0.2,
  );
  near(
    s.execute("join_paths", { ...a, selector: "path", tolerance: 0.002 })
      .length,
    1,
  );
  assert.ok(
    s.execute("round_corners", { ...a, selector: "#r", radius: 0.03 })
      .lengths[0] < 3.2,
  );
  assert.equal(
    s.execute("distribute_along_path", {
      ...a,
      selector: "#a",
      source: "#c",
      count: 3,
    }).distances.length,
    3,
  );
  assert.equal(
    s.execute("fit_curves", { ...a, selector: "#a", tolerance: 0.001 }).paths,
    1,
  );
  assert.equal(
    s.execute("nest_artwork", {
      ...a,
      selector: "path",
      sheetWidth: 2,
      sheetHeight: 2,
    }).placements.length,
    2,
  );
});
test("layer locks cover direct edits and replacements and allow explicit unlock", () => {
  const s = store('<g id="art">' + box + "</g>");
  s.execute("manage_layers", {
    ...a,
    selector: "#art",
    mode: "lock",
    dryRun: false,
  });
  assert.throws(
    () => s.execute("replace_svg", { name, revision: 2, svg: "<svg/>" }),
    /Unlock/,
  );
  assert.throws(
    () =>
      s.execute("edit", {
        name,
        revision: 2,
        operations: [{ action: "remove", selector: "#r" }],
      }),
    /Unlock/,
  );
  s.execute("manage_layers", {
    ...a,
    revision: 2,
    selector: "#art",
    mode: "unlock",
    dryRun: false,
  });
  assert.equal(s.get(name).revision, 3);
});
test("fixed paints, gradient, mask, constrained shading and cleanup", () => {
  const s = store(box + circle + '<path d="M0 0H30"/><path d="M0 0H30"/>');
  assert.equal(s.execute("clean_artwork", a).removed, 1);
  assert.equal(
    s.execute("generate_shading", {
      ...a,
      selector: "#r",
      shadow: "#111111",
      highlight: "#ffffff",
      dx: 4,
      dy: 5,
    }).bands,
    2,
  );
  const operations = [
    { action: "quantize_palette", palette: ["#000000", "#ffffff"] },
    {
      action: "edit_gradient",
      selector: "#r",
      id: "grad",
      mode: "linear",
      stops: [
        { offset: 0, color: "#aa0000" },
        { offset: 1, color: "#0000aa" },
      ],
    },
    {
      action: "create_mask",
      mode: "clip",
      source: "#c",
      selector: "#r",
      id: "window",
    },
  ];
  s.execute("transaction", { ...a, operations, dryRun: false });
  const r = one("#r");
  function one(selector) {
    return select(parse(s.get(name).svg), selector)[0];
  }
  assert.equal(r.getAttribute("clip-path"), "url(#window)");
  assert.equal(r.getAttribute("fill"), "url(#grad)");
});
test("region selection, foreground and fixed-palette alpha tracing", () => {
  const s = store(),
    data = new Uint8Array(32 * 32 * 4).fill(255);
  for (let x = 8; x < 24; x++)
    for (let y = 8; y < 24; y++) data.set([178, 4, 17, 128], (y * 32 + x) * 4);
  const base64 = Buffer.from(encode({ data, width: 32, height: 32 })).toString(
    "base64",
  );
  const mask = s.execute("segment_image", {
    base64,
    mode: "connected",
    seed: [12, 12],
  });
  assert.equal(mask.pixels, 256);
  for (const tool of ["trace_subject", "trace_region"]) {
    const result = s.execute(tool, {
      base64,
      name: tool + ".svg",
      size: 32,
      dryRun: false,
      palette: ["#ff0000"],
      alphaLevels: 255,
      ...(tool === "trace_region" ? { region: [8, 8, 16, 16] } : {}),
    });
    const image = decode(result.png);
    assert.equal(image.data[3], 0);
    const center = 4 * (16 * 32 + 16);
    near(image.data[center + 3], 128, 1.1);
    assert.equal(image.data[center], 255);
    assert.match(s.get(tool + ".svg").svg, /rgb\(255,0,0\)/);
  }
});
test("solid print vectors, symbol namespaces and physical DXF", () => {
  const s = store(box + circle);
  const file = (format, opts = {}) =>
    Buffer.from(
      s.execute("export_artwork", { name, format, ...opts }).base64,
      "base64",
    ).toString();
  assert.match(file("pdf", { vectorOnly: true }), /MediaBox \[0 0 72 72\]/);
  assert.match(file("eps", { vectorOnly: true }), /curveto/);
  assert.match(file("dxf"), /25.4/);
  s.execute("branch", { name, as: "branch.svg" });
  assert.equal(
    select(parse(file("symbol", { additionalNames: ["branch.svg"] })), "symbol")
      .length,
    2,
  );
});
test("PDF preserves overlapping elements under isolated group opacity", () => {
  const s = store('<g opacity=".65">' + box + circle + "</g>");
  const pdf = Buffer.from(
    s.execute("export_artwork", { name, format: "pdf", vectorOnly: true })
      .base64,
    "base64",
  ).toString();
  assert.match(pdf, /\/Subtype \/Form/);
  assert.match(pdf, /\/ca 0.65/);
  assert.doesNotMatch(pdf, /\/Subtype \/Image/);
  assert.throws(() =>
    s.execute("export_artwork", { name, format: "eps", vectorOnly: true }),
  );
});
test("in-place nicks remove the original unbroken path and retain its identifier", () => {
  const s = store('<path id="cut" d="M0 20H100" fill="none" stroke="#000"/>');
  s.execute("create_nicks", {
    ...a,
    selector: "#cut",
    width: 0.02,
    positions: [0.3, 0.6],
    replaceOriginal: true,
    dryRun: false,
  });
  assert.equal(select(parse(s.get(name).svg), "path").length, 1);
  near(
    s.execute("measure_geometry", { name, selector: "#cut" }).perimeter,
    0.96,
  );
});

test("shared previews promote validated bytes once and private previews stay private", (t) => {
  const s = store(box);
  const paint = {
    action: "set",
    selector: "#r",
    attributes: { fill: "#123456" },
  };
  const args = { ...a, operations: [paint] };
  const hidden = s.execute("preview_edit", { ...args, showInReview: false });
  assert.equal(hidden.commit, undefined);
  assert.equal(s.drafts(name).length, 0);
  const first = s.execute("preview_edit", args);
  const again = s.execute("preview_edit", { ...args, size: 128 });
  assert.equal(again.draft, first.draft);
  assert.equal(s.drafts(name).length, 1);
  assert.deepEqual(first.commit, {
    tool: "commit_draft",
    arguments: { ...f, draft: first.draft },
  });
  const svg = s.draft(name, first.draft);
  const spy = t.mock.method(s, "body");
  const result = s.execute(first.commit.tool, first.commit.arguments);
  assert.equal(spy.mock.callCount(), 0);
  assert.equal(result.revision, 2);
  assert.equal(s.get(name).svg, svg);
  assert.equal(s.metadata(name).bytes, Buffer.byteLength(svg));
  assert.equal(s.metadata(name).elements, parse(svg).nodes.length);
  assert.throws(
    () => s.execute(first.commit.tool, first.commit.arguments),
    /Stale/,
  );
  const next = { ...args, revision: 2 };
  const proposed = s.execute("transaction", { ...next, showInReview: true });
  const saved = s.execute("commit_draft", proposed.commit.arguments);
  assert.equal(saved.changed, false);
  assert.equal(
    s.execute("transaction", { ...next, dryRun: false }).revision,
    2,
  );
  assert.equal(s.history(name).length, 2);
});

test("a repeated raw upload preserves generated identifiers and checkpoints", () => {
  const s = store(box);
  const svg = canvas + circle + "</svg>";
  const result = s.execute("replace_svg", { ...f, svg });
  assert.equal(result.revision, 2);
  const previous = s.get(name);
  s.execute("checkpoint", { name, revision: 2, label: "Print" });
  assert.equal(
    s.execute("replace_svg", { name, revision: 2, svg }).changed,
    false,
  );
  assert.equal(
    s.execute("restore", { name, revision: 2, from: 2 }).changed,
    false,
  );
  assert.deepEqual(s.get(name), previous);
  assert.equal(s.history(name)[0].checkpoint, "Print");
});

test("large edit results are compact with explicit access to full details", () => {
  const s = store(box);
  const operations = Array.from({ length: 30 }, () => ({
    action: "set",
    selector: "#r",
    attributes: { fill: "#abcdef" },
  }));
  const result = (detail) =>
    s.execute("edit", { ...f, operations, detail }).files[0];
  assert.equal(result().resultsOmitted, true);
  assert.equal(result("summary").operationCount, 30);
  assert.equal(result("full").results.length, 30);
  const page = s.execute("inspect", { name, limit: 1 });
  assert.equal(page.revision, 1);
  assert.equal(page.nextOffset, 1);
  assert.equal(
    s.execute("inspect", { name, offset: page.nextOffset }).nextOffset,
    undefined,
  );
});
