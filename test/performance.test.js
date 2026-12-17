import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import { unzipSync } from "fflate";
import { encode } from "fast-png";
import jpeg from "jpeg-js";
import { Store } from "../src/workspace.js";
import { inlineArchive } from "../src/archive.js";
import { cacheArguments, ImageCache } from "../src/cache.js";
import { imageInfo, planImage } from "../src/memory.js";
import { region, raster } from "../src/images.js";
import { day, price, reserve, quotaError } from "../src/limits.js";
import { apply } from "../src/vector.js";
import { parse } from "../src/svg.js";

const name = "badge.svg";
const svg =
  '<svg viewBox="0 0 20 20"><rect id="r" width="10" height="10"/></svg>';
const paint = {
  action: "set",
  selector: "#r",
  attributes: { fill: "#ffeedd" },
};
function project() {
  const db = new DatabaseSync(":memory:");
  const store = new Store({
    exec(sql, ...args) {
      if (!args.length && !/^(SELECT|PRAGMA)/.test(sql)) return db.exec(sql);
      const rows = db.prepare(sql).all(...args);
      return { toArray: () => rows };
    },
  });
  store.save(name, 1, svg, "First");
  return store;
}

test("30 indexed paint changes use one parse and one serialization", (t) => {
  const s = project();
  const parser = t.mock.method(DOMParser.prototype, "parseFromString");
  const serializer = t.mock.method(
    XMLSerializer.prototype,
    "serializeToString",
  );
  const operations = Array.from({ length: 30 }, (_, i) => ({
    ...paint,
    attributes: { opacity: i / 30 },
  }));
  s.execute("edit", { name, revision: 1, operations });
  assert.equal(parser.mock.callCount(), 1);
  assert.equal(serializer.mock.callCount(), 1);
  assert.equal(s.metadata(name).revision, 1);
  assert.equal(s.metadata(name).bytes, Buffer.byteLength(s.get(name).svg));
});

test("ordered operations refresh indexes, check locks and reject invalid intermediate states", () => {
  const ops = [
    { action: "duplicate", selector: "#r", attributes: { id: "two" } },
    { action: "group", selector: "#two", attributes: { id: "layer" } },
    { action: "set", selector: "@3", attributes: { id: "three" } },
    { ...paint, selector: "#three" },
  ];
  const m = parse(apply(svg, ops).svg);
  assert.equal(m.ids.get("three").getAttribute("fill"), "#ffeedd");
  assert.equal(m.ids.get("three").parentNode, m.ids.get("layer"));
  assert.throws(
    () =>
      apply(svg, [
        ...ops,
        { action: "manage_layers", mode: "lock", selector: "#layer" },
        { ...paint, selector: "#three", attributes: { fill: "red" } },
      ]),
    /Unlock/,
  );
  assert.throws(
    () =>
      apply(svg, [
        paint,
        { ...paint, attributes: { fill: "url(https://example.org)" } },
        paint,
      ]),
    /External/,
  );
  assert.throws(
    () => apply(svg, [{ ...paint, attributes: { id: "" } }, paint]),
    /duplicate id/,
  );
  assert.throws(
    () =>
      apply(svg, [
        { ...paint, attributes: { "data-test": "a".repeat(800000) } },
        { ...paint, attributes: { "data-test": null } },
      ]),
    /800 KB/,
  );
});

test("legacy rows retain deterministic identifiers and existing writer compatibility", () => {
  const s = project();
  s.sql.exec(
    "INSERT INTO art VALUES(?,?,?,?,?)",
    "old.svg",
    1,
    "<svg><rect/></svg>",
    "legacy",
    10,
  );
  assert.equal(s.metadata("old.svg").elements, null);
  assert.match(s.get("old.svg").svg, /fw-legacy-2/);
  assert.equal(s.get("old.svg").svg, s.get("old.svg").svg);
  assert.throws(
    () => s.preflight("edit", { name, revision: 2 }),
    (e) =>
      e.details.code === "STALE_REVISION" && e.details.latestRevision === 1,
  );
});

test("symbol export rejects combined element and byte excess before loading artwork", (t) => {
  const s = project();
  s.save(
    "large.svg",
    1,
    '<svg viewBox="0 0 1 1">' + "<rect/>".repeat(3000) + "</svg>",
    "large",
  );
  s.save(
    "long.svg",
    1,
    '<svg viewBox="0 0 1 1"><desc>' + "a".repeat(405000) + "</desc></svg>",
    "long",
  );
  const get = t.mock.method(s, "get");
  for (const file of ["large.svg", "long.svg"]) {
    assert.throws(
      () =>
        s.execute("export_artwork", {
          name: file,
          format: "symbol",
          additionalNames: [file],
        }),
      /Select fewer/,
    );
  }
  assert.equal(get.mock.callCount(), 0);
});

test("streamed ZIP pins revisions and inline ZIP omits drafts", async () => {
  const s = project();
  const old = s.get(name).svg;
  s.preview("draft.svg", 0, svg, "draft");
  const stream = s.zipStream();
  s.save(name, 2, "<svg/>", "Second");
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  const files = unzipSync(bytes);
  assert.deepEqual(Object.keys(files), [name]);
  assert.equal(Buffer.from(files[name]).toString(), old);
  const latest = unzipSync(s.zip([name, "draft.svg"]));
  assert.equal(Buffer.from(latest[name]).toString(), s.get(name).svg);
});

test("inline ZIP stops compression when the byte budget is exhausted", () => {
  let visited = 0;
  function* files() {
    for (let i = 0; i < 10; i++) {
      visited++;
      yield [i + ".svg", randomBytes(750000)];
    }
  }
  assert.throws(() => inlineArchive(files()), /4.5 MB/);
  assert.ok(visited < 10);
});

