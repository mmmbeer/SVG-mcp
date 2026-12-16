import C from "clipper-lib";
import paper from "paper/dist/paper-core.js";
import svgpath from "svgpath";
import { asPath } from "./paths.js";
import { check, geometry, select, setAttrs } from "./svg.js";

export const unit = { in: 1, mm: 25.4, cm: 2.54, px: 96, pt: 72 };
export function scale(m, o) {
  if (o.units === "user") return 1;
  const u = o.unitsPerInch ?? m.unitsPerInch;
  check(
    u > 0,
    "Ambiguous physical scale. Set physical size or unitsPerInch first",
  );
  return u / unit[o.units ?? "in"];
}
export function create(m, parent, tag, props) {
  const el = m.doc.createElementNS("http://www.w3.org/2000/svg", tag);
  setAttrs(el, props);
  parent.appendChild(el);
  return el;
}
export function physical(m, box, u, units) {
  const [, , w, h] = box;
  check(
    u > 0 && Number.isFinite(u) && w > 0 && h > 0 && unit[units],
    "Invalid physical dimensions",
  );
  setAttrs(m.root, {
    viewBox: box.join(" "),
    width: w / u + units,
    height: h / u + units,
  });
  return { width: w / u, height: h / u, units, unitsPerInch: u * unit[units] };
}
export function inherited(el, key) {
  for (let e = el; e?.tagName; e = e.parentNode) {
    const s = e
      .getAttribute("style")
      ?.split(";")
      .map((s) => s.split(":"))
      .reverse()
      .find(([k]) => k.trim() === key)?.[1]
      ?.trim();
    if (s || e.hasAttribute(key)) return s || e.getAttribute(key);
  }
}
export function shapes(m, selector = "svg", warnings = []) {
  const targets = new Set(select(m, selector)),
    out = [];
  check(targets.size, "No match for " + selector);
  check(!m.root.hasAttribute("transform"), "Bake the root transform first");
  for (const e of geometry(m, "*")) {
    let yes = false,
      hidden = false,
      transforms = [],
      clip = false;
    for (let n = e; n?.tagName; n = n.parentNode) {
      yes ||= targets.has(n);
      hidden ||=
        inherited(n, "display") === "none" || inherited(n, "opacity") === "0";
      clip ||= !!(inherited(n, "clip-path") || inherited(n, "mask"));
      if (n.hasAttribute("transform"))
        transforms.unshift(n.getAttribute("transform"));
    }
    if (!yes || hidden || inherited(e, "visibility") === "hidden") continue;
    check(
      !["use", "text"].includes(e.tagName),
      "Expand use instances and outline text before geometry operations",
    );
    if (!/^(rect|path|polygon|polyline|line|ellipse|circle)$/.test(e.tagName))
      continue;
    check(!clip, "Flatten masks and clipping before geometry operations");
    let p = asPath(e);
    if (transforms.length) {
      const value = transforms.join(" ");
      check(
        /^(?:\s*(?:matrix|translate|rotate|scale|skew[XY])\s*\([\d.,+ eE-]+\)\s*)+$/.test(
          value,
        ),
        "Invalid geometry transform",
      );
      p = paper.PathItem.create(
        svgpath(p.getPathData(null, 10)).transform(value).toString(),
      );
    }
    for (const path of p.children ?? [p])
      if (path.length > 0)
        out.push({ e, path, transformed: !!transforms.length });
  }
  check(
    out.length > 0 &&
      out.length <= 2000 &&
      out.reduce((s, x) => s + x.path.segments.length, 0) <= 30000,
    "Select 1–2000 contours with at most 30000 nodes",
  );
  if (m.nodes.some((n) => n.tagName === "style"))
    warnings.push("Stylesheet rules are ignored for vector geometry");
  return out;
}
export function bounds(paths) {
  const b = paths.map((p) => p.bounds).reduce((a, b) => a.unite(b));
  return [b.x, b.y, b.width, b.height];
}
export const S = 100000;
export function integer(n) {
  check(Math.abs(n) < 1e8, "Geometry exceeds coordinate range");
  return Math.round(n * S);
}
export function combine(paths, even = false) {
  const c = new C.Clipper(),
    out = [];
  c.AddPaths(paths, C.PolyType.ptSubject, true);
  const rule = even ? C.PolyFillType.pftEvenOdd : C.PolyFillType.pftNonZero;
  c.Execute(C.ClipType.ctUnion, out, rule, rule);
  return out;
}
export function expand(
  polys,
  delta,
  join,
  tol,
  end = C.EndType.etClosedPolygon,
  miter = 4,
) {
  if (!delta) return polys;
  check(Math.abs(delta) / tol < 1e6, "Offset tolerance too small");
  const c = new C.ClipperOffset(miter, Math.max(1, tol * S));
  // Clipper's square join extends beyond the two offset edge endpoints.
  if (join === "bevel")
    c.DoSquare = function (j, k) {
      for (const i of [k, j])
        this.m_destPoly.push(
          new C.IntPoint(
            Math.round(
              this.m_srcPoly[j].X + this.m_delta * this.m_normals[i].X,
            ),
            Math.round(
              this.m_srcPoly[j].Y + this.m_delta * this.m_normals[i].Y,
            ),
          ),
        );
    };
  const mode = {
    round: C.JoinType.jtRound,
    bevel: C.JoinType.jtSquare,
    miter: C.JoinType.jtMiter,
  }[join];
  c.AddPaths(polys, mode, end);
  const result = [];
  c.Execute(result, integer(delta));
  return result;
}
function silhouette(items, o, tol, warnings) {
  const groups = new Map(),
    all = [];
  let count = 0;
  for (const { path, e, transformed } of items) {
    const p = path.clone();
    p.flatten(tol);
    count += p.segments.length;
    check(count <= 60000, "Increase curve tolerance or reduce selection");
    const points = p.segments.map(({ point }) => ({
      X: integer(point.x),
      Y: integer(point.y),
    }));
    const stroke = inherited(e, "stroke");
    if (
      stroke &&
      stroke !== "none" &&
      (o.includeStroke ?? o.boundary !== "path") &&
      inherited(e, "stroke-opacity") !== "0"
    ) {
      const w = Number(inherited(e, "stroke-width") ?? 1);
      check(w >= 0, "Convert stroke widths to user units");
      if (transformed)
        warnings.push("Transformed stroke width uses document units");
      if (inherited(e, "stroke-dasharray"))
        warnings.push("Dashed strokes treated as continuous");
      const cap =
        { round: C.EndType.etOpenRound, square: C.EndType.etOpenSquare }[
          inherited(e, "stroke-linecap")
        ] ?? C.EndType.etOpenButt;
      if (w)
        all.push(
          ...expand(
            [points],
            w / 2,
            inherited(e, "stroke-linejoin") || "miter",
            tol,
            path.closed ? C.EndType.etClosedLine : cap,
          ),
        );
    }
    if (
      o.boundary === "path" ||
      (inherited(e, "fill") !== "none" &&
        inherited(e, "fill-opacity") !== "0" &&
        points.length >= 3)
    ) {
      if (o.boundary === "path")
        check(path.closed, "Path offsets require closed contours");
      if (!groups.has(e)) groups.set(e, []);
      groups.get(e).push(points);
    }
  }
  for (const [e, ps] of groups)
    all.push(...combine(ps, inherited(e, "fill-rule") === "evenodd"));
  let merged = combine(all);
  if (o.ignoreInteriorHoles ?? true)
    merged = combine(merged.filter((p) => C.Clipper.Orientation(p)));
  check(merged.length, "No visible filled or stroked geometry");
  return merged;
}
export function fromPoly(polys) {
  check(
    polys.length && polys.length <= 2000,
    "Offset collapsed the shape or generated too many contours",
  );
  return polys.map(
    (poly) =>
      new paper.Path({
        segments: poly.map((p) => [p.X / S, p.Y / S]),
        closed: true,
      }),
  );
}
export function sample(p, d, u) {
  check(d >= 0 && d <= p.length + 1e-7, "Distance outside path");
  const at = Math.min(p.length, d);
  const xy = (v, k = 1) => [v.x / k, v.y / k];
  return {
    distance: d / u,
    point: xy(p.getPointAt(at), u),
    tangent: xy(p.getTangentAt(at)),
    normal: xy(p.getNormalAt(at)),
  };
}
export function gaps(p, n, u, warnings) {
  const len = p.length,
    w = n.width * u;
  check(len > w, "Nick exceeds contour length");
  let centers = n.positions?.map((x) => x * u);
  if (!centers) {
    check(n.spacing > 0, "Set nick spacing or positions");
    const ratio = len / (n.spacing * u);
    // Ignore sub-grid noise around an exact multiple of the requested interval.
    const count = Math.max(
      1,
      n.distribution === "nearest_spacing"
        ? Math.round(ratio)
        : Math.ceil(ratio - 1e-7),
    );
    check(count <= 500, "Maximum 500 nicks per contour");
    const step = len / count;
    check(step > w, "Nicks overlap");
    let phase = step / 2;
    if (n.placement === "avoid_corners") {
      const corners = [];
      let d = 0;
      for (const c of p.curves) {
        const a = c.previous?.getTangentAtTime(1),
          b = c.getTangentAtTime(0);
        if (a && b && a.dot(b) < 0.985) corners.push(d);
        d += c.length;
      }
      let best = -1;
      for (let i = 0; i < 64; i++) {
        const f = ((i + 0.5) * step) / 64;
        const clear = corners.reduce(
          (v, x) =>
            Math.min(v, Math.abs(x - f - Math.round((x - f) / step) * step)),
          Math.min(f, step - f),
        );
        if (clear > best) {
          best = clear;
          phase = f;
        }
      }
      if (best < w / 2)
        warnings.push("Could not clear all corners at this spacing");
    }
    centers = Array.from({ length: count }, (_, i) => i * step + phase);
  }
  centers.sort((a, b) => a - b);
  const closed = p.closed;
  check(
    centers.every(
      (d) => d >= 0 && d < len && (closed || (d >= w / 2 && d <= len - w / 2)),
    ),
    "Nick position out of bounds",
  );
  const actualSpacing = centers
    .slice(closed ? 0 : 1)
    .map(
      (d, i) =>
        ((closed && i === 0 ? len : 0) +
          d -
          centers[closed ? (i + centers.length - 1) % centers.length : i]) /
        u,
    );
  check(
    actualSpacing.every((d) => d > n.width),
    "Nicks overlap",
  );
  const spans = [];
  for (const d of centers) {
    const a = d - w / 2,
      b = d + w / 2;
    if (a < 0) spans.push([len + a, len]);
    if (b > len) spans.push([0, b - len]);
    spans.push([Math.max(0, a), Math.min(len, b)]);
  }
  spans.sort((a, b) => a[0] - b[0]);
  // Split from the end so preceding Bezier arc lengths remain valid.
  const keep = [];
  let prev = 0;
  for (const [a, b] of spans) {
    if (a > prev + 1e-8) keep.push([prev, a]);
    prev = b;
  }
  if (prev < len - 1e-8) keep.push([prev, len]);
  const locations = centers.map((d) => sample(p, d, u));
  const q = p.clone();
  if (closed) q.splitAt(0);
  const pieces = [];
  for (const [a, b] of keep.reverse()) {
    if (b < q.length - 1e-8) q.splitAt(b);
    const part = a > 1e-8 ? q.splitAt(a) : q;
    check(part, "Could not resolve nick boundary");
    pieces.unshift(part);
  }
  if (closed && keep.length > 1 && keep.at(-1)[0] === 0 && keep[0][1] === len) {
    const first = pieces.shift();
    pieces.at(-1).join(first, 1e-6);
  }
  return {
    pieces,
    report: {
      perimeter: len / u,
      width: n.width,
      locations,
      actualSpacing,
      cutLength: pieces.reduce((v, c) => v + c.length, 0) / u,
    },
  };
}
export function output(m, paths, o, u) {
  const props = o.output ?? {},
    layer = props.layer ?? "Contour";
  check(
    !select(m, "#" + layer).length,
    "Output layer already exists. Choose a new layer name",
  );
  const g = create(m, m.root, "g", { id: layer, "data-layer": layer });
  const d = paths.map((p) => p.getPathData(null, 8)).join(" ");
  create(m, g, "path", {
    d,
    "fill-rule": "evenodd",
    fill: props.fill ?? "none",
    stroke: props.stroke ?? "#FF00FF",
    "stroke-width":
      props.strokeWidth !== undefined
        ? props.strokeWidth * u
        : Math.max(0.00001, u * 0.0014 * (unit[o.units ?? "in"] ?? 1)),
    "stroke-linecap": "butt",
    "stroke-linejoin": o.join ?? "round",
  });
  return layer;
}
export function contour(m, o) {
  const units = o.units ?? "in",
    warnings = [];
  const items = shapes(m, o.selector, warnings);
  const initial = bounds(items.map((x) => x.path));
  const delta = o.offset ?? 0,
    include = o.includeOffsetInFinalSize !== false;
  let u = o.finalHeight
    ? initial[3] / (o.finalHeight - (include ? 2 * delta : 0))
    : scale(m, o);
  check(
    u > 0 && isFinite(u) && (!o.finalHeight || units !== "user"),
    "Final height must leave room for artwork",
  );
  let paths = items.map((x) => x.path),
    artBox = initial;
  if (o.action !== "create_nicks") {
    const tol =
      (o.tolerance ?? (units === "user" ? 0.05 : 0.0002 * unit[units])) * u;
    check(tol >= 1 / S, "Increase tolerance");
    const polygons = silhouette(items, o, tol, warnings);
    artBox = bounds(fromPoly(polygons));
    const height = artBox[3];
    if (o.finalHeight) u = height / (o.finalHeight - (include ? 2 * delta : 0));
    for (let i = 0; i < 10; i++) {
      paths = fromPoly(
        expand(
          polygons,
          delta * u,
          o.join ?? "round",
          tol,
          C.EndType.etClosedPolygon,
          o.miterLimit,
        ),
      );
      if (!o.finalHeight || !include) break;
      const error = bounds(paths)[3] / u - o.finalHeight;
      if (Math.abs(error) < 1e-7) break;
      u += (error * u * u) / height;
      check(u > 0 && i < 9, "Could not fit offset to requested height");
    }
  }
  const box = bounds(paths);
  let dimensions = { width: box[2] / u, height: box[3] / u, units };
  if (o.finalHeight) {
    const canvas = delta < 0 && !include ? artBox : box;
    dimensions = physical(m, canvas, u, units);
    if (delta < 0 && include)
      warnings.push("Inward contour canvas may crop artwork");
  } else if (
    m.box &&
    (box[0] < m.box[0] ||
      box[1] < m.box[1] ||
      box[0] + box[2] > m.box[0] + m.box[2] ||
      box[1] + box[3] > m.box[1] + m.box[3])
  )
    warnings.push("Contour extends outside the canvas");
  const n = o.action === "create_nicks" ? o : o.nicks;
  const perimeter = paths.reduce((s, p) => s + p.length / u, 0);
  const reports = [];
  if (n) {
    check(paths.length <= 100, "Select at most 100 contours for nicks");
    let total = 0;
    paths = paths.flatMap((p) => {
      const { pieces, report } = gaps(p, n, u, warnings);
      total += report.locations.length;
      check(total <= 1000, "Too many nicks");
      reports.push(report);
      return pieces;
    });
  }
  let layer;
  if (o.action === "create_nicks" && o.replaceOriginal) {
    const e = items[0].e;
    check(
      !o.output &&
        e.tagName === "path" &&
        items.every((x) => x.e === e && !x.transformed),
      "In-place nicks require one untransformed path and no output layer",
    );
    check(
      inherited(e, "fill") === "none" &&
        inherited(e, "stroke") &&
        inherited(e, "stroke") !== "none",
      "In-place nicks require a stroked, unfilled path",
    );
    setAttrs(e, {
      d: paths.map((p) => p.getPathData(null, 8)).join(" "),
      "stroke-linecap": "butt",
    });
  } else layer = output(m, paths, o, u);
  if (reports.length > 1)
    warnings.push(
      "Spacing and nick positions are calculated separately for each contour",
    );
  return {
    layer,
    dimensions,
    artwork: { width: artBox[2] / u, height: artBox[3] / u },
    perimeter,
    nicks: reports,
    warnings: [...new Set(warnings)],
    units,
  };
}
