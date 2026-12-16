import svgpath from "svgpath";
import { check, geometry, untransformed } from "./svg.js";

const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
function direction(a, b) {
  const l = distance(a, b);
  return [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
}
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
// De Casteljau subdivision keeps the remaining curve exactly on its original locus.
function split(points, t) {
  const right = [];
  while (points.length) {
    right.unshift(points.at(-1));
    points = points
      .slice(1)
      .map((p, i) => p.map((v, k) => points[i][k] + t * (v - points[i][k])));
  }
  return right;
}
function trim(points, amount) {
  let lo = 0,
    hi = 1;
  check(
    distance(points[0], points.at(-1)) > amount,
    "Nick would consume a segment",
  );
  for (let i = 0; i < 42; i++) {
    const t = (lo + hi) / 2;
    if (distance(points[0], split(points, t)[0]) < amount) lo = t;
    else hi = t;
  }
  return split(points, hi);
}
function paths(d) {
  const parts = [];
  for (const s of svgpath(d).abs().unshort().segments) {
    if (s[0] === "M") parts.push([s]);
    else {
      const part = parts.at(-1),
        last = part.at(-1);
      check(last[0] !== "Z", "Use a new moveto after closepath");
      if (s[0] === "H") part.push(["L", s[1], last.at(-1)]);
      else if (s[0] === "V") part.push(["L", last.at(-2), s[1]]);
      else part.push(s);
    }
  }
  return parts;
}
function endpoint(path, start, record) {
  const index = start ? 1 : path.length - 1;
  function points() {
    const s = path[index],
      a = [path[index - 1].slice(-2)];
    check(
      "LCQ".includes(s[0]),
      "Convert arc ends to cubic curves before resizing",
    );
    for (let j = 1; j < s.length; j += 2) a.push(s.slice(j, j + 2));
    return start ? a : a.reverse();
  }
  const p = start ? path[0].slice(-2) : path.at(-1).slice(-2);
  return {
    p,
    record,
    points,
    apply(next) {
      if (!start) next.reverse();
      path[index - 1].splice(-2, 2, ...next[0]);
      path[index] = [path[index][0], ...next.slice(1).flat()];
      record.changed = true;
    },
  };
}
export function resizeNicks(model, op) {
  const scale = op.unitsPerInch ?? model.unitsPerInch;
  check(scale, "Unknown scale. Supply unitsPerInch");
  const width = scale * op.fromIn,
    target = scale * op.toIn,
    tol = scale * (op.toleranceIn ?? 0.00025);
  check(
    tol < width / 2 && target > width + tol,
    "Choose a larger target and a smaller tolerance",
  );
  const ends = [],
    records = [];
  for (const el of geometry(model, op.selector || "*")) {
    if (!["path", "line", "polyline"].includes(el.tagName)) continue;
    untransformed(el);
    let d = el.getAttribute("d");
    if (el.tagName === "line") {
      const coords = ["x1", "y1", "x2", "y2"].map((k) =>
        Number(el.getAttribute(k) || 0),
      );
      check(coords.every(Number.isFinite), "Use unitless line coordinates");
      d = "M" + coords.join(" ");
    }
    if (el.tagName === "polyline") d = "M" + el.getAttribute("points");
    const rec = { el, parts: paths(d), index: model.nodes.indexOf(el) };
    records.push(rec);
    for (const part of rec.parts)
      if (part.length > 1 && part.at(-1)[0] !== "Z") {
        ends.push(endpoint(part, true, rec), endpoint(part, false, rec));
      }
  }
  const pairs = [],
    seen = new Set(),
    matches = [];
  ends.sort((a, b) => a.p[0] - b.p[0]);
  let checks = 0;
  for (let i = 0; i < ends.length; i++)
    for (let j = i + 1; j < ends.length; j++) {
      const a = ends[i],
        b = ends[j];
      if (b.p[0] - a.p[0] > width + tol) break;
      check(++checks < 300000, "Narrow the nick selection");
      const gap = distance(a.p, b.p);
      if (Math.abs(gap - width) > tol) continue;
      check(
        !seen.has(a) && !seen.has(b),
        "Ambiguous gap. Narrow the selection",
      );
      seen.add(a);
      seen.add(b);
      const axis = direction(a.p, b.p);
      for (const [e, sign] of [
        [a, -1],
        [b, 1],
      ]) {
        const pts = e.points(),
          near = pts.find((q) => distance(q, e.p) > 1e-10);
        check(
          near && sign * dot(axis, direction(e.p, near)) > 0.94,
          "Gap is off tangent. Inspect the endpoints or narrow the selection",
        );
      }
      pairs.push([a, b, gap]);
    }
  for (const [a, b, gap] of pairs) {
    const x = a.points(),
      y = b.points();
    let amount = (target - gap) / 2,
      left,
      right;
    for (let k = 0; k < 8; k++) {
      left = trim(x, amount);
      right = trim(y, amount);
      amount += (target - distance(left[0], right[0])) / 2;
    }
    check(
      Math.abs(target - distance(left[0], right[0])) < scale * 1e-7,
      "Cannot verify requested gap",
    );
    matches.push({
      indices: [a.record.index, b.record.index],
      center: a.p.map((v, i) => (v + b.p[i]) / 2),
      beforeIn: gap / scale,
      afterIn: target / scale,
    });
    a.apply(left);
    b.apply(right);
  }
  for (const { changed, el, parts } of records)
    if (changed) {
      const list = parts
        .flat()
        .map((s) => s.map((v) => (typeof v === "number" ? +v.toFixed(9) : v)));
      if (el.tagName === "line")
        list
          .flatMap((s) => s.slice(1))
          .forEach((v, i) => el.setAttribute(["x1", "y1", "x2", "y2"][i], v));
      else if (el.tagName === "polyline")
        el.setAttribute("points", list.flatMap((s) => s.slice(1)).join(" "));
      else el.setAttribute("d", list.map((s) => s.join(" ")).join(" "));
    }
  return {
    gaps: matches.length,
    unitsPerInch: scale,
    matches: matches.slice(0, 100),
  };
}
