import paper from "paper/dist/paper-core.js";
import { check, select, setAttrs, untransformed } from "./svg.js";
import { asPath } from "./paths.js";
import { attrs } from "./revisions.js";
import { create, inherited } from "./contours.js";
import { rules, stack } from "./capabilities.js";
import { fit, raster } from "./images.js";

export function project(fn) {
  const pr = new paper.Project();
  try {
    return fn();
  } finally {
    pr.remove();
  }
}
export function one(m, s) {
  const els = select(m, s);
  check(els.length === 1, "Select exactly one element: " + s);
  return els[0];
}
const controls = /^(d|x|y|width|height|r|rx|ry|cx|cy|x1|x2|y1|y2|points)$/;
const pathData = (p) => p.getPathData(null, 8);
const parts = (p) => p.children || [p];
function write(m, e, p, extra = {}) {
  const a = Object.fromEntries(
    Object.entries(attrs(e)).filter(([k]) => !controls.test(k)),
  );
  const node = m.doc.createElementNS("http://www.w3.org/2000/svg", "path");
  const d = pathData(p);
  check(d && !/Infinity|NaN/.test(d), "Empty or nonfinite geometry");
  setAttrs(node, { ...a, d, ...extra });
  e.parentNode.replaceChild(node, e);
  if (a.id) m.ids.set(a.id, node);
  m.nodes[m.nodes.indexOf(e)] = node;
  return node;
}
function bounded(e) {
  const p = asPath(e);
  check(
    parts(p).reduce((n, q) => n + q.segments.length, 0) <= 4096,
    "Select a smaller path",
  );
  return p;
}
function simple(p, i = 0) {
  const q = parts(p)[i];
  check(q && q.segments.length > 1, "Expected a nonempty subpath");
  return q;
}
function reshapeNode(s, type) {
  if (type === "cusp") {
    s.clearHandles();
    return;
  }
  const a = s.previous?.point || s.point,
    b = s.next?.point || s.point;
  const v = b.subtract(a).normalize();
  if (type === "auto") {
    s.handleIn = v.multiply(-s.point.getDistance(a) / 3);
    s.handleOut = v.multiply(s.point.getDistance(b) / 3);
    return;
  }
  const out = s.handleOut.length
    ? s.handleOut.normalize()
    : s.handleIn.length
      ? s.handleIn.normalize().negate()
      : v;
  const length =
    s.handleOut.length || s.handleIn.length || s.point.getDistance(b) / 3;
  s.handleOut = out.multiply(length);
  s.handleIn = out.multiply(
    -(type === "symmetric"
      ? length
      : s.handleIn.length || s.point.getDistance(a) / 3),
  );
}
function refine(m, e, p, o, ctx) {
  const q = simple(p, o.subpath),
    [x, y, w, h] = o.region;
  const blocked = new Set(o.locked),
    amount = o.strength ?? 1;
  let img, vb;
  if (o.sourceRadius) {
    untransformed(e);
    const source = ctx.original?.();
    check(source, "No original raster for edge fitting");
    img = fit(raster(Buffer.from(source)), 1024, false);
    vb = m.box ?? [0, 0, img.width, img.height];
  }
  const inside = (pt) =>
    pt.x >= x && pt.x <= x + w && pt.y >= y && pt.y <= y + h;
  const copy = q.clone({ insert: false }),
    changed = [];
  for (const s of copy.segments) {
    if (!inside(s.point) || blocked.has(s.index)) continue;
    if (img) {
      const [l, t, bw, bh] = vb,
        sx = img.width / bw,
        sy = img.height / bh;
      const px = Math.round((s.point.x - l) * sx),
        py = Math.round((s.point.y - t) * sy),
        r = o.sourceRadius;
      let best = 0,
        at = s.point;
      for (
        let i = Math.max(1, px - r);
        i <= Math.min(px + r, img.width - 2);
        i++
      )
        for (
          let j = Math.max(1, py - r);
          j <= Math.min(py + r, img.height - 2);
          j++
        ) {
          const pt = new paper.Point(l + i / sx, t + j / sy);
          if (!inside(pt)) continue;
          let edge = 0;
          for (let c = 0; c < 4; c++) {
            const n = (j * img.width + i) * 4 + c,
              d = img.data;
            edge +=
              Math.abs(d[n - 4] - d[n + 4]) +
              Math.abs(d[n - 4 * img.width] - d[n + 4 * img.width]);
          }
          const score = edge / (1 + Math.hypot(px - i, py - j));
          if (score > best) {
            best = score;
            at = pt;
          }
        }
      s.point = s.point.add(at.subtract(s.point).multiply(amount));
    }
    reshapeNode(s, "auto");
    const original = q.segments[s.index];
    if (img) original.point = s.point;
    for (const key of ["handleIn", "handleOut"])
      original[key] = original[key].add(
        s[key].subtract(original[key]).multiply(amount),
      );
    changed.push(s.index);
  }
  check(changed.length, "No editable nodes inside region");
  return { count: changed.length, indices: changed.slice(0, 100) };
}
function warp(p, corners) {
  const { x, y, width, height } = p.bounds;
  check(width && height, "Envelope requires width and height");
  const [a, b, c, d] = corners.map((v) => new paper.Point(...v));
  function map(pt) {
    const u = (pt.x - x) / width,
      v = (pt.y - y) / height;
    return a
      .multiply((1 - u) * (1 - v))
      .add(b.multiply(u * (1 - v)))
      .add(c.multiply(u * v))
      .add(d.multiply((1 - u) * v));
  }
  for (const q of parts(p))
    for (const s of q.segments) {
      const pt = map(s.point);
      for (const k of ["handleIn", "handleOut"])
        s[k] = map(s.point.add(s[k])).subtract(pt);
      s.point = pt;
    }
}
function effects(m, e, p, o) {
  const source = e.getAttribute("data-fw-source") || pathData(p);
  check(source.length <= 160000, "Effect source too large");
  const list = stack.parse(
    JSON.parse(e.getAttribute("data-fw-effects") || "[]"),
  );
  const i = o.index;
  if (o.mode === "expand") {
    setAttrs(e, { "data-fw-source": null, "data-fw-effects": null });
    return { expanded: list.length };
  }
  if (o.mode === "add") list.push(o.effect);
  else {
    check(i < list.length, "Invalid effect index");
    if (o.mode === "update") list[i] = o.effect;
    if (o.mode === "remove") list.splice(i, 1);
    if (o.mode === "reorder") {
      check(o.to < list.length, "Invalid destination");
      list.splice(o.to, 0, list.splice(i, 1)[0]);
    }
  }
  stack.parse(list);
  const path = paper.PathItem.create(source);
  check(
    parts(path).reduce((n, q) => n + q.segments.length, 0) <= 4096,
    "Effect source too large",
  );
  for (const f of list) {
    switch (f.type) {
      case "mirror":
        path.scale(
          f.axis === "x" ? -1 : 1,
          f.axis === "y" ? -1 : 1,
          path.bounds.center,
        );
        break;
      case "scale":
        path.scale(f.x, f.y, path.bounds.center);
        break;
      case "rotate":
        path.rotate(f.degrees, path.bounds.center);
        break;
      case "warp":
        warp(path, f.corners);
        break;
      case "smooth":
        for (const q of parts(path))
          q.smooth({ type: "catmull-rom", factor: f.factor });
        break;
      case "simplify":
        for (const q of parts(path)) q.simplify(f.tolerance);
        break;
    }
  }
  write(m, e, path, {
    "data-fw-source": list.length ? source : null,
    "data-fw-effects": list.length ? JSON.stringify(list) : null,
  });
  return { effects: list };
}
function stroke(m, e, p, o) {
  check(!p.children && !p.closed && p.length > 0, "Use one open centerline");
  check(!e.hasAttribute("style"), "Convert inline styles to attributes first");
  const n = o.samples ?? 96,
    profile = o.profile;
  if (profile)
    check(
      profile[0][0] === 0 &&
        profile.at(-1)[0] === 1 &&
        profile.every(([t, w], i) => w >= 0 && (!i || t > profile[i - 1][0])) &&
        profile.some((v) => v[1] > 0),
      "Widths must be nonnegative and ordered from 0 to 1",
    );
  function width(t, normal) {
    if (profile) {
      const i = Math.max(
          1,
          profile.findIndex((v) => v[0] >= t),
        ),
        [a, w] = profile[i - 1],
        [b, z] = profile[i];
      let k = (t - a) / (b - a);
      if (o.interpolation !== "linear") k = k * k * (3 - 2 * k);
      return w + (z - w) * k;
    }
    const f = {
      calligraphy:
        0.12 +
        0.88 *
          Math.abs(
            Math.cos(((normal.angle - (o.angle ?? 45)) * Math.PI) / 180),
          ),
      ink: Math.sin(Math.PI * t) ** 0.6,
      taper: 1 - t,
      wave: 0.65 + 0.35 * Math.cos(8 * Math.PI * t),
    };
    return f[o.brush] * o.width;
  }
  const left = [],
    right = [];
  const positions = new Set(Array.from({ length: n + 1 }, (_, i) => i / n));
  for (const [t] of profile ?? []) positions.add(t);
  for (const t of [...positions].sort((a, b) => a - b)) {
    const at = p.getLocationAt(t * p.length),
      normal = at.normal;
    const off = normal.multiply(width(t, normal) / 2);
    left.push(at.point.add(off));
    right.push(at.point.subtract(off));
  }
  const outline = new paper.Path([...left, ...right.reverse()]);
  outline.closed = true;
  const ink = inherited(e, "stroke");
  write(m, e, outline, {
    fill: o.fill ?? (ink && ink !== "none" ? ink : "#000"),
    stroke: "none",
    "fill-opacity": inherited(e, "stroke-opacity") ?? 1,
  });
}
export function regions(m, selector) {
  const elements = select(m, selector);
  check(
    elements.length >= 2 && elements.length <= 8,
    "Select 2–8 closed siblings",
  );
  let pieces = [],
    work = 0;
  for (const [index, e] of elements.entries()) {
    check(
      e.parentNode === elements[0].parentNode && !e.hasAttribute("transform"),
      "Select untransformed sibling shapes",
    );
    const p = bounded(e);
    check(
      !p.children &&
        p.closed &&
        p.segments.length <= 256 &&
        !p.getIntersections().length,
      "Expected simple closed paths of at most 256 nodes",
    );
    let rest = p;
    const next = [];
    function add(path, ids) {
      if (Math.abs(path.area) < 1e-8) return;
      const groups = [];
      for (const sub of parts(path)
        .slice()
        .sort((a, b) => Math.abs(b.area) - Math.abs(a.area))) {
        const owner = groups.find(
          (g) => g.contains(sub.interiorPoint) && g.clockwise !== sub.clockwise,
        );
        if (owner) {
          const i = groups.indexOf(owner);
          groups[i] = owner.subtract(sub.clone({ insert: false }), {
            insert: false,
          });
        } else if (Math.abs(sub.area) > 1e-8)
          groups.push(sub.clone({ insert: false }));
      }
      for (const region of groups) next.push({ path: region, ids });
      check(next.length <= 64, "Too many regions");
    }
    for (const { path, ids } of pieces) {
      work +=
        parts(path).reduce((a, b) => a + b.segments.length, 0) *
        p.segments.length;
      check(work <= 200000, "Region complexity limit");
      add(path.subtract(p), ids);
      add(path.intersect(p), [...ids, index]);
      if (rest.length) rest = rest.subtract(path);
    }
    add(rest, [index]);
    pieces = next;
  }
  return { pieces, elements };
}
function build(m, selector, o) {
  const { pieces, elements } = regions(m, selector);
  const selected = [...new Set(o.keep)].map((i) => {
    check(pieces[i], "Unknown region " + i);
    return pieces[i].path;
  });
  const result =
    o.merge === false ? selected : [selected.reduce((p, q) => p.unite(q))];
  const last = elements.at(-1),
    parent = last.parentNode,
    after = last.nextSibling;
  for (const [i, p] of result.entries()) {
    const node = create(m, parent, "path", {
      d: pathData(p),
      fill: o.fill ?? inherited(last, "fill") ?? "#000",
      ...(o.id ? { id: i ? o.id + "-" + i : o.id } : {}),
    });
    parent.insertBefore(node, after);
  }
  for (const e of elements)
    if (o.preserveSources) e.setAttribute("display", "none");
    else parent.removeChild(e);
  return { regions: pieces.length, created: result.length };
}
const key = "data-fw-constraints";
function persistent(list) {
  check(
    list.every(
      (r) =>
        (r.type !== "mirror" || r.other) &&
        [r.target, r.reference, r.other ?? "#x"].every((s) =>
          s.startsWith("#"),
        ),
    ),
    "Persist id-based constraints and supply other as the mirror axis",
  );
  const graph = new Map();
  for (const { target, reference, other } of list) {
    if (!graph.has(target)) graph.set(target, new Set());
    graph.get(target).add(reference);
    if (other) graph.get(target).add(other);
  }
  const ordered = [],
    done = new Set(),
    active = new Set();
  function visit(id) {
    if (done.has(id) || !graph.has(id)) return;
    check(!active.has(id), "Cyclic constraints");
    active.add(id);
    for (const ref of graph.get(id)) visit(ref);
    active.delete(id);
    done.add(id);
    ordered.push(...list.filter((r) => r.target === id));
  }
  for (const target of graph.keys()) visit(target);
  return ordered;
}
function solve(m, list) {
  for (const rule of list) {
    const { target, reference, type, axis = "x", offset = 0 } = rule;
    const e = one(m, target),
      ref = one(m, reference);
    check(
      e !== ref &&
        e.parentNode === ref.parentNode &&
        !e.hasAttribute("transform") &&
        !ref.hasAttribute("transform"),
      "Use distinct untransformed sibling shapes",
    );
    check(
      !e.hasAttribute("data-fw-effects"),
      "Expand live effects before constraining the target",
    );
    const p = bounded(e),
      q = bounded(ref);
    const a = p.bounds.clone(),
      b = q.bounds.clone(),
      delta = new paper.Point(0, 0);
    const dim = axis === "x" ? "width" : "height";
    switch (type) {
      case "center_on_axis":
        if (rule.angle === undefined)
          delta[axis] = b.center[axis] - a.center[axis] + offset;
        else {
          const normal = new paper.Point(0, 1).rotate(rule.angle);
          p.translate(
            normal.multiply(b.center.subtract(a.center).dot(normal) + offset),
          );
        }
        break;
      case "concentric":
        p.translate(b.center.subtract(a.center));
        break;
      case "gap":
        delta[axis] =
          b.center[axis] - a.center[axis] + (a[dim] + b[dim]) / 2 + offset;
        break;
      case "distance":
        delta[axis] = b.center[axis] - a.center[axis] + offset;
        break;
      case "midpoint": {
        check(rule.other, "Supply other for midpoint");
        const other = one(m, rule.other);
        check(
          other.parentNode === e.parentNode && !other.hasAttribute("transform"),
          "Use an untransformed sibling",
        );
        delta[axis] =
          (b.center[axis] + bounded(other).bounds.center[axis]) / 2 -
          a.center[axis];
        break;
      }
      case "mirror": {
        const center = rule.other ? one(m, rule.other) : ref;
        check(
          center.parentNode === e.parentNode &&
            !center.hasAttribute("transform"),
          "Use an untransformed axis reference",
        );
        const about = rule.other ? bounded(center).bounds.center : b.center;
        const copy = rule.other ? q : p;
        copy.scale(axis === "x" ? -1 : 1, axis === "y" ? -1 : 1, about);
        write(m, e, copy);
        continue;
      }
      case "equal_size":
      case "equal_height":
      case "equal_width":
        check(
          a.width && a.height && b.width && b.height,
          "Need nonzero dimensions",
        );
        p.scale(
          type === "equal_height" ? 1 : b.width / a.width,
          type === "equal_width" ? 1 : b.height / a.height,
          a.center,
        );
        break;
      case "contain":
        check(
          a.width <= b.width && a.height <= b.height,
          "Target larger than container",
        );
        delta.x = Math.max(b.left - a.left, Math.min(b.right - a.right, 0));
        delta.y = Math.max(b.top - a.top, Math.min(b.bottom - a.bottom, 0));
        break;
      default: {
        const t = simple(p),
          r = simple(q),
          s = rule.end === "end" ? t.lastSegment : t.firstSegment,
          u = rule.referenceEnd === "start" ? r.firstSegment : r.lastSegment;
        if (type === "parallel" || type === "perpendicular") {
          const angle = (v) =>
            v.lastSegment.point.subtract(v.firstSegment.point).angle;
          p.rotate(
            angle(r) - angle(t) + (type === "parallel" ? 0 : 90),
            a.center,
          );
        } else {
          p.translate(u.point.subtract(s.point));
          if (type === "tangent") {
            const k = rule.end === "end" ? "handleIn" : "handleOut",
              v = r.getTangentAt(rule.referenceEnd === "start" ? 0 : r.length);
            s[k] = v.multiply(
              (rule.referenceEnd === "start" ? -1 : 1) *
                (s[k].length || t.length / 3),
            );
          }
        }
      }
    }
    p.translate(delta);
    write(m, e, p);
  }
}
export function refreshConstraints(m) {
  const raw = m.root.getAttribute(key);
  if (raw) {
    check(raw.length < 10000, "Constraint data too large");
    const list = rules.parse(JSON.parse(raw));
    project(() => solve(m, persistent(list)));
  }
}
export function draw(m, { action, selector, params: o }, ctx) {
  return project(() => {
    if (action === "apply_constraints") {
      if (o.persist) {
        setAttrs(m.root, {
          [key]: o.constraints.length ? JSON.stringify(o.constraints) : null,
        });
      } else solve(m, o.constraints);
      return { constraints: o.constraints.length };
    }
    if (action === "shape_builder") return build(m, selector, o);
    const e = one(m, selector),
      p = bounded(e);
    if (action === "apply_live_effect") return effects(m, e, p, o);
    check(!e.hasAttribute("data-fw-effects"), "Expand live effects first");
    let report = {};
    if (action === "edit_curve_nodes") {
      const q = simple(p, o.subpath);
      for (const n of o.nodes) {
        const s = q.segments[n.index];
        check(s, "Node index out of range");
        if (n.point) s.point = new paper.Point(...n.point);
        if (n.handleOut) s.handleOut = new paper.Point(...n.handleOut);
        if (n.handleIn) {
          s.handleIn = new paper.Point(...n.handleIn);
          if (!n.handleOut && n.type !== "cusp" && s.handleIn.length)
            s.handleOut = s.handleIn
              .normalize(
                n.type === "symmetric"
                  ? s.handleIn.length
                  : s.handleOut.length || s.handleIn.length,
              )
              .negate();
        }
        if (n.type !== "cusp" || (!n.handleIn && !n.handleOut))
          reshapeNode(s, n.type);
      }
    } else if (action === "refine_region") report = refine(m, e, p, o, ctx);
    else if (action === "warp_geometry") warp(p, o.corners);
    else if (action === "apply_brush" || action === "variable_width_stroke") {
      stroke(m, e, p, o);
      return { action, matches: 1 };
    } else throw Error("Unknown drawing operation");
    write(m, e, p);
    return { action, matches: 1, ...report };
  });
}
