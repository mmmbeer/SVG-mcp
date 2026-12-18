export { hex } from "./paints.js";
import { matchPalette, hex } from "./paints.js";
import paper from "paper/dist/paper-core.js";
import { check, select, setAttrs, geometry, serialize } from "./svg.js";
import { asPath } from "./paths.js";
import { create } from "./contours.js";
import { attrs } from "./revisions.js";

function one(m, sel) {
  const matches = select(m, sel);
  check(matches.length === 1, "Choose one element for " + sel);
  return matches[0];
}
export function defs(m) {
  return (
    m.nodes.find((e) => e.tagName === "defs" && e.parentNode === m.root) ??
    create(m, m.root, "defs", {})
  );
}
export function paint(e, values) {
  let style = e.getAttribute("style");
  if (style) {
    style = style
      .split(";")
      .filter((s) => !Object.hasOwn(values, s.split(":")[0].trim()))
      .join(";");
    if (style.trim()) e.setAttribute("style", style);
    else e.removeAttribute("style");
  }
  setAttrs(e, values);
}
function layers(m, o) {
  const groups = m.nodes.filter(
    (e) => e.tagName === "g" && e.parentNode === m.root,
  );
  if (o.mode === "create") {
    check(o.id, "Supply layer id");
    create(m, m.root, "g", { id: o.id, "data-layer": o.label ?? o.id });
    return { id: o.id };
  }
  if (o.mode === "unisolate") {
    for (const g of groups)
      if (g.hasAttribute("data-previous-display"))
        setAttrs(g, {
          display: g.getAttribute("data-previous-display") || null,
          "data-previous-display": null,
        });
    return { layers: groups.length };
  }
  const e = one(m, o.selector);
  check(groups.includes(e), "Select a top-level group");
  switch (o.mode) {
    case "rename":
      check(o.label, "Supply label");
      e.setAttribute("data-layer", o.label);
      break;
    case "reorder": {
      check(o.index < groups.length, "Layer index out of range");
      const target = groups.filter((g) => g !== e)[o.index];
      m.root.insertBefore(e, target ?? null);
      break;
    }
    case "show":
    case "hide":
      paint(e, { display: o.mode === "show" ? null : "none" });
      break;
    case "unlock":
    case "lock":
      setAttrs(e, { "data-locked": o.mode === "lock" ? "true" : null });
      break;
    case "isolate":
      for (const g of groups) {
        if (!g.hasAttribute("data-previous-display"))
          g.setAttribute(
            "data-previous-display",
            g.getAttribute("display") ?? "",
          );
        setAttrs(g, { display: g === e ? null : "none" });
      }
      break;
  }
  return { id: e.getAttribute("id"), mode: o.mode };
}
function gradient(m, o) {
  const old = select(m, "#" + o.id)[0];
  if (old) {
    check(
      ["linearGradient", "radialGradient"].includes(old.tagName),
      "ID already in use",
    );
    old.parentNode.removeChild(old);
  }
  const [x1, y1] = o.start ?? [0, 0],
    [x2, y2] = o.end ?? [1, 0],
    [cx, cy] = o.center ?? [0.5, 0.5];
  const g = create(m, defs(m), o.mode + "Gradient", {
    id: o.id,
    ...(o.mode === "linear"
      ? { x1, y1, x2, y2 }
      : { cx, cy, r: o.radius ?? 0.5 }),
  });
  for (const s of o.stops.sort((a, b) => a.offset - b.offset))
    create(m, g, "stop", {
      offset: s.offset,
      "stop-color": s.color,
      "stop-opacity": s.opacity ?? 1,
    });
  if (o.selector) {
    const targets = select(m, o.selector);
    check(targets.length, "No paint targets");
    for (const e of targets)
      paint(e, { [o.paint ?? "fill"]: "url(#" + o.id + ")" });
  }
  return { id: o.id, stops: o.stops.length };
}
function mask(m, o) {
  const shape = one(m, o.source),
    targets = select(m, o.selector),
    clip = o.mode === "clip";
  check(
    targets.length &&
      targets.every((t) => t !== shape && t.parentNode === shape.parentNode),
    "Choose distinct sibling shapes",
  );
  const el = create(m, defs(m), clip ? "clipPath" : "mask", { id: o.id });
  if (o.mode === "knockout") {
    create(m, el, "rect", {
      x: "-100%",
      y: "-100%",
      width: "300%",
      height: "300%",
      fill: "white",
    });
  }
  if (!clip)
    for (const e of [shape, ...Array.from(shape.getElementsByTagName("*"))])
      paint(e, { fill: o.mode === "knockout" ? "black" : "white" });
  el.appendChild(shape);
  for (const t of targets)
    paint(t, { [clip ? "clip-path" : "mask"]: "url(#" + o.id + ")" });
  return { id: o.id, matches: targets.length };
}
export function rgb(v) {
  if (/^#[a-f\d]{3}$/i.test(v))
    v =
      "#" +
      v
        .slice(1)
        .split("")
        .map((x) => x + x)
        .join("");
  if (/^#[a-f\d]{6}$/i.test(v))
    return v
      .slice(1)
      .match(/../g)
      .map((x) => parseInt(x, 16));
  if (/^rgb\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*\)$/i.test(v))
    return v.match(/\d+/g).map(Number);
}
export function nearest(data, i, colors) {
  let best = Infinity,
    j = 0;
  for (let k = 0; k < colors.length; k++) {
    const c = colors[k],
      d =
        (data[i] - c[0]) ** 2 +
        (data[i + 1] - c[1]) ** 2 +
        (data[i + 2] - c[2]) ** 2;
    if (d < best) {
      best = d;
      j = k;
    }
  }
  return j;
}
export function reduceColors(entries, n) {
  const sorted = [...entries]
    .sort((a, b) => b[1] - a[1])
    .map(([c, w]) => [rgb(c), w]);
  check(sorted.length, "No explicit colors");
  const pal = [sorted[0][0]];
  while (pal.length < Math.min(sorted.length, n)) {
    let max = 0,
      next;
    for (const [c, w] of sorted) {
      const near = pal[nearest(c, 0, pal)],
        d = c.reduce((s, v, i) => s + (v - near[i]) ** 2, 0) * Math.sqrt(w);
      if (d > max) {
        max = d;
        next = c;
      }
    }
    if (!next) break;
    pal.push(next);
  }
  return pal;
}
function quantize(m, o) {
  const selected = new Set(select(m, o.selector));
  const entries = new Map(),
    changes = [];
  for (const e of m.nodes) {
    let n = e;
    while (n && !selected.has(n)) n = n.parentNode;
    if (!n) continue;
    for (const k of ["fill", "stroke", "color", "stop-color", "style"]) {
      if (!e.hasAttribute(k)) continue;
      const v = e.getAttribute(k);
      const collect = (s) => {
        const c = rgb(s.trim());
        if (!c) return;
        const h = hex(c);
        entries.set(h, 1 + (entries.get(h) ?? 0));
        return c;
      };
      if (k === "style")
        v.replace(
          /(?:^|;)\s*(?:fill|stroke|color|stop-color)\s*:\s*([^;]+)/gi,
          (_, s) => collect(s),
        );
      else collect(v);
      changes.push([e, k, v]);
    }
  }
  check(entries.size, "No matching hex or rgb paints");
  const pal = o.palette?.map(rgb) ?? reduceColors(entries, o.colors ?? 6);
  const match = matchPalette(pal, o.lightnessWeight);
  const protectedColors = new Set(o.protect?.map((x) => x.toLowerCase()));
  function map(s) {
    const c = rgb(s.trim());
    if (!c || protectedColors.has(hex(c))) return s;
    return hex(o.action === "map_palette" ? match(c) : pal[nearest(c, 0, pal)]);
  }
  for (const [e, k, v] of changes)
    e.setAttribute(
      k,
      k === "style"
        ? v.replace(
            /((?:^|;)\s*(?:fill|stroke|color|stop-color)\s*:\s*)([^;]+)/gi,
            (_, prefix, s) => prefix + map(s),
          )
        : map(v),
    );
  return { palette: pal.map(hex), original: entries.size };
}
function clean(m, o) {
  const seen = new Map();
  let removed = 0,
    nodes = 0;
  const src = serialize(m.root);
  const selected = new Set(geometry(m, o.selector));
  for (const e of geometry(m, "*").reverse()) {
    let host = e;
    while (host && !selected.has(host)) host = host.parentNode;
    if (!host || e === m.root) continue;
    const id = e.getAttribute("id");
    if (id && src.includes("#" + id)) continue;
    let drop =
      e.tagName === "g" &&
      !e.getElementsByTagName("*").length &&
      !e.textContent.trim();
    if (/^(path|rect|polygon|polyline|circle|ellipse)$/.test(e.tagName)) {
      const p = asPath(e),
        { id, ...rest } = attrs(e);
      const key = JSON.stringify([e.tagName, rest]);
      if (!seen.has(e.parentNode)) seen.set(e.parentNode, new Set());
      const keys = seen.get(e.parentNode);
      drop =
        keys.has(key) ||
        !!(o.minArea && p.closed && Math.abs(p.area) < o.minArea);
      keys.add(key);
      if (!drop && e.tagName === "path") {
        const parts = p.children ?? [p];
        let count = 0;
        for (const q of parts) {
          const before = q.segments.length;
          q.reduce({ simplify: true });
          count += before - q.segments.length;
        }
        if (count && p.getPathData()) {
          nodes += count;
          e.setAttribute("d", p.getPathData(null, 9));
        }
      }
    }
    if (drop) {
      e.parentNode.removeChild(e);
      removed++;
    }
  }
  return { removed, nodes };
}
export function illustration(m, o) {
  if (o.action === "manage_layers") return layers(m, o);
  if (o.action === "edit_gradient") return gradient(m, o);
  if (o.action === "create_mask") return mask(m, o);
  if (o.action === "quantize_palette" || o.action === "map_palette")
    return quantize(m, o);
  const els = select(m, o.selector);
  check(els.length, "Empty selection");
  if (o.action === "manage_transparency") {
    const props = Object.fromEntries(
      Object.entries({
        opacity: o.opacity,
        "fill-opacity": o.fillOpacity,
        "stroke-opacity": o.strokeOpacity,
      }).filter(([, v]) => v !== undefined),
    );
    check(Object.keys(props).length, "Choose an opacity");
    for (const e of els) paint(e, props);
    return { matches: els.length };
  }
  const project = new paper.Project();
  try {
    if (o.action === "clean_artwork") return clean(m, o);
    check(els.length <= 100, "Select at most 100 shading targets");
    for (const el of els) {
      const p = asPath(el);
      check(p.closed, "Shade closed shapes");
      for (const sign of [-1, 1]) {
        const q = p.clone();
        q.translate([sign * o.dx, sign * o.dy]);
        const band = p.subtract(q);
        check(band.getPathData(), "Increase shading displacement");
        const e = create(m, el.parentNode, "path", {
          d: band.getPathData(null, 8),
          fill: sign === 1 ? o.highlight : o.shadow,
          stroke: "none",
          opacity: o.opacity ?? 1,
          transform: el.getAttribute("transform") || null,
        });
        el.parentNode.insertBefore(e, el.nextSibling);
      }
    }
    return { bands: els.length * 2 };
  } finally {
    project.remove();
  }
}
