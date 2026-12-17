import { encode } from "fast-png";
import {
  parse,
  select,
  check,
  serialize,
  geometry,
  paints,
  setAttrs,
} from "./svg.js";
import { frame, render } from "./images.js";
import { inherited, create } from "./contours.js";
import { attrs } from "./revisions.js";
import { library } from "./components.js";
import { project, regions, one } from "./drawing.js";
import { asPath } from "./paths.js";

const isShape = (e) =>
  /^(circle|ellipse|rect|path|line|polyline|polygon)$/.test(e.tagName);
const drawable = (e) => isShape(e) || ["g", "text", "use"].includes(e.tagName);
const id = (e) => e?.getAttribute?.("id");
const area = (m) => m.box ?? [0, 0, (m.w || 3.125) * 96, (m.h || 1.5625) * 96];
const alpha = (img) => {
  let value = 0;
  for (let i = 3; i < img.data.length; i += 4) value += img.data[i];
  return value;
};
function hide(e) {
  e.setAttribute("display", "none");
  e.setAttribute("style", "display:none");
}
// Render siblings in their original stacking contexts. Never move a clip or
// mask into a different coordinate system for analysis.
function layer(svg, selector, mode, size, crop) {
  const m = parse(svg),
    e = one(m, selector);
  check(drawable(e), "Select one visible artwork element");
  if (mode === "above") hide(e);
  for (let n = e; n !== m.root; n = n.parentNode) {
    check(
      n.parentNode?.tagName === "g" || n.parentNode === m.root,
      "Select artwork outside definitions",
    );
    let after = false;
    for (const sibling of Array.from(n.parentNode.childNodes)) {
      if (sibling === n) after = true;
      else if (drawable(sibling) && (!after || mode !== "above")) hide(sibling);
    }
    if (mode === "raw" || (mode === "above" && n !== e)) {
      for (const k of ["mask", "clip-path", "visibility", "display", "opacity"])
        n.removeAttribute(k);
      if (n.hasAttribute("style"))
        n.setAttribute(
          "style",
          n
            .getAttribute("style")
            .split(";")
            .filter(
              (s) =>
                !/^\s*(mask|clip-path|visibility|display|opacity)\s*:/.test(s),
            )
            .join(";"),
        );
    }
  }
  return frame({ svg: serialize(m.root) }, size, crop);
}
function visibility(svg, selector, size, detail = false) {
  const raw = layer(svg, selector, "raw", size),
    own = layer(svg, selector, "own", size),
    front = layer(svg, selector, "above", size);
  const total = alpha(raw),
    shown = alpha(own);
  let remaining = 0;
  for (let i = 3; i < own.data.length; i += 4)
    remaining += own.data[i] * (1 - front.data[i] / 255);
  const report = {};
  if (detail && shown && remaining < shown) {
    const model = parse(svg),
      above = [];
    for (let n = one(model, selector); n !== model.root; n = n.parentNode)
      for (let sibling = n.nextSibling; sibling; sibling = sibling.nextSibling)
        if (drawable(sibling)) above.push(sibling);
    report.occludedBy = [];
    report.occluderScanTruncated = above.length > 8;
    for (const sibling of above.slice(0, 8)) {
      const cover = layer(svg, "@" + model.nodes.indexOf(sibling), "own", size);
      for (let i = 3; i < own.data.length; i += 4)
        if (own.data[i] && cover.data[i]) {
          report.occludedBy.push(id(sibling));
          break;
        }
    }
  }
  return {
    ...report,
    selector,
    visibleFraction: total ? Math.min(1, remaining / total) : 0,
    visiblePercent: total ? 100 * Math.min(1, remaining / total) : 0,
    occludedFraction: shown ? 1 - remaining / shown : 0,
    maskedOrFadedFraction: total ? Math.max(0, 1 - shown / total) : 0,
    hidden: !remaining,
    sampledPixels: total / 255,
    size,
  };
}
function changed(before, after, rule, size) {
  const a = frame({ svg: before }, size),
    b = frame({ svg: after }, size);
  const m = parse(before),
    [x, y, w, h] = area(m);
  check(
    a.width === b.width &&
      a.height === b.height &&
      JSON.stringify(area(parse(after))) === JSON.stringify(area(m)),
    "Canvas dimensions changed",
  );
  const outside = rule.preserve === "outside";
  if (outside)
    check(
      !m.w || !m.h || Math.abs(m.w / m.h - w / h) < 1e-5,
      "Match viewBox and output aspect ratio for an outside check",
    );
  if (outside) check(rule.region, "Supply allowed region");
  const [l, t, r, d] = rule.region ?? [0, 0, 0, 0];
  let count = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    const xx = x + ((((i / 4) % a.width) + 0.5) * w) / a.width,
      yy = y + ((Math.floor(i / 4 / a.width) + 0.5) * h) / a.height;
    if (outside && xx >= l && xx < l + r && yy >= t && yy < t + d) continue;
    for (let k = rule.preserve === "silhouette" ? 3 : 0; k < 4; k++)
      if (Math.abs(a.data[i + k] - b.data[i + k]) > (rule.tolerance ?? 0)) {
        count++;
        break;
      }
  }
  return count;
}
export function runChecks(svg, before, checks, size = 384) {
  const m = parse(svg),
    old = before && parse(before);
  const cache = new Map();
  const results = checks.map((rule) => {
    const {
      selector,
      preserve,
      centeredOn,
      containedWithin,
      minimumVisibility,
      tolerance = 0,
    } = rule;
    const fails = [],
      info = { selector };
    check(
      preserve ||
        centeredOn ||
        containedWithin ||
        minimumVisibility !== undefined,
      "Choose a check",
    );
    if (preserve) {
      check(old, "Supply beforeRevision for preservation");
      if (preserve === "element") {
        check(selector, "Supply a selector");
        const el = one(old, selector),
          now = select(m, selector);
        if (
          now.length !== 1 ||
          serialize(el) !== serialize(now[0]) ||
          id(el.parentNode) !== id(now[0].parentNode)
        )
          fails.push("element");
      } else if (preserve === "viewBox") {
        if (JSON.stringify(old.box) !== JSON.stringify(m.box))
          fails.push("viewBox");
      } else if (preserve === "palette") {
        const colors = (x) =>
          paints(x)
            .colors.map((c) => c.paint)
            .sort()
            .join("|");
        if (colors(m) !== colors(old)) fails.push("palette");
      } else {
        info.changedPixels = changed(before, svg, rule, size);
        if (info.changedPixels > (rule.maxChanged ?? 0)) fails.push(preserve);
      }
    }
    if (minimumVisibility !== undefined || centeredOn || containedWithin) {
      check(selector, "Supply selector");
      if (minimumVisibility !== undefined) {
        if (!cache.has(selector))
          cache.set(selector, visibility(svg, selector, size));
        info.visibility = cache.get(selector);
        if (info.visibility.visibleFraction + 1e-8 < minimumVisibility)
          fails.push("visibility");
      }
      if (centeredOn) {
        const center = (s) => {
          const img = layer(svg, s, "own", size);
          let l = img.width,
            r = -1,
            t = img.height,
            b = -1;
          for (let i = 3; i < img.data.length; i += 4)
            if (img.data[i]) {
              const x = ((i - 3) / 4) % img.width,
                y = Math.floor(i / 4 / img.width);
              l = Math.min(x, l);
              r = Math.max(x, r);
              t = Math.min(y, t);
              b = Math.max(y, b);
            }
          check(r >= 0, "Empty bounds for " + s);
          return [
            ((l + r + 1) * area(m)[2]) / (2 * img.width),
            ((t + b + 1) * area(m)[3]) / (2 * img.height),
          ];
        };
        const a = center(selector),
          b = center(centeredOn);
        info.offset = a.map((v, i) => v - b[i]);
        if (
          info.offset.some(
            (v, i) =>
              (!rule.axis || rule.axis === "xy"[i]) && Math.abs(v) > tolerance,
          )
        )
          fails.push("center");
      }
      if (containedWithin) {
        const a = layer(svg, selector, "own", size),
          b = layer(svg, containedWithin, "own", size);
        let count = 0;
        for (let i = 3; i < a.data.length; i += 4)
          if (a.data[i] && !b.data[i]) count++;
        info.outsidePixels = count;
        if (!alpha(a) || count > (rule.maxChanged ?? 0))
          fails.push("containment");
      }
    }
    return { ...info, passed: !fails.length, failed: fails };
  });
  return { passed: results.every((r) => r.passed), results, size };
}
function reflection(img) {
  const { width: w, height: h, data } = img;
  let l = w,
    t = h,
    r = -1,
    b = -1;
  for (let i = 0; i < w * h; i++)
    if (data[i * 4 + 3]) {
      const x = i % w,
        y = Math.floor(i / w);
      l = Math.min(x, l);
      r = Math.max(x, r);
      t = Math.min(y, t);
      b = Math.max(y, b);
    }
  check(r >= 0, "Empty silhouette");
  let xDiff = 0,
    yDiff = 0,
    rot = 0;
  for (let y = t; y <= b; y++)
    for (let x = l; x <= r; x++) {
      const at = (x, y) => data[(y * w + x) * 4 + 3],
        v = at(x, y);
      xDiff += Math.abs(v - at(l + r - x, y));
      yDiff += Math.abs(v - at(x, t + b - y));
      rot += Math.abs(v - at(l + r - x, t + b - y));
    }
  const mass = alpha(img) * 2;
  return {
    vertical: 1 - xDiff / mass,
    horizontal: 1 - yDiff / mass,
    rotation180: 1 - rot / mass,
    centerPixels: [(l + r + 1) / 2, (t + b + 1) / 2],
    width: w,
    height: h,
  };
}
export function analyze(row, a, before) {
  const { svg } = row,
    m = parse(svg),
    size = a.proofSize ?? 384;
  const output = { revision: row.revision };
  if (a.checks) output.checks = runChecks(svg, before, a.checks, size);
  if (a.analysis === "library") output.library = library(m);
  if (a.analysis === "symmetry")
    output.symmetry = reflection(
      a.selector ? layer(svg, a.selector, "own", size) : frame(row, size),
    );
  if (a.analysis === "visibility") {
    check(a.selector, "Supply selector");
    const els = geometry(m, a.selector).filter(drawable);
    check(els.length && els.length <= 8, "Select 1–8 elements");
    output.visibility = els
      .map((e) =>
        visibility(svg, "@" + m.nodes.indexOf(e), size, els.length === 1),
      )
      .map((v, i) => ({ ...v, id: id(els[i]) }));
  }
  if (a.analysis === "regions")
    output.regions = project(() =>
      regions(m, a.selector).pieces.map(({ path, ids }, index) => ({
        index,
        inputs: ids,
        bounds: path.bounds.toJSON().slice(1),
        area: Math.abs(path.area),
      })),
    );
  if (!a.analysis && !a.checks) {
    const parent = a.inside && one(m, a.inside);
    let els = select(m, a.selector ?? "*").filter(
      (e) =>
        (!parent || (parent !== e && parent.contains(e))) &&
        (!a.paint ||
          ["stroke", "fill"].some((k) => inherited(e, k) === a.paint)),
    );
    if (a.region)
      els = project(() =>
        els.filter((e) => {
          if (!isShape(e)) return false;
          const [x, y, w, h] = a.region,
            b = asPath(e).bounds;
          return (
            b.left <= x + w && b.right >= x && b.top <= y + h && b.bottom >= y
          );
        }),
      );
    output.total = els.length;
    const start = a.offset ?? 0;
    output.elements = els.slice(start, start + a.limit).map((e) => ({
      id: id(e),
      index: m.nodes.indexOf(e),
      tag: e.tagName,
      parent: id(e.parentNode),
      ...(isShape(e)
        ? { localBounds: project(() => asPath(e).bounds.toJSON().slice(1)) }
        : {}),
      references: Array.from(e.attributes).flatMap((a) =>
        a.name.endsWith("href")
          ? [a.value]
          : Array.from(
              a.value.matchAll(/url\(\s*(#[\w.-]+)\s*\)/g),
              (v) => v[1],
            ),
      ),
      children: Array.from(e.childNodes)
        .filter((c) => c.tagName)
        .map(id),
      attributes: Object.fromEntries(
        Object.entries(attrs(e)).map(([k, v]) => [k, v.slice(0, 512)]),
      ),
    }));
    if (start + a.limit < els.length) output.nextOffset = start + a.limit;
  }
  return output;
}
function sheet(row, a) {
  const sizes = a.sizes ?? [16, 32, 64, 256],
    backgrounds = a.backgrounds ?? ["#ffffff", "#172033"];
  const cell = Math.min(512, Math.max(96, Math.max(...sizes))),
    columns = sizes.length;
  const width = columns * cell,
    height = backgrounds.length * cell;
  check(width * height <= 2400000, "Request fewer or smaller cells");
  const data = new Uint8Array(width * height * 4);
  for (const [col, size] of sizes.entries()) {
    const img = frame(row, size, a.crop),
      scale = Math.min(1, cell / Math.max(img.width, img.height));
    for (const [r, bg] of backgrounds.entries()) {
      const rgb = bg
        .slice(1)
        .match(/../g)
        .map((v) => parseInt(v, 16));
      for (let y = 0; y < cell; y++)
        for (let x = 0; x < cell; x++) {
          const px = Math.floor((x - cell / 2) / scale + img.width / 2),
            py = Math.floor((y - cell / 2) / scale + img.height / 2);
          const i = 4 * ((r * cell + y) * width + col * cell + x),
            j = 4 * (py * img.width + px);
          const opacity =
            px >= 0 && px < img.width && py >= 0 && py < img.height
              ? img.data[j + 3] / 255
              : 0;
          for (let k = 0; k < 3; k++)
            data[i + k] = Math.round(
              rgb[k] * (1 - opacity) +
                (opacity ? img.data[j + k] * opacity : 0),
            );
          data[i + 3] = 255;
        }
    }
  }
  return {
    width,
    height,
    cell,
    sizes,
    backgrounds,
    png: encode({ width, height, data }),
  };
}
export function inspection(row, a) {
  const { view, selector, size = 768, crop } = a;
  if (view === "contact_sheet") return sheet(row, a);
  const m = parse(row.svg);
  const vb = crop ?? area(m),
    unit = Math.max(vb[2], vb[3]) / size;
  if (["negative_space", "contrast", "overlap"].includes(view)) {
    const img = frame(row, size, crop),
      { data, width, height } = img;
    let counts;
    if (view === "overlap") {
      const items = geometry(m, selector ?? "*").filter(
        (e) => isShape(e) || ["text", "use"].includes(e.tagName),
      );
      check(
        items.length && items.length <= 16,
        "Choose up to 16 shapes for overlap",
      );
      counts = new Uint8Array(width * height);
      for (const item of items) {
        const mask = layer(
          row.svg,
          "@" + m.nodes.indexOf(item),
          "own",
          size,
          crop,
        );
        for (let i = 0; i < counts.length; i++)
          if (mask.data[i * 4 + 3] > 16) counts[i]++;
      }
    }
    for (let i = 0; i < data.length; i += 4) {
      const lum =
        ((0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) *
          data[i + 3]) /
          255 +
        255 -
        data[i + 3];
      const v = view === "negative_space" ? 255 - data[i + 3] : Math.round(lum);
      data.set(counts?.[i / 4] > 1 ? [239, 46, 96, 255] : [v, v, v, 255], i);
    }
    return { width, height, png: encode(img) };
  }
  if (view === "selection") {
    check(selector, "Supply a selection");
    const chosen = new Set(select(m, selector));
    check(chosen.size, "Empty selection");
    for (const e of geometry(m, "*").filter(
      (e) => isShape(e) || ["use", "text"].includes(e.tagName),
    )) {
      if (![...chosen].some((item) => item === e || item.contains(e)))
        setAttrs(e, { opacity: 0.14 });
    }
    return render({ svg: serialize(m.root) }, a);
  }
  return project(() => {
    const items = geometry(m, selector ?? "*").filter(isShape);
    const labels = [];
    function label(parent, pt, text) {
      const e = create(m, parent, "text", {
        x: pt.x,
        y: pt.y,
        "font-size": 13 * unit,
        "font-family": "Inter",
        "font-weight": 700,
        "text-anchor": "middle",
        fill: "#101828",
        stroke: "white",
        "stroke-width": 2 * unit,
        "paint-order": "stroke",
      });
      e.textContent = String(text);
    }
    if (view === "regions") {
      check(selector, "Select shapes to partition");
      const { pieces, elements } = regions(m, selector);
      for (const el of elements) hide(el);
      const parent = elements[0].parentNode;
      for (const [i, piece] of pieces.entries()) {
        const path = piece.path;
        create(m, parent, "path", {
          d: path.getPathData(),
          stroke: "#172033",
          "stroke-width": unit,
          fill: ["#9ce6de", "#ffbf7e", "#b4b9ff", "#fda4af"][i % 4],
        });
        label(parent, path.interiorPoint, i);
        labels.push({ index: i, inputs: piece.ids, area: Math.abs(path.area) });
      }
    } else {
      check(items.length && items.length <= 400, "Select 1–400 shapes");
      let count = 0;
      for (const e of items) {
        if (view === "wireframe") {
          e.removeAttribute("style");
          setAttrs(e, {
            stroke: "#15223b",
            "stroke-width": unit,
            fill: "none",
            opacity: 1,
            "vector-effect": "non-scaling-stroke",
          });
          continue;
        }
        const p = asPath(e);
        const group = create(
          m,
          e.parentNode,
          "g",
          e.hasAttribute("transform")
            ? { transform: e.getAttribute("transform") }
            : {},
        );
        if (view === "element_ids" || view === "bounding_boxes") {
          const { x, y, width, height, center } = p.bounds;
          create(m, group, "rect", {
            x,
            y,
            width,
            height,
            fill: "none",
            stroke: "#008abb",
            "stroke-width": unit,
          });
          label(group, center, labels.length);
          labels.push({
            index: labels.length,
            id: id(e),
            bounds: [x, y, width, height],
          });
          continue;
        }
        for (const [subpath, q] of (p.children ?? [p]).entries())
          for (const [index, s] of q.segments.entries()) {
            check(++count <= 650, "Select fewer nodes");
            const { x, y } = s.point;
            if (view === "handles")
              for (const v of [s.handleIn, s.handleOut])
                if (v.length) {
                  create(m, group, "line", {
                    x1: x,
                    y1: y,
                    x2: x + v.x,
                    y2: y + v.y,
                    stroke: "#007eb7",
                    "stroke-width": 1.5 * unit,
                  });
                  create(m, group, "circle", {
                    cx: x + v.x,
                    cy: y + v.y,
                    r: 2.5 * unit,
                    fill: "#007eb7",
                  });
                }
            const incoming = s.handleIn.length
              ? s.handleIn
              : s.previous?.point.subtract(s.point);
            const outgoing = s.handleOut.length
              ? s.handleOut
              : s.next?.point.subtract(s.point);
            const angle =
              incoming && outgoing
                ? Math.abs(incoming.getDirectedAngle(outgoing))
                : 0;
            const curvatureJump =
              s.previous && s.curve
                ? Math.abs(
                    s.previous.curve.getCurvatureAtTime(1) -
                      s.curve.getCurvatureAtTime(0),
                  )
                : 0;
            create(m, group, "circle", {
              cx: x,
              cy: y,
              r: 3 * unit,
              fill:
                view === "curvature" &&
                angle > 175 &&
                curvatureJump * unit < 0.1
                  ? "#16b787"
                  : "#f43f5e",
              stroke: "white",
              "stroke-width": unit,
            });
            if (view === "node_map")
              label(
                group,
                { x, y: y - 5 * unit },
                items.length === 1 ? index : items.indexOf(e) + "." + index,
              );
            labels.push({
              id: id(e),
              shape: items.indexOf(e),
              subpath,
              index,
              x,
              y,
              ...(view === "curvature"
                ? { handleAngle: angle, curvatureJump }
                : {}),
            });
          }
      }
    }
    return { ...render({ svg: serialize(m.root) }, a), labels };
  });
}

// Use the same proof order as the variant file list, even in a dry run.
export function variantPreview(rows, size = 768) {
  const columns = Math.ceil(Math.sqrt(rows.length)),
    cell = Math.max(32, Math.floor(size / columns));
  const width = cell * columns,
    height = cell * Math.ceil(rows.length / columns);
  const data = new Uint8Array(width * height * 4);
  for (const [i, row] of rows.entries()) {
    const img = frame(row, cell);
    const left = (i % columns) * cell + Math.floor((cell - img.width) / 2),
      top =
        Math.floor(i / columns) * cell + Math.floor((cell - img.height) / 2);
    for (let y = 0; y < img.height; y++)
      data.set(
        img.data.subarray(y * 4 * img.width, (y + 1) * 4 * img.width),
        4 * ((top + y) * width + left),
      );
  }
  return { width, height, columns, cell, png: encode({ width, height, data }) };
}
