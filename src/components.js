import { check, select, setAttrs, parse, serialize } from "./svg.js";
import { create } from "./contours.js";
import { defs, paint } from "./illustration.js";
import { one } from "./drawing.js";
import { paintSchema } from "./capabilities.js";
const styleKey = "data-fw-style",
  master = "data-fw-master",
  appearance = "data-fw-appearance";
const styleName = (id) => "data-fw-paint-" + id;
export function library(m) {
  return {
    styles: Array.from(m.root.attributes)
      .filter((a) => a.name.startsWith("data-fw-paint-"))
      .map((a) => ({
        id: a.name.slice(14),
        paint: paintSchema.parse(JSON.parse(a.value)),
      })),
    symbols: m.nodes
      .filter((e) => e.hasAttribute(master))
      .map((e) => e.getAttribute("id")),
    constraints: JSON.parse(m.root.getAttribute("data-fw-constraints") || "[]"),
  };
}
function styles(m, selector, o, get) {
  const key = styleName(o.id);
  let targets = select(m, selector);
  check(targets.length, "Select style targets");
  if (o.mode === "detach") {
    for (const e of targets)
      if (e.getAttribute(styleKey) === o.id) e.removeAttribute(styleKey);
    return { detached: o.id };
  }
  const src = o.fromFile ? parse(get(o.fromFile)).root : m.root;
  const raw = src.getAttribute(key);
  const value =
    o.mode === "define" ? o.paint : raw && paintSchema.parse(JSON.parse(raw));
  check(
    value && Object.keys(value).length,
    "Supply paint or an existing style",
  );
  if (o.mode === "define" || o.fromFile) {
    const previous = JSON.parse(m.root.getAttribute(key) || "{}");
    const removed = Object.fromEntries(
      Object.keys(paintSchema.parse(previous))
        .filter((k) => !(k in value))
        .map((k) => [k, null]),
    );
    for (const e of m.nodes)
      if (e.getAttribute(styleKey) === o.id) paint(e, { ...removed, ...value });
    m.root.setAttribute(key, JSON.stringify(value));
  }
  for (const e of targets) {
    paint(e, value);
    e.setAttribute(styleKey, o.id);
  }
  return { style: o.id, matches: targets.length };
}
// Give every descendant a fresh ID and rewrite internal paint/clip/use references.
function copy(m, el, top) {
  const node = m.doc.importNode(el, true);
  const items = [node, ...node.getElementsByTagName("*")],
    ids = new Map();
  for (const e of items)
    if (e.hasAttribute("id")) {
      const id = e === node ? top : "fw-" + crypto.randomUUID().slice(0, 13);
      ids.set(e.getAttribute("id"), id);
      e.setAttribute("id", id);
    }
  for (const e of items)
    for (const a of Array.from(e.attributes)) {
      if (/^(xlink:)?href$/.test(a.name) && ids.has(a.value.slice(1)))
        e.setAttribute(a.name, "#" + ids.get(a.value.slice(1)));
      else if (a.value.includes("url("))
        e.setAttribute(
          a.name,
          a.value.replace(/url\(\s*#([\w.-]+)\s*\)/g, (s, id) =>
            ids.has(id) ? "url(#" + ids.get(id) + ")" : s,
          ),
        );
    }
  return node;
}
function symbols(m, e, o, get) {
  if (o.mode === "define") {
    check(
      o.id &&
        !m.ids.has(o.id) &&
        /^(path|rect|circle|ellipse|line|polygon|polyline|g|text)$/.test(
          e.tagName,
        ),
      "Supply an unused master id and a shape or group",
    );
    const use = create(m, e.parentNode, "use", {
      href: "#" + o.id,
      id: e.getAttribute("id"),
    });
    e.parentNode.replaceChild(use, e);
    const g = create(m, defs(m), "g", { id: o.id, [master]: "true" });
    e.removeAttribute("id");
    g.appendChild(e);
    return { master: o.id };
  }
  if (o.mode === "place") {
    check(
      o.id && ["svg", "g"].includes(e.tagName),
      "Supply master id and a destination group or svg",
    );
    if (o.fromFile) {
      const src = parse(get(o.fromFile)).ids.get(o.id);
      check(
        !m.ids.has(o.id) && src?.hasAttribute(master),
        "Missing or conflicting master",
      );
      const clone = copy(m, src, o.id);
      for (const child of [clone, ...clone.getElementsByTagName("*")])
        for (const a of Array.from(child.attributes))
          check(
            !/^(xlink:)?href$/.test(a.name) && !a.value.includes("url("),
            "Import a self-contained master without references",
          );
      defs(m).appendChild(clone);
    } else check(m.ids.get(o.id)?.hasAttribute(master), "Unknown master");
    const use = create(m, e, "use", {
      href: "#" + o.id,
      ...(o.instance ? { id: o.instance } : {}),
      ...(o.transform ? { transform: o.transform } : {}),
    });
    // Overrides on a wrapper cannot replace a child's explicit fill.
    if (o.paint) paint(use, o.paint);
    return { master: o.id, instance: o.instance };
  }
  const src = m.ids.get(e.getAttribute("href")?.slice(1));
  check(
    e.tagName === "use" && src?.hasAttribute(master),
    "Select a linked instance",
  );
  const detached = copy(m, src, e.getAttribute("id"));
  detached.removeAttribute(master);
  for (const a of Array.from(e.attributes))
    if (a.name !== "href") setAttrs(detached, { [a.name]: a.value });
  e.parentNode.replaceChild(detached, e);
  return { detached: true };
}
function appearanceStack(m, e, o) {
  const parent = e.parentNode;
  const id = e.getAttribute("id");
  if (e.hasAttribute(appearance)) {
    const defs = Array.from(e.childNodes).find((n) => n.tagName === "defs");
    const original = defs && Array.from(defs.childNodes).find((n) => n.tagName);
    check(original, "Missing original appearance");
    parent.replaceChild(original, e);
    e = original;
    e.setAttribute("id", id);
    if (o.restore) return { restored: true };
  }
  check(
    !o.restore &&
      o.layers &&
      /^(path|circle|ellipse|rect|polygon|polyline|line|text)$/.test(e.tagName),
    "Choose a shape and supply layers, or restore a stack",
  );
  check(
    Buffer.byteLength(serialize(e)) * (o.layers.length + 1) < 800000,
    "Appearance too large",
  );
  const group = create(m, parent, "g", { id, [appearance]: "true" });
  parent.replaceChild(group, e);
  e.removeAttribute("id");
  create(m, group, "defs", {}).appendChild(e);
  for (const layer of o.layers) {
    const item = e.cloneNode(true);
    for (const n of item.getElementsByTagName("*")) n.removeAttribute("id");
    paint(item, layer.paint);
    if (layer.dx || layer.dy)
      item.setAttribute(
        "transform",
        "translate(" +
          (layer.dx || 0) +
          " " +
          (layer.dy || 0) +
          ") " +
          (item.getAttribute("transform") || ""),
      );
    group.appendChild(item);
  }
  return { layers: o.layers.length };
}
export function component(m, { action, selector, params }, ctx) {
  if (action === "manage_styles") return styles(m, selector, params, ctx.get);
  const el = one(m, selector);
  if (action === "manage_symbols") return symbols(m, el, params, ctx.get);
  return appearanceStack(m, el, params);
}
