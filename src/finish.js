import paper from "paper/dist/paper-core.js";
import C from "clipper-lib";
import { check, geometry, select, serialize, untransformed } from "./svg.js";
import { asPath } from "./paths.js";
import { attrs } from "./revisions.js";
import { inherited, expand, combine, integer, create, S } from "./contours.js";

const supported = /^(path|rect|circle|ellipse|line|polyline|polygon)$/;
function selected(m, selector) {
  const roots = new Set(select(m, selector ?? "svg"));
  const list = geometry(m, "*").filter((e) => {
    if (!supported.test(e.tagName)) return false;
    for (let p = e; p?.tagName; p = p.parentNode) if (roots.has(p)) return true;
  });
  check(list.length && list.length <= 2000, "Select 1–2000 drawable shapes");
  return list;
}

function primitive(p, tol) {
  if (!p.closed || p.children) return;
  const { x, y, width: w, height: h } = p.bounds;
  if (Math.min(w, h) <= 2 * tol) return;
  const cx = x + w / 2,
    cy = y + h / 2,
    rx = w / 2,
    ry = h / 2;
  const f = p.clone({ insert: false });
  f.flatten(tol / 5);
  if (f.segments.length > 10000) return;
  const rect = Math.abs(Math.abs(p.area) - w * h) <= tol * (w + h);
  const ellipse =
    Math.abs(Math.abs(p.area) - Math.PI * rx * ry) <= tol * (w + h);
  if (!rect && !ellipse) return;
  let max = 0;
  for (const curve of f.curves)
    for (const point of [curve.point1, curve.getPointAtTime(0.5)]) {
      const a = Math.abs(point.x - cx),
        b = Math.abs(point.y - cy);
      const d = rect
        ? Math.min(Math.abs(a - rx), Math.abs(b - ry))
        : Math.abs(Math.hypot(a / rx, b / ry) - 1) * Math.max(rx, ry);
      max = Math.max(max, d);
      if (max > tol * 0.8) return;
    }
  if (rect) {
    for (const pt of [
      [x, y],
      [x + w, y],
      [x, y + h],
      [x + w, y + h],
    ])
      if (p.getNearestPoint(pt).getDistance(pt) > tol) return;
    return { tag: "rect", props: { x, y, width: w, height: h }, max };
  }
  if (max + Math.abs(rx - ry) / 2 <= tol * 0.8)
    return {
      tag: "circle",
      props: { cx, cy, r: (rx + ry) / 2 },
      max: max + Math.abs(rx - ry) / 2,
    };
  return { tag: "ellipse", props: { cx, cy, rx, ry }, max };
}

