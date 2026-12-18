import { draw, refreshConstraints } from "./drawing.js";
import { component } from "./components.js";
import { finish } from "./finish.js";
import { typography } from "./fonts.js";
import { precision } from "./precision.js";
import { illustration } from "./illustration.js";
import { assignIds, snapshotLocks, verifyLocks } from "./revisions.js";
import paper from "paper/dist/paper-core.js";
import svgpath from "svgpath";
import {
  check,
  select,
  setAttrs,
  edit,
  sortCircles,
  parse,
  validateDocument,
  serialize,
} from "./svg.js";
import { resizeNicks } from "./nicks.js";

import { asPath } from "./paths.js";
function unique(m, s) {
  const els = select(m, s);
  check(els.length === 1, "Expected one match for " + s);
  return els[0];
}
function arrange(m, op) {
  const els = select(m, op.selector);
  const parent = els[0]?.parentNode;
  check(
    els.length && els.every((e) => e !== m.root && e.parentNode === parent),
    "Select siblings below the root",
  );
  if (op.action === "group") {
    const g = m.doc.createElementNS(
      m.root.namespaceURI || m.root.getAttribute("xmlns"),
      "g",
    );
    setAttrs(g, op.attributes || {});
    parent.insertBefore(g, els[0]);
    for (const e of els) g.appendChild(e);
  } else if (op.action === "ungroup") {
    for (const e of els) {
      check(
        e.tagName === "g" &&
          Array.from(e.attributes).every((a) =>
            ["id", "class"].includes(a.name),
          ),
        "Flatten group attributes first",
      );
      while (e.firstChild) parent.insertBefore(e.firstChild, e);
      parent.removeChild(e);
    }
  } else {
    const target = op.into ? unique(m, op.into) : parent;
    check(
      ["svg", "g", "defs", "clipPath", "mask"].includes(target.tagName) &&
        !els.some((e) => e === target || e.contains(target)),
      "Invalid destination",
    );
    for (const e of op.back ? [...els].reverse() : els)
      target.insertBefore(e, op.back ? target.firstChild : null);
  }
  return { action: op.action, matches: els.length };
}
const operations = {
  union: "unite",
  difference: "subtract",
  intersection: "intersect",
  xor: "exclude",
};
function reshape(m, op) {
  const els = select(m, op.selector);
  check(els.length > 0 && els.length <= 400, "Select 1 to 400 shapes");
  const project = new paper.Project();
  try {
    const summary = [];
    for (const el of els) {
      let p = asPath(el);
      if (op.action === "boolean") {
        const other = unique(m, op.other);
        check(
          els.length === 1 &&
            other !== el &&
            other.parentNode === el.parentNode &&
            !el.hasAttribute("transform") &&
            !other.hasAttribute("transform"),
          "Select two untransformed siblings",
        );
        p = p[operations[op.mode]](asPath(other));
        other.parentNode.removeChild(other);
      } else if (op.action === "align") {
        const target = unique(m, op.other);
        check(
          target.parentNode === el.parentNode &&
            !el.hasAttribute("transform") &&
            !target.hasAttribute("transform"),
          "Align untransformed siblings",
        );
        const q = asPath(target),
          dx = op.horizontal
            ? q.bounds[op.horizontal] - p.bounds[op.horizontal]
            : 0,
          dy = op.vertical ? q.bounds[op.vertical] - p.bounds[op.vertical] : 0;
        p.translate(dx, dy);
      } else if (op.action === "shape") {
        for (const sub of p.children || [p]) {
          switch (op.mode) {
            case "simplify":
              sub.simplify(op.tolerance ?? 1);
              break;
            case "smooth":
              sub.smooth();
              break;
            case "flatten":
              sub.flatten(op.tolerance ?? 0.25);
              break;
            case "reverse":
              sub.reverse();
              break;
            case "close":
              sub.closed = true;
              break;
            case "open":
              sub.closed = false;
              break;
          }
        }
      } else if (op.action === "node") {
        const path = p.children?.[op.subpath ?? 0] ?? p;
        const seg = path.segments?.[op.index];
        check(seg, "Node index out of range");
        if (op.remove) seg.remove();
        else if (op.insert)
          path.insert(
            op.index,
            new paper.Segment(op.insert, op.handleIn, op.handleOut),
          );
        else
          for (const key of ["point", "handleIn", "handleOut"])
            if (op[key]) seg[key] = new paper.Point(...op[key]);
      }
      const d = p.getPathData(null, 8);
      check(d, "Empty path result");
      const node = m.doc.createElementNS(m.root.getAttribute("xmlns"), "path");
      for (const a of Array.from(el.attributes))
        if (
          !/^(d|x|y|width|height|r|rx|ry|cx|cy|x1|x2|y1|y2|points)$/.test(
            a.name,
          )
        )
          node.setAttribute(a.name, a.value);
      node.setAttribute("d", svgpath(d).abs().toString());
      el.parentNode.replaceChild(node, el);
      summary.push({ bounds: p.bounds.toJSON().slice(1), area: p.area });
    }
    return {
      action: op.action,
      matches: els.length,
      summary: summary.slice(0, 40),
    };
  } finally {
    project.remove();
  }
}
export function measure(svg, selector, offset = 0) {
  const m = parse(svg),
    el = unique(m, selector),
    project = new paper.Project();
  try {
    const p = asPath(el);
    const nodes = (p.children || [p]).flatMap((path, subpath) =>
      path.segments.map((s, index) => ({
        subpath,
        index,
        point: [s.point.x, s.point.y],
        handleIn: [s.handleIn.x, s.handleIn.y],
        handleOut: [s.handleOut.x, s.handleOut.y],
      })),
    );
    return {
      bounds: p.bounds.toJSON().slice(1),
      length: p.length,
      area: p.area,
      space: "local coordinates before transforms",
      count: nodes.length,
      nodes: nodes.slice(offset, offset + 100),
    };
  } finally {
    project.remove();
  }
}
export function apply(svg, ops, canonicalInput = false, ctx = {}) {
  const results = [];
  let m = parse(svg);
  let locked = svg.includes("data-locked");
  let bytes = Buffer.byteLength(svg);
  // The common paint-only case cannot change references, geometry, IDs or
  // stylesheets. Bound the added bytes conservatively until the next flush.
  let indexed =
    canonicalInput &&
    m.nodes.every(
      (e) =>
        e.hasAttribute("id") || /^(title|desc|metadata|style)$/.test(e.tagName),
    );
  for (const op of ops) {
    const locks = locked
      ? snapshotLocks(m, op.action === "manage_layers" && op.mode === "unlock")
      : [];
    let result;
    switch (op.action) {
      case "group":
      case "ungroup":
      case "move":
        result = arrange(m, op);
        break;
      case "shape":
      case "node":
      case "boolean":
      case "align":
        result = reshape(m, op);
        break;
      case "sort_circles":
        result = sortCircles(m, op);
        break;
      case "resize_nicks":
        result = resizeNicks(m, op);
        break;
      case "set":
      case "append":
      case "remove":
      case "transform":
      case "bake":
      case "path":
      case "recolor":
      case "duplicate":
      case "text":
        result = edit(m, op);
        break;
      case "outline_text":
      case "set_font":
        result = typography(m, op);
        break;
      case "expand_stroke":
      case "expand_appearance":
      case "optimize_to_tolerance":
      case "repair_artifacts":
      case "reconstruct_shapes":
        result = finish(m, op);
        break;
      case "map_palette":
      case "generate_shading":
      case "create_mask":
      case "manage_transparency":
      case "edit_gradient":
      case "manage_layers":
      case "quantize_palette":
      case "clean_artwork":
        result = illustration(m, op);
        break;
      case "manage_styles":
      case "manage_symbols":
      case "manage_appearance":
        result = component(m, op, ctx);
        break;
      default:
        result = op.params ? draw(m, op, ctx) : precision(m, op);
    }
    results.push(result);
    const paint =
      op.action === "set" &&
      Object.entries(op.attributes).every(
        ([k, v]) =>
          /^(fill|stroke|opacity|fill-opacity|stroke-opacity|stroke-width|color|stop-color|stop-opacity)$/.test(
            k,
          ) &&
          (v === null ||
            (/^[ #.a-zA-Z0-9%,()+-]{1,100}$/.test(String(v)) &&
              !/url\s*\(/i.test(v))),
      );
    if (paint && indexed) {
      for (const [key, v] of Object.entries(op.attributes))
        if (v !== null)
          bytes += result.matches * (4 + key.length + String(v).length);
    } else {
      m = validateDocument(m.doc);
      assignIds(m);
      indexed = true;
      locked = m.nodes.some((e) => e.getAttribute("data-locked") === "true");
      bytes = Infinity;
    }
    verifyLocks(locks, m);
    // Preserve the intermediate limit, even if a later edit removes nodes.
    if (bytes > 800000) {
      svg = serialize(m.root);
      bytes = Buffer.byteLength(svg);
      check(bytes <= 800000, "SVG with identifiers exceeds 800 KB");
    } else svg = null;
  }
  if (m.root.hasAttribute("data-fw-constraints")) {
    const locks = snapshotLocks(m);
    refreshConstraints(m);
    m = validateDocument(m.doc);
    verifyLocks(locks, m);
    svg = null;
  }
  svg ??= serialize(m.root);
  check(
    Buffer.byteLength(svg) <= 800000,
    "SVG with identifiers exceeds 800 KB",
  );
  return {
    svg,
    results,
    stats: { elements: m.nodes.length, warnings: m.warnings },
  };
}
