import { Zlib } from "fflate";
import { check, serialize, setAttrs } from "./svg.js";
import { DOMParser } from "@xmldom/xmldom";
import { Resvg } from "@resvg/resvg-wasm";
import { viewport, pixels, renderer } from "./images.js";
const crcTable = Uint32Array.from({ length: 256 }, (_, v) => {
  for (let j = 0; j < 8; j++) v = (v >>> 1) ^ (v & 1 ? 0xedb88320 : 0);
  return v >>> 0;
});
function chunk(type, data) {
  const b = Buffer.alloc(12 + data.length);
  b.writeUInt32BE(data.length, 0);
  b.write(type, 4);
  b.set(data, 8);
  let crc = -1;
  for (let i = 4; i < b.length - 4; i++)
    crc = (crc >>> 8) ^ crcTable[(crc ^ b[i]) & 255];
  b.writeUInt32BE(~crc >>> 0, b.length - 4);
  return b;
}
// Resolve CSS, text, percentages and instances in the full viewport. resvg
// cannot allocate a compositing layer far outside a small output tile.
// Compute bounds in document coordinates once and cull those layers.
function prepare(xml) {
  const full = renderer(xml);
  let normalized;
  try {
    normalized = full.toString();
  } finally {
    full.free();
  }
  check(normalized.length <= 6000000, "Reduce proof complexity");
  const doc = new DOMParser().parseFromString(normalized, "image/svg+xml");
  const root = doc.documentElement;
  const groups = Array.from(root.getElementsByTagName("g"));
  let budget = 0;
  const boxes = groups.map((g) => {
    if (!["opacity", "mask", "clip-path"].some((k) => g.hasAttribute(k)))
      return null;
    let part = serialize(g);
    for (let p = g.parentNode; p !== root; p = p.parentNode) {
      if (p.tagName !== "g") return null;
      if (p.hasAttribute("transform"))
        part =
          '<g transform="' + p.getAttribute("transform") + '">' + part + "</g>";
    }
    budget += part.length + 5000;
    check(budget < 5000000, "Too many compositing groups for a tiled proof");
    const r = new Resvg(
      '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100">' +
        part +
        "</svg>",
    );
    try {
      const b = r.getBBox();
      if (!b) return null;
      try {
        return [b.x, b.y, b.x + b.width, b.y + b.height];
      } finally {
        b.free();
      }
    } finally {
      r.free();
    }
  });
  return (width, height, view, pad) => {
    const clone = root.cloneNode(true);
    const [x, y, w, h] = view;
    Array.from(clone.getElementsByTagName("g")).forEach((g, i) => {
      const b = boxes[i];
      if (
        b &&
        (b[2] < x - pad ||
          b[0] > x + w + pad ||
          b[3] < y - pad ||
          b[1] > y + h + pad)
      )
        g.parentNode.removeChild(g);
    });
    setAttrs(clone, {
      width,
      height,
      viewBox: view.join(" "),
      preserveAspectRatio: "none",
    });
    return serialize(clone);
  };
}
// Resolve the original aspect ratio once, then translate the same projection for each strip.
export function proof(item, o) {
  const { width: w, height: h, root, vb, xml } = viewport(item, o.size, o.crop);
  const [x, y, width, height] = o.tile ?? [0, 0, w, h];
  check(
    x + width <= w && y + height <= h && width > 0 && height > 0,
    "Tile outside rendered bounds",
  );
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width);
  head.writeUInt32BE(height, 4);
  head[8] = 8;
  head[9] = 6;
  const out = [
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", head),
  ];
  let bytes = 0;
  const z = new Zlib({ level: 4 }, (part) => {
    bytes += part.length;
    check(bytes <= 4400000, "PNG exceeds 4.4 MB. Request smaller pixel tiles");
    out.push(chunk("IDAT", part));
  });
  const rows = Math.ceil(height / Math.ceil((width * height) / 950000));
  const tile = rows < height || o.tile ? prepare(xml) : null;
  const aspect = root.getAttribute("preserveAspectRatio") || "xMidYMid meet";
  let sx = w / vb[2],
    sy = h / vb[3];
  if (!aspect.includes("none"))
    sx = sy = aspect.includes("slice") ? Math.max(sx, sy) : Math.min(sx, sy);
  const dx =
    (w - vb[2] * sx) *
    (aspect.includes("xMin") ? 0 : aspect.includes("xMax") ? 1 : 0.5);
  const dy =
    (h - vb[3] * sy) *
    (aspect.includes("YMin") ? 0 : aspect.includes("YMax") ? 1 : 0.5);
  for (let top = 0; top < height; top += rows) {
    const n = Math.min(rows, height - top);
    const view = [
      vb[0] + (x - dx) / sx,
      vb[1] + (y + top - dy) / sy,
      width / sx,
      n / sy,
    ];
    const strip = pixels(
      tile ? tile(width, n, view, 1 / Math.min(sx, sy)) : xml,
    );
    const stride = width * 4,
      scan = new Uint8Array((stride + 1) * n);
    for (let j = 0; j < n; j++) {
      const start = j * (stride + 1);
      scan[start] = 1;
      for (let k = 0; k < stride; k++) {
        const i = j * stride + k;
        scan[start + 1 + k] = strip.data[i] - (k < 4 ? 0 : strip.data[i - 4]);
      }
    }
    z.push(scan, top + n === height);
  }
  out.push(chunk("IEND", new Uint8Array()));
  return {
    png: Buffer.concat(out),
    width,
    height,
    canvas: [w, h],
    tile: [x, y, width, height],
  };
}