// Distance to a fixed set is 1-Lipschitz. Cover every point of each path
// by arc intervals and add half an interval to the largest measured error.
function certify(a, b, tolerance, budget) {
  let bound = 0;
  for (const [p, q] of [
    [a, b],
    [b, a],
  ]) {
    const count = Math.max(2, Math.ceil((2 * p.length) / tolerance));
    budget.remaining -= count * q.curves.length;
    if (!Number.isFinite(count) || budget.remaining < 0) return;
    for (let i = 0; i < count; i++) {
      const pt = p.getPointAt(((i + 0.5) * p.length) / count);
      if (!pt) return;
      const d = q.getNearestPoint(pt).getDistance(pt) + p.length / (2 * count);
      if (d > tolerance) return;
      bound = Math.max(bound, d);
    }
  }
  return bound;
}
function optimize(p, tol, budget) {
  let result = p,
    error = 0;
  for (const factor of [0.7, 0.35, 0.12]) {
    const candidate = p.clone({ insert: false });
    candidate.simplify(tol * factor);
    if (
      candidate.segments.length >= result.segments.length ||
      candidate.segments.length < (p.closed ? 3 : 2) ||
      candidate.closed !== p.closed
    )
      continue;
    if (p.closed && candidate.clockwise !== p.clockwise) continue;
    const bound = certify(p, candidate, tol, budget);
    if (bound !== undefined) {
      result = candidate;
      error = bound;
    }
  }
  return { result, error };
}
function expandStroke(m, e, p, tol) {
  const stroke = inherited(e, "stroke");
  if (!stroke || stroke === "none") return false;
  const width = Number(inherited(e, "stroke-width") ?? 1);
  check(
    width > 0 && width <= 1e5,
    "Convert stroke width to positive local units",
  );
  for (const key of [
    "stroke-dasharray",
    "vector-effect",
    "marker-start",
    "marker-mid",
    "marker-end",
    "paint-order",
  ]) {
    const v = inherited(e, key);
    check(!v || v === "none" || v === "normal", "Resolve " + key + " first");
  }
  check(!stroke.includes("url("), "Use a solid stroke for expansion");
  const join = inherited(e, "stroke-linejoin") || "miter";
  check(["round", "miter", "bevel"].includes(join), "Unsupported stroke join");
  const cap =
    { round: C.EndType.etOpenRound, square: C.EndType.etOpenSquare }[
      inherited(e, "stroke-linecap")
    ] ?? C.EndType.etOpenButt;
  const polys = [];
  for (const q of p.children ?? [p]) {
    q.flatten(tol);
    check(
      q.segments.length >= 2 && q.segments.length <= 20000,
      "Degenerate or complex stroke",
    );
    const pts = q.segments.map((s) => ({
      X: integer(s.point.x),
      Y: integer(s.point.y),
    }));
    polys.push(
      ...expand(
        [pts],
        width / 2,
        join,
        tol,
        q.closed ? C.EndType.etClosedLine : cap,
        Number(inherited(e, "stroke-miterlimit") ?? 4),
      ),
    );
  }
  const d = combine(polys)
    .map(
      (points) =>
        "M" + points.map((pt) => pt.X / S + " " + pt.Y / S).join("L") + "Z",
    )
    .join("");
  check(d, "Empty expanded stroke");
  const g = create(m, e.parentNode, "g", {});
  for (const [k, v] of Object.entries(attrs(e)))
    if (
      !/^(d|x|y|width|height|r|rx|ry|cx|cy|x1|x2|y1|y2|points|stroke.*)$/.test(
        k,
      )
    )
      g.setAttribute(k, v);
  const style = g
    .getAttribute("style")
    ?.split(";")
    .filter((x) => !/^\s*stroke/.test(x))
    .join(";");
  if (style) g.setAttribute("style", style);
  else g.removeAttribute("style");
  g.setAttribute("stroke", "none");
  if (inherited(e, "fill") !== "none" && e.tagName !== "line")
    create(m, g, "path", { d: asPath(e).getPathData(null, 10) });
  create(m, g, "path", {
    d,
    fill: stroke,
    "fill-rule": "nonzero",
    "fill-opacity": inherited(e, "stroke-opacity") ?? 1,
  });
  e.parentNode.replaceChild(g, e);
  return true;
}
export function finish(m, o) {
  const project = new paper.Project(),
    budget = { remaining: 3000000 };
  try {
    const report = { found: [], changed: 0, nodesRemoved: 0, maxBound: 0 };
    const src = serialize(m.root),
      seen = new Map();
    const tol = o.tolerance ?? 0.15;
    const record = (e, kind, info = {}) => {
      check(
        report.found.length < 1000,
        "Narrow selection to at most 1000 findings",
      );
      report.found.push({ id: e.getAttribute("id"), kind, ...info });
    };
    check(
      !m.nodes.some((e) => e.tagName === "style") ||
        ["detect_primitives", "detect_artifacts"].includes(o.action),
      "Resolve stylesheet rules first",
    );
    for (const e of selected(m, o.selector)) {
      const p = asPath(e),
        parts = p.children ?? [p];
      if (o.action === "expand_stroke" || o.action === "expand_appearance") {
        if (expandStroke(m, e, p, tol)) report.changed++;
        else if (o.action === "expand_appearance" && e.tagName !== "path") {
          replace(m, e, "path", { d: p.getPathData(null, 10) });
          report.changed++;
        }
        continue;
      }
      if (
        o.action === "detect_primitives" ||
        o.action === "reconstruct_shapes"
      ) {
        if (e.tagName !== "path" && e.tagName !== "polygon") continue;
        const match = primitive(p, tol);
        if (!match) continue;
        record(e, match.tag, {
          parameters: match.props,
          maxSampleError: match.max,
        });
        if (o.action === "reconstruct_shapes") {
          replace(m, e, match.tag, match.props);
          report.changed++;
        }
        continue;
      }
      if (o.action === "optimize_to_tolerance") {
        if (e.tagName !== "path") continue;
        untransformed(e);
        let changed = false;
        const ds = parts.map((q) => {
          if (q.segments.length < 4 || budget.remaining < 0)
            return q.getPathData(null, 12);
          const { result, error } = optimize(q, tol, budget);
          if (result !== q) {
            changed = true;
            report.nodesRemoved += q.segments.length - result.segments.length;
            report.maxBound = Math.max(report.maxBound, error);
          }
          return result.getPathData(null, 12);
        });
        if (changed) {
          e.setAttribute("d", ds.join(" "));
          report.changed++;
        }
        continue;
      }
      const repair = o.action === "repair_artifacts",
        id = e.getAttribute("id"),
        referenced = id && src.includes("#" + id);
      const props = attrs(e);
      delete props.id;
      const key = JSON.stringify([e.tagName, Object.entries(props).sort()]);
      if (!seen.has(e.parentNode)) seen.set(e.parentNode, new Set());
      const keys = seen.get(e.parentNode);
      const dup = keys.has(key);
      keys.add(key);
      const tiny = parts.every(
        (q) => q.closed && Math.abs(q.area) < (o.minArea ?? 1),
      );
      if (dup || tiny) {
        record(e, dup ? "duplicate" : "speck", { referenced: !!referenced });
        if (
          repair &&
          !referenced &&
          (dup ? o.removeDuplicates : o.removeSpecks)
        ) {
          e.parentNode.removeChild(e);
          report.changed++;
          continue;
        }
      }
      let changed = false;
      for (const q of parts) {
        if (q.closed || q.segments.length < 2) continue;
        const gap = q.firstSegment.point.getDistance(q.lastSegment.point);
        if (gap <= (o.maxGap ?? 0.5)) {
          record(e, "near-open", { gap });
          if (
            repair &&
            o.closeGaps &&
            !referenced &&
            e.tagName === "path" &&
            q.segments.length >= 3
          ) {
            q.closed = true;
            changed = true;
          }
        }
      }
      if (changed) {
        e.setAttribute("d", p.getPathData(null, 10));
        report.changed++;
      }
    }
    if (o.action === "optimize_to_tolerance" && budget.remaining < 0)
      report.warnings = [
        "Verification budget exhausted. Unverified curves were retained.",
      ];
    return report;
  } finally {
    project.remove();
  }
}
function replace(m, e, tag, props) {
  const node = create(m, e.parentNode, tag, props);
  for (const [k, v] of Object.entries(attrs(e)))
    if (
      ![
        "d",
        "points",
        "x",
        "y",
        "width",
        "height",
        "cx",
        "cy",
        "r",
        "rx",
        "ry",
        "x1",
        "y1",
        "x2",
        "y2",
      ].includes(k)
    )
      node.setAttribute(k, v);
  e.parentNode.replaceChild(node, e);
}
