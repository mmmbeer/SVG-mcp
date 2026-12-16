import assert from "node:assert/strict";
import test from "node:test";
import { apply, measure } from "../src/vector.js";
import { parse, inspect } from "../src/svg.js";
import { trace, render, setup } from "../src/images.js";
import { encode, decode } from "fast-png";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const sample =
  '<svg width="2in" height="1in" viewBox="0 0 144 72"><path d="M0 0 H70"/><path d="M70.72 0 C75 0 86 15 120 15"/></svg>';
const nick = { action: "resize_nicks", fromIn: 0.01, toIn: 0.02 };
test("measures physical gaps and trims curve without a second edit", () => {
  const { svg, results } = apply(sample, [nick]);
  assert.equal(results[0].gaps, 1);
  const [, a, b] = inspect(svg).elements;
  assert(
    Math.abs(Math.hypot(b.start.x - a.end.x, b.start.y - a.end.y) / 72 - 0.02) <
      1e-8,
  );
  assert.equal(apply(svg, [nick]).results[0].gaps, 0);
});
test("rejects ambiguous geometry, unsafe scale and transforms", () => {
  assert.throws(
    () =>
      apply(sample.replace("</svg>", '<path d="M70.72 0 L120 0"/></svg>'), [
        nick,
      ]),
    /Ambiguous/,
  );
  assert.throws(() => apply(sample.replace("1in", "2in"), [nick]), /scale/);
  assert.throws(
    () => apply(sample.replace("<path", '<path transform="scale(2)"'), [nick]),
    /transform/,
  );
});
test("sorts closed arc paths and primitives while preserving other slots", () => {
  const { svg, results } = apply(
    '<svg><circle r="40"/><rect/><path d="M0 5A5 5 0 1 0 10 5A5 5 0 1 0 0 5Z"/><circle r="8"/></svg>',
    [{ action: "sort_circles" }],
  );
  assert.deepEqual(
    parse(svg).nodes.map((e) => e.tagName),
    ["svg", "path", "rect", "circle", "circle"],
  );
  assert.equal(results[0].circles, 3);
});
test("path boolean, grouping, transformation, node updates", () => {
  const { svg } = apply(
    '<svg><rect width="100" height="100" id="base"/><circle cx="50" cy="50" r="20"/></svg>',
    [
      {
        action: "boolean",
        selector: "#base",
        mode: "difference",
        other: "circle",
      },
      { action: "path", selector: "#base", matrix: [2, 0, 0, 2, 0, 0] },
      { action: "group", selector: "#base", attributes: { id: "mark" } },
    ],
  );
  assert(Math.abs(Math.abs(measure(svg, "path").area) - 34972) < 5);
  const m = apply(svg, [
    { action: "node", selector: "path", index: 0, point: [1, 2] },
  ]);
  assert.deepEqual(measure(m.svg, "path").nodes[0].point.slice(-2), [1, 2]);
});
test("only allows inert vector markup", () => {
  for (const src of [
    "<script/>",
    "<foreignObject/>",
    '<image href="https://example.com"/>',
    '<rect onload="x"/>',
    '<path d="M 5"/>',
    '<g style="fill:url(https://example.com)"/>',
    '<rect id="a"/><rect id="a"/>',
  ])
    assert.throws(() => parse("<svg>" + src + "</svg>"));
});
test("traces real PNG, renders and compares revisions", async () => {
  await setup(
    readFileSync(require.resolve("@resvg/resvg-wasm/index_bg.wasm")),
    readFileSync(
      require.resolve("@expo-google-fonts/inter/400Regular/Inter_400Regular.ttf"),
    ),
  );
  const data = new Uint8Array(32 * 32 * 4).fill(255);
  for (let i = 0; i < 1024; i++)
    if (Math.hypot((i % 32) - 16, Math.floor(i / 32) - 16) < 10)
      data.fill(0, i * 4, i * 4 + 3);
  const base64 = Buffer.from(encode({ width: 32, height: 32, data })).toString(
    "base64",
  );
  const item = trace({ base64, threshold: 128 });
  assert.equal(item.paths, 1);
  const img = decode(render(item, { size: 64 }).png);
  assert(img.data[(32 * 64 + 32) * 4 + 3] === 255 && img.data[3] === 0);
  assert.equal(render(item, { size: 64 }, item).changedPixels, 0);
  assert(
    render(item, { size: 64 }, { svg: '<svg viewBox="0 0 32 32"/>' })
      .changedPixels > 0,
  );
  assert.equal(
    render(item, { size: 64, mode: "split" }, { ...item, sourceOnly: true })
      .width,
    131,
  );
});
test("recolors gradient stops and inline paint, then bakes path transforms", () => {
  const svg =
    '<svg><defs><linearGradient id="g"><stop stop-color="#fd0"/></linearGradient></defs><path d="M0 0L3 4" style="stroke: #FD0;fill:url(#g)"/></svg>';
  const r = apply(svg, [
    { action: "recolor", from: "#fd0", to: "#abcd01" },
    { action: "transform", selector: "path", value: "translate(10 15)" },
    { action: "bake", selector: "path" },
  ]);
  assert.equal(r.results[0].matches, 2);
  assert.deepEqual(inspect(r.svg).elements.at(-1).end, { x: 13, y: 19 });
  assert.throws(() => parse('<svg><use href="file.svg#x"/></svg>'));
});
test("self-contained CSS and symbols, with cycles and remote resources rejected", () => {
  const svg =
    '<svg><style>.cls-1{fill:#ae5;stroke:#fff}</style><defs><symbol id="tile"><rect class="cls-1" width="4" height="4"/></symbol></defs><use href="#tile"/></svg>';
  assert.match(
    apply(svg, [{ action: "recolor", from: "#ae5", to: "#000" }]).svg,
    /fill:#000/,
  );
  assert.throws(
    () => parse('<svg><g id="a"><use href="#a"/></g></svg>'),
    /Circular/,
  );
  assert.throws(() =>
    parse("<svg><style>.a{fill:url(https://example.org)}</style></svg>"),
  );
});
