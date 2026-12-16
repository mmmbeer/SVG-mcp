import { check } from "./svg.js";

// Box integration in premultiplied alpha avoids dark halos at transparent edges.
export function areaSample(img, width, height) {
  const { width: w, height: h, data: src } = img,
    data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const l = (x * w) / width,
        r = ((x + 1) * w) / width,
        t = (y * h) / height,
        b = ((y + 1) * h) / height;
      let red = 0,
        green = 0,
        blue = 0,
        a = 0;
      for (let j = Math.floor(t); j < b; j++)
        for (let i = Math.floor(l); i < r; i++) {
          const p = 4 * (j * w + i),
            s =
              (Math.min(i + 1, r) - Math.max(i, l)) *
              (Math.min(j + 1, b) - Math.max(j, t)) *
              src[p + 3];
          red += src[p] * s;
          green += src[p + 1] * s;
          blue += src[p + 2] * s;
          a += s;
        }
      const k = 4 * (y * width + x);
      if (a) {
        data[k] = Math.round(red / a);
        data[k + 1] = Math.round(green / a);
        data[k + 2] = Math.round(blue / a);
        data[k + 3] = Math.round(a / ((r - l) * (b - t)));
      }
    }
  return { data, width, height };
}
export function cropPixels(img, [x, y, width, height]) {
  const data = new Uint8Array(width * height * 4);
  for (let j = 0; j < height; j++) {
    const p = 4 * ((j + y) * img.width + x);
    data.set(img.data.subarray(p, p + width * 4), j * width * 4);
  }
  return { width, height, data };
}
export const gray = (d, i) =>
  Math.round(0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]);
export function enhance({ data: d, width: w, height: h }, mode) {
  const hist = new Uint32Array(256);
  let n = 0,
    noise = 0,
    pairs = 0;
  for (let i = 0; i < d.length; i += 4)
    if (d[i + 3]) {
      const v = gray(d, i);
      hist[v]++;
      n++;
      if ((i / 4) % w && d[i - 1]) {
        const diff = Math.abs(v - gray(d, i - 4));
        if (diff < 24) {
          noise += diff;
          pairs++;
        }
      }
    }
  check(n, "Empty image");
  function percentile(p) {
    let sum = 0;
    for (let i = 0; i < 256; i++) {
      sum += hist[i];
      if (sum >= n * p) return i;
    }
    return 255;
  }
  const low = percentile(0.01),
    high = percentile(0.99),
    gap = high - low,
    avg = noise / Math.max(1, pairs);
  let threshold = 128,
    weight = 0,
    sum = 0,
    best = 0;
  const total = hist.reduce((s, v, i) => s + i * v, 0);
  for (let i = 0; i < 255; i++) {
    weight += hist[i];
    sum += i * hist[i];
    if (!weight || weight === n) continue;
    const v =
      weight *
      (n - weight) *
      (sum / weight - (total - sum) / (n - weight)) ** 2;
    if (v > best) {
      best = v;
      threshold = i + 1;
    }
  }
  const smooth = mode === "denoise" || (mode === "auto" && avg > 3),
    contrast =
      gap > 8 && (mode === "contrast" || (mode === "auto" && gap < 150)),
    sharp = mode === "sharpen";
  const src = smooth || sharp ? d.slice() : d;
  for (let i = 0; i < d.length; i += 4) {
    if (!d[i + 3]) continue;
    for (let c = 0; c < 3; c++) {
      let v = src[i + c];
      if (smooth || sharp) {
        let sum = 2 * v,
          k = 2;
        for (const j of [i - 4, i + 4, i - 4 * w, i + 4 * w]) {
          if (!src[j + 3] || Math.abs(((j / 4) % w) - ((i / 4) % w)) > 1)
            continue;
          if (sharp || Math.abs(gray(src, j) - gray(src, i)) < 32) {
            k++;
            sum += src[j + c];
          }
        }
        v = sharp ? 2 * v - sum / k : sum / k;
      }
      if (contrast) v = ((v - low) * 255) / gap;
      d[i + c] = Math.max(0, Math.min(255, Math.round(v)));
    }
  }
  return {
    low,
    high,
    noise: avg,
    threshold: contrast
      ? Math.max(1, Math.min(255, Math.round(((threshold - low) * 255) / gap)))
      : threshold,
    smooth,
    contrast,
    sharp,
  };
}

// Competing foreground/background seeds. Four directional sweeps propagate
// the cheapest edge-aware path, allowing several colors within one subject.
export function isolate({ data, width: w, height: h }, positive, negative) {
  const count = w * h;
  check(count <= 1500000, "Use a smaller region for guided segmentation");
  const cost = new Float32Array(count).fill(Infinity),
    labels = new Uint8Array(count);
  function seed(x, y, label) {
    check(x >= 0 && y >= 0 && x < w && y < h, "Seed outside region");
    const i = y * w + x;
    cost[i] = 0;
    labels[i] = label;
  }
  if (!negative.length) {
    for (let x = 0; x < w; x++) {
      seed(x, 0, 0);
      seed(x, h - 1, 0);
    }
    for (let y = 0; y < h; y++) {
      seed(0, y, 0);
      seed(w - 1, y, 0);
    }
  }
  for (const [x, y] of negative) seed(x, y, 0);
  for (const [x, y] of positive) seed(x, y, 1);
  function visit(i, j) {
    if (cost[j] >= cost[i]) return;
    let delta = 0;
    for (let c = 0; c < 4; c++)
      delta += (data[4 * i + c] - data[4 * j + c]) ** 2;
    const v = cost[j] + 1 + delta / 10;
    if (v < cost[i]) {
      cost[i] = v;
      labels[i] = labels[j];
    }
  }
  for (let pass = 0; pass < 4; pass++) {
    let changed = 0;
    for (let i = 0; i < count; i++) {
      const old = cost[i];
      if (i % w) visit(i, i - 1);
      if (i >= w) visit(i, i - w);
      if (old !== cost[i]) changed++;
    }
    for (let i = count - 1; i >= 0; i--) {
      const old = cost[i];
      if (i % w < w - 1) visit(i, i + 1);
      if (i < count - w) visit(i, i + w);
      if (old !== cost[i]) changed++;
    }
    if (!changed) break;
  }
  for (let i = 0; i < count; i++)
    if (!labels[i]) data.fill(0, 4 * i, 4 * i + 4);
}
