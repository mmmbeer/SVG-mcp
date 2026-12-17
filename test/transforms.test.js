import test from "node:test";
import assert from "node:assert/strict";
import svgpath from "svgpath";
import { transformPath } from "../src/transforms.js";
import { apply } from "../src/vector.js";
import { Store } from "../src/workspace.js";
import { DatabaseSync } from "node:sqlite";
const path = "M1 2L10 12Z";
const svg = (value) =>
  '<svg viewBox="0 0 100 100"><path id="p" d="' +
  path +
  '" transform="' +
  value +
  '"/></svg>';
const bake = (value) => apply(svg(value), [{ action: "bake", selector: "#p" }]);
test("standard SVG commands preserve order, exponents, signs, commas and optional arguments", () => {
  for (const value of [
    "matrix(1,0,0,1,2,3)",
    "translate(1e1 -2.5) scale(.25)",
    "translate(4)rotate(30)",
    "rotate(90 2 3) scale(1.5, 2)",
    "skewX(15) skewY(-12)",
  ]) {
    const expected = svgpath(path).transform(value).toString();
    assert.equal(transformPath(path, value).toString(), expected);
    assert.ok(bake(value).svg.includes('d="' + expected + '"'));
  }
});
test("baking rejects incomplete commands, invalid arity and non-finite transforms", () => {
  for (const value of [
    "",
    "scale()",
    "translate(1,,2)",
    "rotate(1 2)",
    "matrix(1 2)",
    "scale(1e500)",
    "skewX(+)",
    "translate(1) unknown(1)",
    "scale(1) trailing",
  ]) {
    assert.throws(() => bake(value), /Expected a path with an SVG transform/);
  }
});
test("baking and contour operations reject long malformed transform lists", () => {
  const value = "scale(1)" + " ".repeat(50000) + "translate(";
  assert.throws(() => bake(value), /Expected a path with an SVG transform/);
  const db = new DatabaseSync(":memory:");
  const store = new Store({
    exec(sql, ...args) {
      if (!args.length && !/^(SELECT|PRAGMA)/.test(sql)) return db.exec(sql);
      const rows = db.prepare(sql).all(...args);
      return { toArray: () => rows };
    },
  });
  const name = "art.svg";
  store.save(name, 1, svg(value), "Initial");
  assert.throws(
    () =>
      store.execute("measure_geometry", {
        name,
        selector: "#p",
        units: "user",
      }),
    /Invalid geometry transform/,
  );
  db.close();
});
