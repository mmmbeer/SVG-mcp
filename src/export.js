import { zlibSync } from "fflate";
import { inlineArchive, inlineLimit } from "./archive.js";
import paper from "paper/dist/paper-core.js";
import { parse, serialize, check } from "./svg.js";
import { proof } from "./proof.js";
import { frame, render } from "./images.js";
import { shapes, unit, scale, create } from "./contours.js";
import { rgb } from "./illustration.js";

const types = {
  svg: ["svg", "image/svg+xml"],
  optimized_svg: ["svg", "image/svg+xml"],
  symbol: ["svg", "image/svg+xml"],
  png: ["png", "image/png"],
  webp: ["webp", "image/webp"],
  pdf: ["pdf", "application/pdf"],
  eps: ["eps", "application/postscript"],
  dxf: ["dxf", "application/dxf"],
  layers_zip: ["zip", "application/zip"],
};
const str = (n) => String(+n.toFixed(7));
function optimized(m) {
  const referenced = new Set(
    Array.from(serialize(m.root).matchAll(/#(fw-[\w.-]+)/g), (x) => x[1]),
  );
  for (const el of m.nodes) {
    // The evaluated paths and paint attributes already stand on their own.
    for (const a of Array.from(el.attributes))
      if (
        /^data-fw-(source$|effects$|constraints$|style$|paint-|appearance$|master$)/.test(
          a.name,
        )
      )
        el.removeAttribute(a.name);
    const id = el.getAttribute("id");
    if (
      /^fw-(?:legacy-\d+|[a-f0-9]{8}-[a-f0-9]{4})$/.test(id) &&
      !referenced.has(id)
    )
      el.removeAttribute("id");
    if (el.tagName === "metadata") {
      el.parentNode.removeChild(el);
      continue;
    }
    if (
      ["text", "textPath", "tspan", "style", "title", "desc"].includes(
        el.tagName,
      )
    )
      continue;
    for (const c of Array.from(el.childNodes))
      if (c.nodeType === 8 || (c.nodeType === 3 && !c.data.trim()))
        el.removeChild(c);
  }
  return serialize(m.root);
}
function* layers(m) {
  const layers = Array.from(m.root.childNodes).filter(
    (e) =>
      e.tagName &&
      !["defs", "title", "desc", "style", "metadata"].includes(e.tagName),
  );
  check(
    layers.length > 0 && layers.length <= 100,
    "Select artwork with 1 to 100 top-level layers",
  );
  let total = 0;
  for (const [i, e] of layers.entries()) {
    const svg = m.root.cloneNode(false);
    for (const c of Array.from(m.root.childNodes))
      if (c === e || ["style", "defs", "title", "desc"].includes(c.tagName))
        svg.appendChild(c.cloneNode(true));
    const data = Buffer.from(serialize(svg));
    total += data.length;
    check(total < 12000000, "Layer export too large");
    yield [
      i +
        1 +
        "-" +
        (e.getAttribute("data-layer") || e.getAttribute("id") || e.tagName)
          .replace(/[^a-zA-Z0-9_-]/g, "_")
          .slice(0, 80) +
        ".svg",
      data,
    ];
  }
}
function symbols(store, o) {
  const rows = [
    store.metadata(o.name, o.revision),
    ...(o.additionalNames ?? []).map((n) => store.metadata(n)),
  ];
  const limit =
    "Symbol sheet exceeds 6,000 elements or 800 KB. Select fewer files.";
  // One outer SVG, plus a symbol and a wrapper group replacing each root.
  let count = 1,
    bytes = 0;
  for (const row of rows) {
    count += (row.elements ?? 1) + 1;
    bytes += row.bytes;
    check(count <= 6000 && bytes <= 800000, limit);
  }
  const ids = [],
    parts = [];
  let written = 0;
  rows.forEach(({ name, revision, elements }, i) => {
    const out = parse('<svg xmlns="http://www.w3.org/2000/svg"/>');
    const m = parse(store.get(name, revision).svg),
      prefix = "s" + i + "-",
      id = prefix + name.slice(0, -4).replace(/[^a-zA-Z0-9_-]/g, "_");
    check(
      m.box && !m.nodes.some((e) => e.tagName === "style"),
      "Symbols require viewBox and presentation attributes",
    );
    if (elements == null) count += m.nodes.length - 1;
    check(count <= 6000, limit);
    ids.push(id);
    const symbol = create(out, out.root, "symbol", {
      id,
      viewBox: m.box.join(" "),
    });
    const group = create(out, symbol, "g", {});
    for (const e of m.nodes)
      for (const attr of Array.from(e.attributes)) {
        const k = attr.name,
          v = attr.value;
        if (k === "id") e.setAttribute(k, prefix + "obj-" + v);
        else if (k === "href" || k === "xlink:href")
          e.setAttribute(k, "#" + prefix + "obj-" + v.slice(1));
        else
          e.setAttribute(
            k,
            v.replace(/url\(\s*#([\w.-]+)\s*\)/g, "url(#" + prefix + "obj-$1)"),
          );
      }
    for (const a of Array.from(m.root.attributes))
      if (
        !["viewBox", "width", "height", "xmlns", "xmlns:xlink"].includes(a.name)
      )
        group.setAttribute(a.name, a.value);
    if (m.root.hasAttribute("xmlns:xlink"))
      symbol.setAttribute("xmlns:xlink", m.root.getAttribute("xmlns:xlink"));
    for (const c of Array.from(m.root.childNodes))
      group.appendChild(out.doc.importNode(c, true));
    const wrapped = serialize(out.root);
    const part = wrapped.slice(wrapped.indexOf(">") + 1, -"</svg>".length);
    written += Buffer.byteLength(part);
    check(written <= 800000, limit);
    parts.push(part);
  });
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg">' + parts.join("") + "</svg>";
  parse(svg);
  return { data: svg, ids };
}
function dxf(m, o, warnings) {
  const u = scale(m, o),
    ins = { in: 1, mm: 4, cm: 5 }[o.units];
  const lines = [
    "0",
    "SECTION",
    "2",
    "HEADER",
    "9",
    "$INSUNITS",
    "70",
    ins,
    "0",
    "ENDSEC",
    "0",
    "SECTION",
    "2",
    "ENTITIES",
  ];
  const project = new paper.Project();
  try {
    const bottom = m.box ? m.box[1] + m.box[3] : 0;
    for (const { path: p, e } of shapes(m, o.selector, warnings)) {
      p.flatten(u * (o.tolerance ?? 0.001 * unit[o.units]));
      lines.push(
        0,
        "LWPOLYLINE",
        100,
        "AcDbEntity",
        8,
        (e.parentNode.getAttribute("id") || "0").replace(/[^a-z0-9_-]/gi, "_"),
        100,
        "AcDbPolyline",
        90,
        p.segments.length,
        70,
        p.closed ? 1 : 0,
      );
      for (const {
        point: { x, y },
      } of p.segments)
        lines.push(
          10,
          str((x - (m.box?.[0] ?? 0)) / u),
          20,
          str((bottom - y) / u),
        );
      check(lines.length < 400000, "Increase DXF flattening tolerance");
    }
    return [...lines, 0, "ENDSEC", 0, "EOF", ""].join("\r\n");
  } finally {
    project.remove();
  }
}
function pdf(w, h, commands, image, forms = []) {
  // Each translucent element or group is painted in an isolated form.
  // Apply opacity once, even when several children overlap.
  const resources = (cmd) => {
    const refs = [
      ...new Set(Array.from(cmd.matchAll(/\/F(\d+) Do/g), (x) => +x[1])),
    ];
    const objects = refs
      .map((i) => "/F" + i + " " + (5 + i) + " 0 R")
      .join(" ");
    const states = refs
      .map(
        (i) =>
          "/A" +
          i +
          " << /Type /ExtGState /ca " +
          str(forms[i].alpha) +
          " /CA " +
          str(forms[i].alpha) +
          " >>",
      )
      .join(" ");
    return "/XObject << " + objects + " >> /ExtGState << " + states + " >>";
  };
  const stream = (bytes, dict = "") =>
    Buffer.concat([
      Buffer.from("<< " + dict + " /Length " + bytes.length + " >>\nstream\n"),
      Buffer.from(bytes),
      Buffer.from("\nendstream"),
    ]);
  const parts = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 " +
      w +
      " " +
      h +
      "] /Resources << " +
      (image ? "/XObject << /Im 5 0 R >>" : resources(commands)) +
      " >> /Contents 4 0 R >>",
    stream(commands),
  ];
  for (const { content } of forms)
    parts.push(
      stream(
        content,
        "/Type /XObject /Subtype /Form /BBox [0 0 " +
          w +
          " " +
          h +
          "] /Group << /S /Transparency /I true /CS /DeviceRGB >> /Resources << " +
          resources(content) +
          " >>",
      ),
    );
  if (image)
    parts.push(
      stream(
        zlibSync(image.bytes),
        "/Type /XObject /Subtype /Image /Width " +
          image.width +
          " /Height " +
          image.height +
          " /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode",
      ),
    );
  const header = Buffer.from("%PDF-1.4\n"),
    chunks = [header],
    refs = ["0000000000 65535 f "];
  let offset = header.length;
  parts.forEach((part, i) => {
    refs.push(String(offset).padStart(10, "0") + " 00000 n ");
    const entry = Buffer.concat([
      Buffer.from(i + 1 + " 0 obj\n"),
      Buffer.from(part),
      Buffer.from("\nendobj\n"),
    ]);
    chunks.push(entry);
    offset += entry.length;
  });
  chunks.push(
    Buffer.from(
      "xref\n0 " +
        refs.length +
        "\n" +
        refs.join("\n") +
        "\ntrailer\n<< /Root 1 0 R /Size " +
        refs.length +
        " >>\nstartxref\n" +
        offset +
        "\n%%EOF\n",
    ),
  );
  return Buffer.concat(chunks);
}
function vectorPrint(m, eps, w, h, forms) {
  if (
    !m.box ||
    !m.unitsPerInch ||
    m.nodes.some(
      (e) =>
        ![
          "svg",
          "g",
          "title",
          "desc",
          "path",
          "rect",
          "polygon",
          "polyline",
          "ellipse",
          "circle",
          "line",
        ].includes(e.tagName) ||
        Array.from(e.attributes).some(
          (a) =>
            /^(style|transform|display|visibility|stroke-dasharray|vector-effect|mask|clip-path|marker-|fill-opacity|stroke-opacity|paint-order)/.test(
              a.name,
            ) ||
            (a.name === "opacity" &&
              (eps || !(+a.value >= 0 && +a.value <= 1))),
        ),
    )
  )
    return;
  const painted = new Map(),
    point = (p) =>
      [
        str(((p.x - m.box[0]) * w) / m.box[2]),
        str(h - ((p.y - m.box[1]) * h) / m.box[3]),
      ].join(" ");
  const project = new paper.Project();
  try {
    const grouped = new Map();
    for (const { e, path } of shapes(m)) {
      if (!grouped.has(e)) grouped.set(e, []);
      grouped.get(e).push(path);
    }
    for (const [e, paths] of grouped) {
      const tokens = [];
      const prop = (key, fallback) => {
        for (let n = e; n?.tagName; n = n.parentNode)
          if (n.hasAttribute(key)) return n.getAttribute(key);
        return fallback;
      };
      const fill = prop("fill", "#000"),
        stroke = prop("stroke", "none"),
        even = prop("fill-rule") === "evenodd";
      const path = [];
      for (const p of paths) {
        path.push(point(p.firstSegment.point), eps ? "moveto" : "m");
        for (const c of p.curves) {
          if (c.isStraight()) path.push(point(c.point2), eps ? "lineto" : "l");
          else
            path.push(
              point(c.point1.add(c.handle1)),
              point(c.point2.add(c.handle2)),
              point(c.point2),
              eps ? "curveto" : "c",
            );
        }
        if (p.closed) path.push(eps ? "closepath" : "h");
      }
      for (const [v, isStroke] of [
        [fill, false],
        [stroke, true],
      ]) {
        if (v === "none") continue;
        const color = rgb(v);
        if (!color) return;
        tokens.push(
          ...color.map((x) => str(x / 255)),
          eps ? "setrgbcolor" : isStroke ? "RG" : "rg",
        );
        if (isStroke) {
          const width = Number(prop("stroke-width", 1));
          if (!Number.isFinite(width)) return;
          if (!width) continue;
          tokens.push(
            str((width * w) / m.box[2]),
            eps ? "setlinewidth" : "w",
            ["butt", "round", "square"].indexOf(prop("stroke-linecap", "butt")),
            eps ? "setlinecap" : "J",
            ["miter", "round", "bevel"].indexOf(
              prop("stroke-linejoin", "miter"),
            ),
            eps ? "setlinejoin" : "j",
          );
        }
        tokens.push(
          path.join(" "),
          isStroke
            ? eps
              ? "stroke"
              : "S"
            : eps
              ? even
                ? "eofill"
                : "fill"
              : even
                ? "f*"
                : "f",
        );
      }
      painted.set(e, tokens.join("\n") + "\n");
    }
    function compose(el) {
      const content =
        painted.get(el) ??
        Array.from(el.childNodes)
          .filter((n) => n.tagName)
          .map(compose)
          .join("");
      if (
        !content ||
        !el.hasAttribute("opacity") ||
        +el.getAttribute("opacity") === 1
      )
        return content;
      const index = forms.length;
      forms.push({ content, alpha: +el.getAttribute("opacity") });
      return "q /A" + index + " gs /F" + index + " Do Q\n";
    }
    return compose(m.root);
  } finally {
    project.remove();
  }
}
function print(row, m, o, warnings) {
  const w = +(72 * (m.w ?? m.box?.[2] / 96)).toFixed(6),
    h = +(72 * (m.h ?? m.box?.[3] / 96)).toFixed(6);
  check(w > 0 && h > 0, "Set physical size before print export");
  const eps = o.format === "eps",
    header =
      "%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 " +
      Math.ceil(w) +
      " " +
      Math.ceil(h) +
      "\n%%HiResBoundingBox: 0 0 " +
      w +
      " " +
      h +
      "\n%%EndComments\n";
  const forms = [],
    commands = vectorPrint(m, eps, w, h, forms);
  if (commands)
    return eps
      ? header + commands + "showpage\n%%EOF\n"
      : pdf(w, h, commands, null, forms);
  check(
    !o.vectorOnly,
    "Unsupported print styling. Expand effects, outline text and use solid hex paints.",
  );
  const { width, height, data } = frame(row, o.size ?? 1200);
  warnings.push(
    "Complex styling flattened on white at " +
      width +
      " × " +
      height +
      " pixels",
  );
  const bytes = Buffer.alloc(width * height * 3);
  for (let i = 0; i < width * height; i++)
    for (let j = 0; j < 3; j++)
      bytes[i * 3 + j] = Math.round(
        255 + ((data[4 * i + j] - 255) * data[4 * i + 3]) / 255,
      );
  if (!eps)
    return pdf(w, h, "q " + w + " 0 0 " + h + " 0 0 cm /Im Do Q", {
      width,
      height,
      bytes,
    });
  check(bytes.length <= 2100000, "Reduce size for EPS export");
  return (
    header +
    w +
    " " +
    h +
    " scale\n" +
    width +
    " " +
    height +
    " 8 [" +
    width +
    " 0 0 -" +
    height +
    " 0 " +
    height +
    "]\n{ currentfile " +
    width * 3 +
    " string readhexstring pop } false 3 colorimage\n" +
    bytes.toString("hex").replace(/.{120}/g, "$&\n") +
    "\nshowpage\n%%EOF\n"
  );
}
export function exportArtwork(store, o, encoder) {
  const row = o.format === "symbol" ? null : store.get(o.name, o.revision),
    m =
      row && !["png", "webp", "svg"].includes(o.format) ? parse(row.svg) : null,
    warnings = [];
  let data, ids;
  check(
    o.format === "png" || !o.size || o.size <= 1280,
    "Only PNG export supports sizes above 1280",
  );
  switch (o.format) {
    case "svg":
      data = row.svg;
      break;
    case "optimized_svg":
      data = optimized(m);
      break;
    case "symbol":
      ({ data, ids } = symbols(store, o));
      break;
    case "layers_zip":
      data = inlineArchive(layers(m));
      break;
    case "dxf":
      data = dxf(m, o, warnings);
      break;
    case "pdf":
    case "eps":
      data = print(row, m, o, warnings);
      break;
    case "png":
      data = o.size > 1280 ? proof(row, o).png : render(row, o).png;
      break;
    case "webp":
      data = encoder(frame(row, o.size ?? 768), o.quality ?? 90);
      break;
  }
  const [extension, mimeType] = types[o.format],
    bytes = Buffer.isBuffer(data) ? data : Buffer.from(data);
  check(
    bytes.length <= inlineLimit,
    "Export exceeds 4.5 MB. Reduce preview size or simplify artwork",
  );
  return {
    filename: o.name.slice(0, -4) + "." + extension,
    ids,
    mimeType,
    warnings,
    base64: bytes.toString("base64"),
  };
}
