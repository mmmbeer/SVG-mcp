import { decode, encode, convertIndexedToRgb } from "fast-png";
import jpeg from "jpeg-js";
import tracer from "imagetracerjs";
import { Resvg, initWasm } from "@resvg/resvg-wasm";
import { parse, serialize, check } from "./svg.js";

let ready, font;
export function setup(module, ttf) {
  font = new Uint8Array(ttf);
  return (ready ??= initWasm(module));
}
function raster(bytes) {
  const checkSize = (w, h) =>
    check(
      w > 0 && h > 0 && w * h <= 4000000 && Math.max(w, h) <= 8192,
      "Use an image up to 4 megapixels",
    );
  if (bytes[0] === 255 && bytes[1] === 216) {
    const img = jpeg.decode(bytes, {
      useTArray: true,
      maxResolutionInMP: 4,
      maxMemoryUsageInMB: 55,
    });
    checkSize(img.width, img.height);
    return img;
  }
  check(bytes[0] === 137 && bytes.length >= 33, "Expected PNG or JPEG");
  checkSize(bytes.readUInt32BE(16), bytes.readUInt32BE(20));
  const img = decode(bytes, { checkCrc: true }),
    { width, height, depth, palette } = img;
  checkSize(width, height);
  let raw = img.data,
    c = img.channels;
  if (palette) {
    raw = convertIndexedToRgb(img);
    c = raw.length / (width * height);
  } else if (depth < 8) {
    raw = new Uint8Array(width * height);
    for (let i = 0; i < raw.length; i++) {
      const x = i % width,
        y = Math.floor(i / width),
        j = y * Math.ceil((width * depth) / 8) + Math.floor((x * depth) / 8),
        mask = (1 << depth) - 1;
      raw[i] =
        (((img.data[j] >> (8 - depth - ((x * depth) % 8))) & mask) * 255) /
        mask;
    }
  }
  const data = new Uint8Array(width * height * 4);
  const read = (i) => (depth === 16 ? raw[i] >>> 8 : raw[i]);
  for (let i = 0; i < width * height; i++) {
    for (let j = 0; j < 3; j++)
      data[4 * i + j] = read(c * i + (c >= 3 ? j : 0));
    data[4 * i + 3] = c % 2 ? 255 : read(c * i + c - 1);
  }
  return { width, height, data };
}
function fit(img, size, up = true) {
  const ratio = Math.min(
    up ? Infinity : 1,
    size / Math.max(img.width, img.height),
  );
  const width = Math.max(1, Math.round(img.width * ratio)),
    height = Math.max(1, Math.round(img.height * ratio));
  if (img.width === width && img.height === height) return img;
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const j =
        (Math.floor((y * img.height) / height) * img.width +
          Math.floor((x * img.width) / width)) *
        4;
      data.set(img.data.subarray(j, j + 4), (y * width + x) * 4);
    }
  return { data, width, height };
}
export function trace(op) {
  const bytes = Buffer.from(
    op.base64.replace(/^data:image\/(png|jpeg);base64,/, ""),
    "base64",
  );
  check(bytes.length <= 1200000, "Use an input under 1.2 MB");
  const original = raster(bytes),
    img = fit(original, op.size ?? 512, false);
  let pal;
  if (op.threshold !== undefined) {
    pal = [
      { r: 0, g: 0, b: 0, a: 255 },
      { r: 255, g: 255, b: 255, a: 0 },
    ];
    for (let i = 0; i < img.data.length; i += 4) {
      const [r, g, b, a] = img.data.subarray(i, i + 4);
      const ink =
        a >= 128 &&
        0.2126 * r + 0.7152 * g + 0.0722 * b < op.threshold !== !!op.invert;
      img.data.set(ink ? [0, 0, 0, 255] : [255, 255, 255, 0], i);
    }
  }
  const svg = tracer.imagedataToSVG(img, {
    pal,
    numberofcolors: op.colors ?? 6,
    mincolorratio: 0,
    pathomit: op.minDetail ?? 6,
    ltres: op.tolerance ?? 1,
    qtres: op.tolerance ?? 1,
    roundcoords: 2,
    strokewidth: 0,
    viewbox: true,
  });
  const { root, nodes } = parse(svg);
  root.setAttribute("width", original.width);
  root.setAttribute("height", original.height);
  let paths = 0;
  for (const el of nodes)
    if (el.tagName === "path") {
      if (
        el.getAttribute("opacity") === "0" ||
        (op.removeWhite && el.getAttribute("fill") === "rgb(255,255,255)")
      )
        el.parentNode.removeChild(el);
      else el.setAttribute("id", "trace-" + ++paths);
    }
  check(paths, "No visible contours. Adjust threshold, colors or minDetail");
  return { svg: serialize(root), source: bytes, paths };
}
function frame(item, size, crop) {
  if (item.sourceOnly) {
    check(!crop, "Use full view for source raster");
    return fit(raster(Buffer.from(item.source)), size);
  }
  const { root, box, w, h } = parse(item.svg);
  const vb = crop || box || [0, 0, (w || 3.125) * 96, (h || 1.5625) * 96];
  const aspect = !crop && w && h ? w / h : vb[2] / vb[3];
  check(aspect > 0 && Number.isFinite(aspect), "Invalid aspect ratio");
  root.setAttribute("viewBox", vb.join(" "));
  root.setAttribute(
    "width",
    Math.max(1, Math.round(size * Math.min(1, aspect))),
  );
  root.setAttribute(
    "height",
    Math.max(1, Math.round(size * Math.min(1, 1 / aspect))),
  );
  const r = new Resvg(serialize(root), {
    font: {
      fontBuffers: [font],
      defaultFontFamily: "Inter",
      sansSerifFamily: "Inter",
    },
  });
  try {
    const image = r.render();
    try {
      return {
        width: image.width,
        height: image.height,
        data: new Uint8Array(image.pixels),
      };
    } finally {
      image.free();
    }
  } finally {
    r.free();
  }
}
export function render(item, op, before) {
  const a = frame(item, op.size ?? 768, op.crop);
  if (!before) return { png: encode(a), width: a.width, height: a.height };
  const b = frame(before, op.size ?? 768, op.crop);
  const w = Math.max(a.width, b.width),
    height = Math.max(a.height, b.height);
  const width = op.mode === "split" ? w * 2 + 3 : w;
  const data = new Uint8Array(width * height * 4).fill(255);
  let changed = 0;
  function pixel(img, x, y) {
    const i = (img.width * y + x) * 4;
    return x >= img.width || y >= img.height
      ? [0, 0, 0, 0]
      : img.data.subarray(i, i + 4);
  }
  for (let y = 0; y < height; y++)
    for (let x = 0; x < w; x++) {
      const p = pixel(b, x, y),
        q = pixel(a, x, y),
        i = (y * width + x) * 4;
      let delta = Math.abs(p[3] - q[3]);
      for (let k = 0; k < 3; k++)
        delta = Math.max(delta, Math.abs(p[k] * p[3] - q[k] * q[3]) / 255);
      if (delta > (op.threshold ?? 8)) changed++;
      if (op.mode === "split") {
        data.set(p, i);
        data.set(q, i + 4 * (w + 3));
      } else if (op.mode === "overlay")
        for (let k = 0; k < 4; k++) data[i + k] = (p[k] + q[k]) / 2;
      else
        data.set(
          delta > (op.threshold ?? 8)
            ? p[3] > q[3]
              ? [225, 52, 101, 255]
              : [0, 154, 130, 255]
            : [239, 242, 246, 255],
          i,
        );
    }
  return {
    png: encode({ width, height, data }),
    changedPixels: changed,
    percentChanged: (100 * changed) / (w * height),
    width,
    height,
  };
}
