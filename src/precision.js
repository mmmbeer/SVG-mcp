import paper from "paper/dist/paper-core.js";
import { check, select, setAttrs } from "./svg.js";
import {
  bounds,
  contour,
  create,
  physical,
  sample,
  scale,
  shapes,
} from "./contours.js";
import { attrs } from "./revisions.js";

function distance(a, b) {
  if (a.getIntersections(b, null, null, true).length) return 0;
  // For straight segments the minimum occurs at a vertex. Flatten curves
  // before projecting vertices onto the other boundary.
  function one(p, q) {
    const r = p.clone();
    r.flatten(Math.max(1e-6, r.length * 1e-5));
    let min = Infinity;
    for (const s of r.segments)
      min = Math.min(min, q.getNearestPoint(s.point).getDistance(s.point));
    return min;
  }
  return Math.min(one(a, b), one(b, a));
}
function measure(paths, u) {
  const [x, y, width, height] = bounds(paths),
    perimeter = paths.reduce((s, p) => s + p.length, 0);
  let area = 0,
    cx = 0,
    cy = 0;
  for (const path of paths) {
    if (!path.closed) continue;
    const p = path.clone();
    p.flatten(Math.max(1e-7, path.length * 1e-6));
    let twice = 0,
      sx = 0,
      sy = 0;
    for (const seg of p.segments) {
      const a = seg.point,
        b = seg.next.point,
        k = a.cross(b);
      twice += k;
      sx += (a.x + b.x) * k;
      sy += (a.y + b.y) * k;
    }
    if (twice) {
      area += path.area;
      cx += (path.area * sx) / (3 * twice);
      cy += (path.area * sy) / (3 * twice);
    }
  }
  return {
    x: x / u,
    y: y / u,
    width: width / u,
    height: height / u,
    perimeter: perimeter / u,
    area: Math.abs(area) / (u * u),
    centroid: area ? [cx / area / u, cy / area / u] : null,
  };
}
function validate(items, o, u) {
  const hits = [],
    warnings = [],
    duplicates = [],
    clearances = [],
    small = [],
    open = [];
  check(
    items.length <= 250 &&
      items.reduce((a, b) => a + b.path.segments.length, 0) <= 5000,
    "Validate smaller selections",
  );
  let budget = 0;
  items.forEach(({ path: p, e }, i) => {
    if (!p.closed) open.push(i);
    if (
      o.minFeature &&
      (p.length < o.minFeature * u ||
        (p.closed &&
          Math.min(p.bounds.width, p.bounds.height) < o.minFeature * u))
    )
      small.push(i);
    for (let j = i; j < items.length; j++) {
      const q = items[j].path;
      if (
        i !== j &&
        (p.compare(q) || p.compare(q.clone({ insert: false }).reverse()))
      ) {
        duplicates.push([i, j]);
        continue;
      }
      if (
        !p.bounds
          .expand((o.minClearance ?? 0) * u * 2 + 1e-8)
          .intersects(q.bounds)
      )
        continue;
      budget += p.segments.length * q.segments.length;
      check(budget <= 12000000, "Reduce validation selection");
      const matches = p.getIntersections(i === j ? undefined : q);
      for (const h of matches) {
        check(
          hits.length < 2000,
          "More than 2000 intersections. Narrow the selection",
        );
        hits.push({
          paths: [i, j],
          kind: h.hasOverlap()
            ? "overlap"
            : i === j
              ? "self"
              : h.isCrossing()
                ? "crossing"
                : "touch",
          point: [h.point.x / u, h.point.y / u],
        });
      }
      if (i !== j && o.minClearance) {
        const d = matches.length ? 0 : distance(p, q) / u;
        if (d < o.minClearance) clearances.push({ paths: [i, j], distance: d });
      }
    }
  });
  for (const [list, label] of [
    [open, "open paths"],
    [small, "undersized features"],
    [duplicates, "duplicate cuts"],
    [hits, "intersections"],
    [clearances, "clearance violations"],
  ])
    if (list.length) warnings.push(list.length + " " + label);
  return {
    valid: !warnings.length,
    warnings,
    objects: items.map(({ e }) => e.getAttribute("id")),
    open,
    small,
    duplicates,
    intersections: hits,
    clearances,
  };
}
function replace(m, e, paths) {
  const node = create(m, e.parentNode, "path", {});
  for (const [k, v] of Object.entries(attrs(e)))
    if (!/^(d|x|y|width|height|r|rx|ry|cx|cy|x1|x2|y1|y2|points)$/.test(k))
      node.setAttribute(k, v);
  node.setAttribute("d", paths.map((p) => p.getPathData(null, 9)).join(" "));
  e.parentNode.replaceChild(node, e);
}
function round(p, o, u) {
  const indices = new Set(o.indices ?? p.segments.map((s) => s.index));
  check(
    [...indices].every((i) => i < p.segments.length),
    "Corner index outside path",
  );
  const out = new paper.Path();
  let rounded = 0;
  for (const s of p.segments) {
    if (!s.previous || !s.next || !indices.has(s.index)) {
      out.add(s.clone());
      continue;
    }
    check(
      s.previous.curve.isStraight() && s.curve.isStraight(),
      "Select straight-sided corners",
    );
    const a = s.previous.point.subtract(s.point),
      b = s.next.point.subtract(s.point);
    const angle = (Math.abs(a.getDirectedAngle(b)) * Math.PI) / 180;
    if (angle < 1e-5 || Math.PI - angle < 1e-5) {
      out.add(s.clone());
      continue;
    }
    const d = (o.radius * u) / Math.tan(angle / 2);
    check(
      d <= Math.min(a.length, b.length) / 2 + 1e-8,
      "Radius exceeds available corner length",
    );
    const x = s.point.add(a.normalize(d)),
      y = s.point.add(b.normalize(d));
    const mid = s.point.add(
      a
        .normalize()
        .add(b.normalize())
        .normalize(o.radius * u * (1 / Math.sin(angle / 2) - 1)),
    );
    out.add(x);
    out.arcTo(mid, y);
    rounded++;
  }
  check(rounded, "No eligible corner");
  out.closed = p.closed;
  return out;
}
function split(p, o, u, other) {
  const ds = (o.distances ?? []).map((d) => d * u);
  for (const [x, y] of o.points ?? []) {
    const v = new paper.Point(x * u, y * u),
      loc = p.getNearestLocation(v);
    check(
      loc.distance <= (o.tolerance ?? 1e-5) * u,
      "Point outside split tolerance",
    );
    ds.push(loc.offset);
  }
  for (const q of other ?? [])
    for (const h of p.getIntersections(q)) ds.push(h.offset);
  check(
    ds.every((d) => d >= 0 && d <= p.length + 1e-7),
    "Distance out of range",
  );
  if (p.closed) p.splitAt(0);
  const chunks = [];
  for (const d of ds.sort((a, b) => b - a))
    if (d > 1e-8 && d < p.length - 1e-8) chunks.unshift(p.splitAt(d));
  check(chunks.length > 0, "No interior split locations");
  return [p, ...chunks];
}
function join(items, t) {
  const p = items[0].path;
  check(
    items.length > 1 &&
      items.every(
        (x) => !x.path.closed && x.e.parentNode === items[0].e.parentNode,
      ),
    "Select open sibling paths",
  );
  const left = items.slice(1);
  while (left.length) {
    let best = Infinity,
      j;
    left.forEach(({ path: q }, i) => {
      const d = Math.min(
        ...[p.firstSegment, p.lastSegment].flatMap((s) =>
          [q.firstSegment, q.lastSegment].map((b) =>
            b.point.getDistance(s.point),
          ),
        ),
      );
      if (d < best) {
        j = i;
        best = d;
      }
    });
    check(best <= t && !p.closed, "No continuous join within tolerance");
    const q = left.splice(j, 1)[0].path;
    p.join(q, t + 1e-10);
  }
  for (const e of new Set(items.map((x) => x.e)))
    if (e !== items[0].e) e.parentNode.removeChild(e);
  return p;
}
function nest(m, o, u) {
  const w = o.sheetWidth * u,
    h = o.sheetHeight * u,
    gap = (o.gap ?? 0) * u;
  const selected = select(m, o.selector);
  check(selected.length <= 200, "Nest at most 200 objects");
  const parts = selected
    .map((e) => ({
      e,
      b: bounds(shapes(m, "#" + e.getAttribute("id")).map((i) => i.path)),
    }))
    .sort((a, b) => b.b[3] - a.b[3]);
  check(
    parts.length && parts.every((p) => p.e.parentNode === m.root),
    "Nest top-level objects only",
  );
  const rows = [],
    placements = [];
  for (const {
    e,
    b: [x, y, width, height],
  } of parts) {
    let r = rows.find((row) => row.height >= height && row.x + width <= w);
    if (!r) {
      const y = rows.length ? rows.at(-1).y + rows.at(-1).height + gap : 0;
      check(y + height <= h && width <= w, "Objects do not fit on sheet");
      rows.push((r = { x: 0, y, height }));
    }
    e.setAttribute(
      "transform",
      "translate(" +
        (r.x - x) +
        " " +
        (r.y - y) +
        ") " +
        (e.getAttribute("transform") ?? ""),
    );
    placements.push({ id: e.getAttribute("id"), x: r.x / u, y: r.y / u });
    r.x += width + gap;
  }
  return {
    placements,
    dimensions: physical(m, [0, 0, w, h], u, o.units ?? "in"),
  };
}
export function precision(m, o) {
  const project = new paper.Project();
  try {
    if (
      [
        "extract_silhouette",
        "offset_path",
        "create_offset_path",
        "create_nicks",
      ].includes(o.action)
    )
      return contour(m, o);
    if (o.action === "set_physical_size") {
      const box = o.selector
        ? bounds(shapes(m, o.selector).map((i) => i.path))
        : (m.box ?? (m.w && m.h ? [0, 0, 96 * m.w, 96 * m.h] : null));
      check(
        box && !!o.width !== !!o.height,
        "Choose one dimension and supply a viewBox or selector",
      );
      return physical(
        m,
        box,
        o.width ? box[2] / o.width : box[3] / o.height,
        o.units ?? "in",
      );
    }
    const u = scale(m, o),
      units = o.units ?? "in",
      warnings = [];
    if (o.action === "nest_artwork") return nest(m, o, u);
    const items = shapes(m, o.selector, warnings),
      paths = items.map((i) => i.path),
      p = paths[0],
      e = items[0].e;
    const other = o.other
      ? shapes(m, o.other, warnings).map((i) => i.path)
      : null;
    switch (o.action) {
      case "measure_geometry": {
        const out = measure(paths, u);
        if (paths.length > 1)
          warnings.push(
            "Area and centroid use signed closed paths. Extract a silhouette first for overlapping artwork.",
          );
        if (other) {
          check(
            paths.length * other.length <= 500,
            "Select fewer paths for distance",
          );
          out.distance =
            Math.min(
              ...paths.flatMap((a) => other.map((b) => distance(a, b))),
            ) / u;
        }
        return { ...out, units, warnings };
      }
      case "validate_geometry":
      case "detect_intersections":
        return { ...validate(items, o, u), units };
      case "sample_path": {
        const path = paths[o.subpath ?? 0];
        check(path, "Invalid subpath");
        return {
          units,
          length: path.length / u,
          samples: o.distances.map((d) => sample(path, d * u, u)),
        };
      }
      case "distribute_along_path": {
        check(
          paths.length === 1 && !!o.source !== !!o.text,
          "Use a single path and choose a source or text",
        );
        const source = o.source && select(m, o.source);
        if (source)
          check(
            source.length === 1 &&
              source[0].hasAttribute("id") &&
              source[0] !== m.root,
            "Select one source with an id",
          );
        const group = create(m, m.root, "g", { "data-layer": "Distribution" });
        const locs = [];
        for (let i = 0; i < o.count; i++) {
          const d =
              (p.length * i) / (p.closed ? o.count : Math.max(1, o.count - 1)),
            v = p.getPointAt(d),
            angle = o.rotate === false ? 0 : p.getTangentAt(d).angle;
          const transform =
            "translate(" + v.x + " " + v.y + ") rotate(" + angle + ")";
          if (source)
            create(m, group, "use", {
              href: "#" + source[0].getAttribute("id"),
              transform,
            });
          else
            create(m, group, "text", {
              transform,
              "text-anchor": "middle",
            }).textContent = o.text;
          locs.push(d / u);
        }
        return { distances: locs, units };
      }
    }
    check(
      items.every((x) => !x.transformed),
      "Bake transforms before editing nodes",
    );
    if (o.action === "join_paths") {
      const joined = join(items, o.tolerance * u);
      replace(m, e, [joined]);
      return { length: joined.length / u, units };
    }
    if (o.action === "fit_curves") {
      for (const el of new Set(items.map((i) => i.e))) {
        const parts = items.filter((i) => i.e === el).map((i) => i.path);
        for (const path of parts) {
          const ref = path.clone(),
            tol = o.tolerance * u;
          path.simplify(tol);
          for (const [a, b] of [
            [path, ref],
            [ref, path],
          ]) {
            const probe = a.clone();
            probe.flatten(tol / 4);
            check(
              probe.segments.every(
                (s) => b.getNearestPoint(s.point).getDistance(s.point) <= tol,
              ),
              "Fit exceeds tolerance. Adjust detail or tolerance",
            );
          }
        }
        replace(m, el, parts);
      }
      return { paths: paths.length };
    }
    check(paths.length === 1, "Select one simple path");
    const pieces =
      o.action === "round_corners" ? [round(p, o, u)] : split(p, o, u, other);
    replace(m, e, pieces);
    return { lengths: pieces.map((p) => p.length / u), units };
  } finally {
    project.remove();
  }
}
