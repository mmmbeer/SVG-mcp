// Both browser ImageData and the Worker use straight RGBA. Composite on
// white for luminance and check alpha separately to catch white-on-clear.
export function fidelity(a, b, threshold = 8) {
  const { width: w, height: h } = a;
  if (w !== b.width || h !== b.height)
    throw Error(
      "Render dimensions differ. Use the same viewport and pixel dimensions.",
    );
  const diff = new Uint8Array(4 * w * h);
  let changed = 0,
    squared = 0,
    peak = 0,
    ssim = 0,
    blocks = 0,
    alpha = 0,
    edgeA = 0,
    edgeB = 0,
    both = 0;
  const luminance = (d, i) =>
    255 +
    ((d[i] * 0.2126 + d[i + 1] * 0.7152 + d[i + 2] * 0.0722 - 255) * d[i + 3]) /
      255;
  const edge = (d, i, j) =>
    Math.abs(luminance(d, i) - luminance(d, j)) > 25 ||
    Math.abs(d[i + 3] - d[j + 3]) > 25;
  for (let y = 0; y < h; y += 8)
    for (let x = 0; x < w; x += 8) {
      let n = 0,
        s = 0,
        t = 0,
        xx = 0,
        xy = 0,
        yy = 0;
      for (let j = y; j < Math.min(y + 8, h); j++)
        for (let k = x; k < Math.min(x + 8, w); k++) {
          const i = (j * w + k) * 4,
            u = a.data,
            v = b.data;
          let delta = Math.abs(u[i + 3] - v[i + 3]);
          alpha += delta;
          squared += delta * delta;
          for (let c = 0; c < 3; c++) {
            const d = (u[i + c] * u[i + 3] - v[i + c] * v[i + 3]) / 255;
            squared += d * d;
            delta = Math.max(delta, Math.abs(d));
          }
          peak = Math.max(peak, delta);
          if (delta > threshold) {
            changed++;
            diff[i] = 231;
            diff[i + 1] = 43;
            diff[i + 2] = 92;
          } else diff[i] = diff[i + 1] = diff[i + 2] = 240;
          diff[i + 3] = 255;
          const l = luminance(u, i),
            r = luminance(v, i);
          n++;
          s += l;
          t += r;
          xx += l * l;
          xy += l * r;
          yy += r * r;
          const p = (k && edge(u, i, i - 4)) || (j && edge(u, i, i - 4 * w));
          const q = (k && edge(v, i, i - 4)) || (j && edge(v, i, i - 4 * w));
          if (p) edgeA++;
          if (q) edgeB++;
          if (p && q) both++;
        }
      s /= n;
      t /= n;
      ssim +=
        ((2 * s * t + 6.5025) * (2 * (xy / n - s * t) + 58.5225)) /
        ((s * s + t * t + 6.5025) *
          (xx / n - s * s + yy / n - t * t + 58.5225));
      blocks++;
    }
  return {
    width: w,
    height: h,
    changedPixels: changed,
    percentChanged: (100 * changed) / (w * h),
    threshold,
    peak,
    rmse: Math.sqrt(squared / (4 * w * h)),
    meanAlphaError: alpha / (w * h),
    ssim: ssim / blocks,
    edgeF1: edgeA + edgeB ? (2 * both) / (edgeA + edgeB) : 1,
    diff,
  };
}