test("source, mask and depth budgets apply before pixel decoding", () => {
  const frame = (depth) => {
    const b = Buffer.alloc(33);
    b[0] = 137;
    b.write("IHDR", 12);
    b.writeUInt32BE(2000, 16);
    b.writeUInt32BE(2000, 20);
    b[24] = depth;
    return b.toString("base64");
  };
  const base64 = frame(8);
  const budget = (e) =>
    e.details?.code === "MEMORY_BUDGET" && e.details.retryable === false;
  assert.throws(
    () => region({ base64, maskBase64: base64, size: 4096 }),
    budget,
  );
  assert.throws(
    () => region({ base64: frame(16), region: [0, 0, 10, 10] }),
    budget,
  );
  const small = imageInfo(Buffer.from(base64, "base64"));
  assert.doesNotThrow(() => planImage(small, small, [0, 0, 100, 100], 100, {}));
});

test("real masked PNG selection and JPEG decoding preserve dimensions", () => {
  const data = Buffer.alloc(16 * 16 * 4, 255);
  const base64 = Buffer.from(encode({ width: 16, height: 16, data })).toString(
    "base64",
  );
  const r = region({
    base64,
    maskBase64: base64,
    region: [2, 2, 8, 8],
    size: 4,
  });
  assert.equal(r.pixels, 16);
  assert.equal(r.img.data[3], 255);
  assert.equal(r.original.data, undefined);
  const jpg = jpeg.encode({ width: 16, height: 16, data }).data;
  assert.equal(raster(jpg).data.length, 16 * 16 * 4);
});

test("permanent batch failures do not suggest retry and temporary ones give the UTC reset", () => {
  const args = {
    operations: Array(60).fill(paint),
    files: Array(60).fill({ name }),
  };
  const m = new Map();
  const db = { get: (k) => m.get(k), put: (k, v) => m.set(k, v) };
  const when = 20 * day + 5000;
  const check = (a) =>
    quotaError(
      reserve(db, "work", ...price("batch_edit", a), when),
      "batch_edit",
      a,
    );
  const bad = check(args);
  assert.equal(bad.requiredCredits, 10800);
  assert.equal(bad.maxFilesNow, 11);
  assert.equal(bad.retryable, false);
  assert.equal(bad.seconds, undefined);
  assert.equal(
    check({ ...args, files: args.files.slice(0, 12) }).code,
    "REQUEST_TOO_LARGE",
  );
  assert.ok(
    reserve(
      db,
      "work",
      ...price("batch_edit", { ...args, files: args.files.slice(0, 11) }),
      when,
    ).ok,
  );
  const wait = check({ ...args, files: args.files.slice(0, 1) });
  assert.equal(wait.remainingCredits, 20);
  assert.equal(wait.retryable, true);
  assert.equal(wait.seconds, 86395);
  assert.equal(wait.maxFilesNow, 0);
});

test("edit previews include processing costs and high resolution tiles use output area", () => {
  const a = { operations: Array(30).fill(paint) };
  assert.equal(price("preview_edit", a)[1], 95);
  assert.ok(
    price("preview_edit", a, false, [{ elements: 4000, bytes: 200000 }])[1] >
      95,
  );
  assert.equal(
    price("batch_edit", {
      operations: [{ action: "boolean" }],
      files: [1, 2],
    })[1],
    20,
  );
  assert.equal(
    price("render_high_resolution", { size: 8192, tile: [0, 0, 256, 256] })[1],
    10,
  );
});

test("cache tracks both comparison sides, symbol dependencies and pinned revisions", () => {
  const s = project();
  s.save("other.svg", 1, svg, "other");
  const compare = cacheArguments(s, "compare", {
    name,
    beforeName: "other.svg",
  });
  const pin = cacheArguments(s, "compare", {
    name,
    revision: 1,
    beforeName: "other.svg",
    beforeRevision: 1,
  });
  const symbols = cacheArguments(s, "export_artwork", {
    name,
    format: "symbol",
    additionalNames: ["other.svg"],
  });
  const current = cacheArguments(s, "render", { name });
  s.execute("progress", { name, note: "no change" });
  s.execute("edit", { name, revision: 1, operations: [paint] });
  assert.ok(compare.current() && current.current());
  s.save("other.svg", 2, "<svg/>", "second");
  assert.equal(compare.current(), false);
  assert.equal(symbols.current(), false);
  assert.ok(pin.current() && current.current());
  s.save(name, 2, "<svg/>", "second");
  assert.equal(current.current(), false);
  assert.notDeepEqual(current.args, cacheArguments(s, "render", { name }).args);
  assert.ok(pin.current());
});

test("LRU cache isolates workspaces, limits bytes and expires entries", () => {
  const c = new ImageCache();
  for (const k of ["a", "b", "c"]) c.retain(k, k, 10);
  c.get("a");
  c.retain("d", "d", 10);
  c.retain("large", "large", 3000001);
  assert.equal(c.get("b"), undefined);
  assert.equal(c.get("large"), undefined);
  assert.equal(c.get("a"), "a");
  assert.equal(new ImageCache().get("a"), undefined);
  c.clear();
  assert.equal(c.get("a"), undefined);
});

test("idle polling retains quota enforcement without rewriting workspace credits or activity", () => {
  const db = new Map();
  const puts = [];
  db.put = (key, value) => {
    puts.push(key);
    db.set(key, value);
  };
  const request = () => reserve(db, "a".repeat(64), "poll", 0, 100);
  assert.ok(request().ok);
  assert.equal(puts.length, 5);
  assert.ok(
    !puts.some((k) => k.startsWith("usage:") || k.startsWith("active:")),
  );
  for (let i = 1; i < 30; i++) assert.ok(request().ok);
  assert.equal(request().reason, "poll quota");
});
