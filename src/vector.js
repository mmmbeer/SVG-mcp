import paper from "paper/dist/paper-core.js";
import svgpath from "svgpath";
import {
  check,
  select,
  setAttrs,
  edit,
  sortCircles,
  parse,
  serialize,
} from "./svg.js";
import { resizeNicks } from "./nicks.js";

function asPath(el) {
  const get = (k) => {
    const n = Number(el.getAttribute(k) || 0);
    check(Number.isFinite(n), "Use unitless geometry");
    return n;
  };
  const pt = (x, y) => new paper.Point(get(x), get(y));
  switch (el.tagName) {
    case "path":
      return paper.PathItem.create(el.getAttribute("d"));
    case "rect":
      return new paper.Path.Rectangle(
        new paper.Rectangle(
          pt("x", "y"),
          new paper.Size(get("width"), get("height")),
        ),
        new paper.Size(
          el.hasAttribute("rx") ? get("rx") : get("ry"),
          el.hasAttribute("ry") ? get("ry") : get("rx"),
        ),
      );
    case "circle":
      return new paper.Path.Circle(pt("cx", "cy"), get("r"));
    case "ellipse":
      return new paper.Path.Ellipse({
        center: pt("cx", "cy"),
        radius: [get("rx"), get("ry")],
      });
    case "line":
      return new paper.Path.Line(pt("x1", "y1"), pt("x2", "y2"));
    case "polyline":
    case "polygon":
      return paper.PathItem.create(
        "M" + el.getAttribute("points") + (el.tagName === "polygon" ? "Z" : ""),
      );
    default:
      throw Error("Select a path or primitive shape");
  }
}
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
export function apply(svg, ops) {
  const results = [];
  for (const op of ops) {
    const m = parse(svg);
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
      default:
        result = edit(m, op);
    }
    results.push(result);
    svg = serialize(m.root);
  }
  parse(svg);
  return { svg, results };
}
