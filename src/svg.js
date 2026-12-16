import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import svgpath from "svgpath";
import { svgPathProperties } from "svg-path-properties";

export const check = (ok, msg) => {
  if (!ok) throw Error(msg);
};
export const serialize = (node) => new XMLSerializer().serializeToString(node);
const ns = "http://www.w3.org/2000/svg";
const tags = new Set(
  "svg g title desc metadata defs path circle rect ellipse line polygon polyline linearGradient radialGradient stop clipPath mask pattern text tspan".split(
    " ",
  ),
);
const attrs = new Set(
  "xmlns xmlns:xlink version id class style viewBox preserveAspectRatio width height d points x y x1 y1 x2 y2 cx cy r rx ry dx dy fill fill-rule fill-opacity stroke stroke-width stroke-dasharray stroke-dashoffset stroke-linecap stroke-linejoin stroke-miterlimit stroke-opacity opacity paint-order color transform vector-effect visibility display clip-path clip-rule clipPathUnits mask maskUnits maskContentUnits patternUnits patternTransform patternContentUnits gradientUnits gradientTransform spreadMethod offset stop-color stop-opacity fx fy fr font-family font-size font-weight font-style text-anchor dominant-baseline letter-spacing shape-rendering role aria-label pathLength desc xml:space".split(
    " ",
  ),
);
export function setAttrs(node, values) {
  for (const [key, value] of Object.entries(values)) {
    check(
      attrs.has(key) || /^data-[\w-]+$/.test(key),
      "Unsupported attribute " + key,
    );
    if (value === null) node.removeAttribute(key);
    else node.setAttribute(key, String(value));
  }
}
export function parse(source) {
  check(Buffer.byteLength(source) <= 800000, "SVG exceeds 800 KB");
  check(
    !/<!DOCTYPE|<!ENTITY|<\?(?!xml\s)/i.test(source),
    "No entities, DTD or processing instructions",
  );
  const doc = new DOMParser({
    onError: (level, msg) => {
      throw Error(msg);
    },
  }).parseFromString(source, "image/svg+xml");
  const root = doc.documentElement;
  check(root?.tagName === "svg", "Expected SVG document");
  if (!root.hasAttribute("xmlns")) root.setAttribute("xmlns", ns);
  check(root.getAttribute("xmlns") === ns, "Invalid SVG namespace");
  const ids = new Set(),
    nodes = [],
    warnings = new Set();
  function visit(el, depth) {
    check(
      depth < 40 && nodes.length < 6000,
      "Too many elements or nested groups",
    );
    nodes.push(el);
    const tag = el.tagName;
    check(
      tags.has(tag) && (tag !== "svg" || !depth),
      "Unsupported element " + tag,
    );
    for (const attr of Array.from(el.attributes)) {
      const k = attr.name,
        v = attr.value;
      check(
        attrs.has(k) || /^data-[\w-]+$/.test(k),
        "Unsupported attribute " + k,
      );
      check(!depth || k !== "xmlns", "Nested namespace");
      if (k === "id") {
        check(v && !ids.has(v), "Missing or duplicate id " + v);
        ids.add(v);
      }
      if (k === "style")
        check(
          v
            .split(";")
            .every(
              (s) =>
                !s.trim() ||
                /^\s*(?:fill(?:-rule|-opacity)?|stroke(?:-[a-z]+)?|opacity|display|visibility|color|font-[a-z]+|stop-color|stop-opacity|vector-effect|clip-path|text-anchor)\s*:/i.test(
                  s,
                ),
            ),
          "Use presentation attributes or simple inline styles",
        );
      if (
        !k.startsWith("xmlns") &&
        !k.startsWith("data-") &&
        k !== "aria-label"
      ) {
        check(
          !/url\s*\(|[\\@{}]|\/\*|(?:https?|javascript|data):/i.test(
            v.replace(/url\(\s*#[\w.-]+\s*\)/gi, ""),
          ),
          "External references and CSS escapes are disabled",
        );
      }
    }
    if (tag === "path") {
      const p = svgpath(el.getAttribute("d") || "");
      check(
        !p.err &&
          p.segments.length &&
          p.segments.every((s) => s.slice(1).every(Number.isFinite)),
        p.err || "Empty or nonfinite path",
      );
    }
    if (tag === "text")
      warnings.add(
        "Server previews use Inter. Outline text for exact typography",
      );
    if (el.hasAttribute("transform"))
      warnings.add("Check transformed geometry before cutting");
    for (let c = el.firstChild; c; c = c.nextSibling)
      if (c.nodeType === 1) visit(c, depth + 1);
  }
  visit(root, 0);
  const box = root
    .getAttribute("viewBox")
    ?.trim()
    .split(/[ ,\s]+/)
    .map(Number);
  if (box)
    check(
      box.length === 4 &&
        box.every(Number.isFinite) &&
        box[2] > 0 &&
        box[3] > 0,
      "Invalid viewBox",
    );
  const w = inches(root.getAttribute("width")),
    h = inches(root.getAttribute("height"));
  const sx = box && w ? box[2] / w : null,
    sy = box && h ? box[3] / h : null;
  const consistent = !sx || !sy || Math.abs(sx / sy - 1) < 0.0001;
  const unitsPerInch = consistent ? sx || sy || (!box ? 96 : null) : null;
  if (!unitsPerInch)
    warnings.add(
      "Physical scale is ambiguous. Supply unitsPerInch or set matching dimensions",
    );
  return { doc, root, nodes, box, w, h, unitsPerInch, warnings: [...warnings] };
}
function inches(s) {
  const m = s?.trim().match(/^([\d.eE+-]+)(mm|cm|in|px|pt|pc|q)?$/i);
  if (!m || !(+m[1] > 0 && Number.isFinite(+m[1]))) return null;
  return (
    +m[1] /
    { mm: 25.4, cm: 2.54, in: 1, px: 96, pt: 72, pc: 6, q: 101.6 }[
      m[2]?.toLowerCase() || "px"
    ]
  );
}
export function inspect(svg, offset = 0, limit = 80) {
  const { nodes, w, h, box, unitsPerInch, warnings } = parse(svg);
  const counts = {};
  for (const el of nodes) counts[el.tagName] = (counts[el.tagName] || 0) + 1;
  return {
    counts,
    widthIn: w,
    heightIn: h,
    viewBox: box,
    unitsPerInch,
    warnings,
    total: nodes.length,
    elements: nodes.slice(offset, offset + limit).map((el, i) => {
      const data = {
        index: offset + i,
        tag: el.tagName,
        attributes: Object.fromEntries(
          Array.from(el.attributes, (a) => [a.name, a.value.slice(0, 160)]),
        ),
      };
      if (el.tagName === "path") {
        const p = new svgPathProperties(el.getAttribute("d"));
        data.length = p.getTotalLength();
        data.start = p.getPointAtLength(0);
        data.end = p.getPointAtLength(data.length);
      }
      return data;
    }),
  };
}
export function select(model, selector = "*") {
  const { nodes } = model;
  const match = selector.match(/^([a-zA-Z]+|\*)?(?:([#.])([\w.-]+))?$/);
  if (/^@\d+$/.test(selector))
    return nodes.slice(+selector.slice(1), +selector.slice(1) + 1);
  check(match && selector, "Use tag, #id, .class, tag.class, * or @index");
  const [, tag, prefix, key] = match;
  return nodes.filter(
    (el) =>
      (!tag || tag === "*" || el.tagName === tag) &&
      (!prefix ||
        (prefix === "#"
          ? el.getAttribute("id") === key
          : el.getAttribute("class")?.split(/\s+/).includes(key))),
  );
}
function inDefs(el) {
  for (let n = el; n?.tagName; n = n.parentNode)
    if (["defs", "clipPath"].includes(n.tagName)) return true;
  return false;
}
export function untransformed(el) {
  for (let n = el; n?.tagName; n = n.parentNode)
    check(
      !n.hasAttribute("transform"),
      "Flatten transforms before measuring cuts",
    );
}
export const geometry = (model, selector) =>
  select(model, selector).filter((e) => !inDefs(e));
function radius(el) {
  if (["circle", "ellipse"].includes(el.tagName)) {
    const r = +el.getAttribute(el.tagName === "circle" ? "r" : "rx");
    if (el.tagName === "ellipse" && r !== +el.getAttribute("ry")) return null;
    check(Number.isFinite(r) && r > 0, "Use positive unitless circle radii");
    return r;
  }
  if (el.tagName !== "path") return null;
  const d = svgpath(el.getAttribute("d")).abs();
  if (
    d.segments.length > 300 ||
    d.segments.filter((s) => s[0] === "M").length !== 1 ||
    !d.segments.some((s) => "ACQ".includes(s[0]))
  )
    return null;
  const p = new svgPathProperties(d.toString()),
    l = p.getTotalLength(),
    r = l / (2 * Math.PI);
  if (!r) return null;
  const pt = (i) => p.getPointAtLength((l * i) / 32),
    a = pt(0),
    b = pt(16),
    end = pt(32);
  if (Math.hypot(a.x - end.x, a.y - end.y) > r * 0.00001) return null;
  for (let i = 0; i < 32; i++) {
    const s = pt(i);
    if (
      Math.abs(
        Math.hypot(s.x - (a.x + b.x) / 2, s.y - (a.y + b.y) / 2) / r - 1,
      ) > 0.003
    )
      return null;
  }
  return r;
}
export function sortCircles(model, op) {
  const list = [];
  for (const el of geometry(model, op.selector)) {
    const r = radius(el);
    if (r) {
      untransformed(el);
      list.push({ el, r });
    }
  }
  check(list.length, "No eligible circles");
  const parent = list[0].el.parentNode;
  check(
    list.every((i) => i.el.parentNode === parent),
    "Select one sibling group at a time to preserve layers",
  );
  const placeholders = list.map(({ el }) => {
    const c = model.doc.createComment("slot");
    parent.replaceChild(c, el);
    return c;
  });
  list.sort((a, b) => (a.r - b.r) * (op.descending ? -1 : 1));
  list.forEach(({ el }, i) => parent.replaceChild(el, placeholders[i]));
  return {
    circles: list.length,
    radii: list.slice(0, 100).map((i) => i.r),
    order: "SVG document order, circle slots only",
  };
}
export function edit(model, op) {
  const selected = select(model, op.selector);
  check(selected.length, "No match for " + op.selector);
  for (const el of selected) {
    switch (op.action) {
      case "set":
        setAttrs(el, op.attributes);
        break;
      case "remove":
        check(el !== model.root, "Cannot delete root");
        el.parentNode.removeChild(el);
        break;
      case "append": {
        const n = model.doc.createElementNS(ns, op.tag);
        setAttrs(n, op.attributes);
        if (op.text) n.textContent = op.text;
        el.appendChild(n);
        break;
      }
      case "duplicate": {
        check(el !== model.root, "Cannot duplicate root");
        const n = el.cloneNode(true);
        n.removeAttribute("id");
        setAttrs(n, op.attributes);
        el.parentNode.insertBefore(n, el.nextSibling);
        break;
      }
      case "path": {
        check(el.tagName === "path", "Expected path");
        const p = svgpath(el.getAttribute("d")).abs().unshort();
        if (op.matrix) p.matrix(op.matrix);
        if (op.unarc) p.unarc();
        if (op.precision !== undefined) p.round(op.precision);
        el.setAttribute("d", p.toString());
        break;
      }
      case "text":
        check(
          ["title", "desc", "text", "tspan", "metadata"].includes(el.tagName),
          "Select a text node",
        );
        el.textContent = op.text;
        break;
    }
  }
  return { action: op.action, matches: selected.length };
}
