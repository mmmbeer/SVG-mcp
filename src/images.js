import { imageInfo, checkMemory, planImage } from "./memory.js";
import svgpath from "svgpath";
import { areaSample, cropPixels, enhance, isolate } from "./preprocess.js";
import { outline, centerline } from "./ink.js";
import { hex, nearest, reduceColors, rgb } from "./illustration.js";
import { decode, encode, convertIndexedToRgb } from "fast-png";
import jpeg from "jpeg-js";
import tracer from "imagetracerjs";
import { Resvg, initWasm } from "@resvg/resvg-wasm";
import { parse, serialize, check } from "./svg.js";

let ready;
export let fonts = [];
export function setup(module, ...ttfs) {
  if (ready) return ready;
  fonts = ttfs.map((t) => new Uint8Array(t));
  return (ready ??= initWasm(module));
}
export function raster(bytes, reserved = 0) {
  const info = imageInfo(bytes);
  checkMemory(
    info.decodeBytes + reserved,
    "Crop or downsample the input before upload. Use 8-bit PNG for large images.",
  );
  const checkSize = (w, h) =>
    check(
      w === info.width && h === info.height,
      "Image dimensions changed during decode",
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
  if (
    depth === 8 &&
    c === 4 &&
    raw instanceof Uint8Array &&
    !Buffer.isBuffer(raw)
  )
    return { width, height, data: raw };
  const data = new Uint8Array(width * height * 4);
  const read = (i) => (depth === 16 ? raw[i] >>> 8 : raw[i]);
  for (let i = 0; i < width * height; i++) {
    for (let j = 0; j < 3; j++)
      data[4 * i + j] = read(c * i + (c >= 3 ? j : 0));
    data[4 * i + 3] = c % 2 ? 255 : read(c * i + c - 1);
  }
  return { width, height, data };
}
export function fit(img, size, up = true) {
  const ratio = Math.min(
    up ? Infinity : 1,
    size / Math.max(img.width, img.height),
  );
  const width = Math.max(1, Math.round(img.width * ratio)),
    height = Math.max(1, Math.round(img.height * ratio));
  if (img.width === width && img.height === height) return img;
  return areaSample(img, width, height);
}
export function region(op) {
  const bytes = Buffer.from(
    op.base64.replace(/^data:image\/(png|jpeg);base64,/, ""),
    "base64",
  );
  check(bytes.length <= 1200000, "Use an input under 1.2 MB");
  const original = imageInfo(bytes);
  const maskBytes = op.maskBase64 ? Buffer.from(op.maskBase64, "base64") : null;
  const maskInfo = maskBytes ? imageInfo(maskBytes) : null;
  const rect = op.region ?? [0, 0, original.width, original.height],
    [left, top, width, height] = rect;
  check(
    rect.every(Number.isInteger) &&
      left >= 0 &&
      top >= 0 &&
      width > 0 &&
      height > 0 &&
      left + width <= original.width &&
      top + height <= original.height,
    "Region outside source",
  );
  const maxPixels =
    op.engine === "outline" || op.engine === "centerline"
      ? 4000000
      : Math.min(
          1000000,
          Math.floor(10000000 / (op.palette?.length ?? op.colors ?? 6)),
        );
  const requested =
    op.size ??
    (op.region
      ? Math.min(
          4096,
          Math.floor(
            Math.max(width, height) * Math.sqrt(maxPixels / (width * height)),
          ),
        )
      : 512);
  planImage(original, maskInfo, rect, requested, op);
  // Keep only dimensions and compressed bytes once sampling finishes.
  function sample(source, size, reserved = 0) {
    const decoded = raster(source, reserved);
    return fit(
      width !== original.width || height !== original.height
        ? cropPixels(decoded, rect)
        : decoded,
      size,
      false,
    );
  }
  const img = sample(bytes, requested);
  const { width: w, height: h, data } = img,
    x0 = 0,
    y0 = 0,
    x1 = w,
    y1 = h;
  const local = ([x, y]) => [
    Math.floor(((x - left) * w) / width),
    Math.floor(((y - top) * h) / height),
  ];
  const adjustments =
    op.preprocess && op.preprocess !== "none"
      ? enhance(img, op.preprocess)
      : undefined;
  if (op.foregroundSeeds)
    isolate(
      img,
      op.foregroundSeeds.map(local),
      (op.backgroundSeeds ?? []).map(local),
    );
  if (maskBytes) {
    const m = sample(maskBytes, Math.max(w, h), data.byteLength);
    for (let i = 0; i < data.length; i += 4)
      data[i + 3] = Math.round(
        (data[i + 3] * m.data[i] * m.data[i + 3]) / 65025,
      );
  }
  const mode = op.mode ?? "all",
    tol = op.colorTolerance ?? 40;
  if (mode === "all") {
    let pixels = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i]) pixels++;
    check(pixels, "Empty selection");
    return { bytes, original, img, pixels, rect, adjustments };
  }
  const seen = new Uint8Array(w * h),
    queue = new Int32Array(w * h);
  let n = 0;
  const seed = (x, y) => {
    const i = y * w + x;
    check(x >= x0 && y >= y0 && x < x1 && y < y1, "Seed outside region");
    if (!seen[i]) {
      seen[i] = 1;
      queue[n++] = i;
    }
  };
  let reference;
  if (mode === "connected") {
    check(op.seed, "Supply an original pixel seed");
    const [x, y] = local(op.seed);
    seed(x, y);
    reference = data.slice(4 * queue[0], 4 * queue[0] + 4);
  } else if (mode === "foreground" || mode === "background") {
    const bg = op.background && rgb(op.background);
    const edge = (x, y) => {
      const i = 4 * (y * w + x);
      if (
        !bg ||
        data[i + 3] === 0 ||
        Math.hypot(data[i] - bg[0], data[i + 1] - bg[1], data[i + 2] - bg[2]) <=
          tol
      )
        seed(x, y);
    };
    for (let x = x0; x < x1; x++) {
      edge(x, y0);
      edge(x, y1 - 1);
    }
    for (let y = y0; y < y1; y++) {
      edge(x0, y);
      edge(x1 - 1, y);
    }
    if (bg) reference = [...bg, 255];
  }
  for (let j = 0; j < n; j++) {
    const k = queue[j],
      x = k % w,
      y = Math.floor(k / w);
    for (const next of [
      x > x0 ? k - 1 : -1,
      x < x1 - 1 ? k + 1 : -1,
      y > y0 ? k - w : -1,
      y < y1 - 1 ? k + w : -1,
    ]) {
      if (next < 0 || seen[next]) continue;
      const i = next * 4,
        p = k * 4;
      let d = 0;
      for (let c = 0; c < 4; c++)
        d += (data[i + c] - (reference ? reference[c] : data[p + c])) ** 2;
      if (d <= tol * tol || (!data[i + 3] && !data[p + 3])) {
        seen[next] = 1;
        queue[n++] = next;
      }
    }
  }
  let pixels = 0;
  for (let j = 0; j < seen.length; j++) {
    const x = j % w,
      y = Math.floor(j / w),
      i = j * 4;
    const keep =
      x >= x0 &&
      x < x1 &&
      y >= y0 &&
      y < y1 &&
      (mode === "all" ||
        (mode === "foreground"
          ? !seen[j]
          : mode === "reflections"
            ? Math.min(data[i], data[i + 1], data[i + 2]) >=
              (op.brightness ?? 215)
            : seen[j]));
    if (!keep || !data[i + 3]) data.fill(0, i, i + 4);
    else pixels++;
  }
  check(pixels, "Empty selection. Adjust seed, region or color tolerance");
  return { bytes, original, img, pixels, rect, adjustments };
}
export function segment(op) {
  const { img, pixels, rect, adjustments } = region(op);
  return {
    png: encode(img),
    pixels,
    rect,
    adjustments,
    width: img.width,
    height: img.height,
  };
}
function quantized(img, op) {
  const counts = new Map(),
    data = img.data;
  for (let i = 0; i < data.length; i += 4)
    if (data[i + 3]) {
      const c = hex([data[i] & 248, data[i + 1] & 248, data[i + 2] & 248]);
      counts.set(c, (counts.get(c) ?? 0) + 1);
    }
  const colors = op.palette?.map(rgb) ?? reduceColors(counts, op.colors ?? 6);
  const entries = new Map();
  // Preserve exact alpha whenever the color and alpha combinations fit.
  const levels = new Set();
  for (let i = 3; i < data.length; i += 4) if (data[i]) levels.add(data[i]);
  const steps =
    op.alphaLevels ??
    (levels.size * colors.length <= 63
      ? 255
      : Math.max(1, Math.min(8, Math.floor(63 / colors.length))));
  for (let i = 0; i < data.length; i += 4) {
    const alpha = data[i + 3],
      a = alpha
        ? op.preserveTransparency === false
          ? 255
          : (Math.max(1, Math.round((alpha / 255) * steps)) * 255) / steps
        : 0;
    const [r, g, b] = alpha ? colors[nearest(data, i, colors)] : [0, 0, 0];
    data.set([r, g, b, Math.round(a)], i);
    entries.set([r, g, b, data[i + 3]].join(), { r, g, b, a: data[i + 3] });
  }
  check(
    entries.size <= 64,
    "Reduce colors or alphaLevels to keep at most 64 color/alpha combinations",
  );
  return Array.from(entries.values());
}
export function trace(op) {
  const { bytes, original, img, rect, adjustments } = region({
    ...op,
    tracing: true,
  });
  const engine = op.engine ?? "color",
    mono = engine !== "color";
  if (mono)
    op = { ...op, threshold: op.threshold ?? adjustments?.threshold ?? 128 };
  if (!mono)
    check(
      img.width * img.height <= 1000000 &&
        img.width * img.height * (op.palette?.length ?? op.colors ?? 6) <=
          10000000,
      "Reduce color count or select a smaller region for color tracing",
    );

  let pal;
  if (op.threshold === undefined && (op.advanced || op.palette))
    pal = quantized(img, op);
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
  const [left, top, width, height] = rect;
  const header =
    '<svg xmlns="http://www.w3.org/2000/svg" width="' +
    original.width +
    '" height="' +
    original.height +
    '" viewBox="0 0 ' +
    original.width +
    " " +
    original.height +
    '">';
  // Store region paths in source coordinates, ready for direct node edits.
  const position = (root) => {
    root.setAttribute("width", original.width);
    root.setAttribute("height", original.height);
    root.setAttribute(
      "viewBox",
      "0 0 " + original.width + " " + original.height,
    );
    for (const node of Array.from(root.getElementsByTagName("path"))) {
      const d = svgpath(node.getAttribute("d"))
        .scale(width / img.width, height / img.height)
        .translate(left, top)
        .round(8)
        .toString();
      node.setAttribute("d", d);
    }
    return serialize(root);
  };
  const report = {
    engine,
    rect,
    sampled: [img.width, img.height],
    adjustments,
    threshold: op.threshold,
  };
  if (mono) {
    const body =
      engine === "centerline"
        ? centerline(img, op.strokeWidth ?? 1)
        : outline(img);
    const svg = position(parse(header + body + "</svg>").root);
    parse(svg);
    return { svg, source: bytes, paths: 1, report };
  }
  check(
    !pal || pal.length * img.width * img.height <= 18000000,
    "Reduce size or alphaLevels to limit tracing memory",
  );
  const svg = tracer.imagedataToSVG(img, {
    pal,
    colorquantcycles: pal ? 1 : 3,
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
  return {
    svg: op.region ? position(root) : serialize(root),
    source: bytes,
    paths,
    report,
  };
}
export function renderer(xml) {
  return new Resvg(xml, {
    font: {
      fontBuffers: xml.includes("<text") ? fonts : [],
      defaultFontFamily: "Inter",
      sansSerifFamily: "Inter",
      serifFamily: "Lora",
      monospaceFamily: "Roboto Mono",
    },
  });
}
export function viewport(item, size, crop) {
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
  return {
    root,
    vb,
    xml: serialize(root),
    width: +root.getAttribute("width"),
    height: +root.getAttribute("height"),
  };
}
export function frame(item, size, crop) {
  if (item.sourceOnly) {
    check(!crop, "Use full view for source raster");
    return fit(raster(Buffer.from(item.source), item.reserved ?? 0), size);
  }
  return pixels(viewport(item, size, crop).xml);
}
export function pixels(xml) {
  const r = renderer(xml);
  try {
    const image = r.render();
    try {
      // resvg exposes premultiplied RGBA. PNG and WebP expect straight alpha.
      const data = new Uint8Array(image.pixels);
      for (let i = 0; i < data.length; i += 4) {
        const a = data[i + 3];
        if (a > 0 && a < 255)
          for (let c = i; c < i + 3; c++)
            data[c] = Math.min(255, Math.round((255 * data[c]) / a));
      }
      return {
        width: image.width,
        height: image.height,
        data,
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
  const b = frame(
    { ...before, reserved: a.data.byteLength },
    op.size ?? 768,
    op.crop,
  );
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
