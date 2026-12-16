export const hex = (a) =>
  "#" +
  a
    .map((v) => Math.min(255, Math.round(v)).toString(16).padStart(2, "0"))
    .join("");
import { check } from "./svg.js";

// sRGB (D65) to OKLab, using the standard linear-light transform.
export function lab(r, g, b) {
  function linear(x) {
    x /= 255;
    return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  }
  r = linear(r);
  g = linear(g);
  b = linear(b);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b),
    m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b),
    s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}
export function matchPalette(palette, lightness = 1) {
  const colors = palette.map((c) => lab(...c));
  return (c) => {
    const [l, a, b] = lab(...c);
    let min = Infinity,
      index = 0;
    colors.forEach(([x, y, z], i) => {
      const d = lightness * (x - l) ** 2 + (y - a) ** 2 + (z - b) ** 2;
      if (d < min) {
        index = i;
        min = d;
      }
    });
    return palette[index];
  };
}

// Estimate the principal color-change axis from spatial/color covariance.
// Fit a 1-D profile to all visible pixels and compare with a radial fit.
export function reconstruct(img, o) {
  const { width: w, height: h, data: d } = img;
  check(w >= 2 && h >= 2, "Choose a 2D gradient region");
  const cov = Array.from({ length: 4 }, () => [0, 0]);
  let n = 0,
    sx = 0,
    sy = 0;
  function each(f) {
    for (let i = 0; i < d.length; i += 4)
      if (d[i + 3])
        f(i, ((i / 4) % w) / (w - 1), Math.floor(i / 4 / w) / (h - 1));
  }
  each((i, x, y) => {
    n++;
    sx += x;
    sy += y;
  });
  check(n >= 4, "Not enough visible samples");
  each((i, x, y) => {
    for (let k = 0; k < 4; k++) {
      cov[k][0] += (x - sx / n) * d[i + k];
      cov[k][1] += (y - sy / n) * d[i + k];
    }
  });
  const angle =
    0.5 *
    Math.atan2(
      cov.reduce((s, [x, y]) => s + 2 * x * y, 0),
      cov.reduce((s, [x, y]) => s + x * x - y * y, 0),
    );
  const u = Math.cos(angle),
    v = Math.sin(angle),
    span = Math.abs(u) + Math.abs(v);
  const center = o.center ?? [0.5, 0.5];
  function fit(mode) {
    const radial = mode === "radial";
    const radius = Math.hypot(...center.map((x) => Math.max(x, 1 - x)));
    const p = (x, y) =>
      radial
        ? Math.hypot(x - center[0], y - center[1]) / radius
        : 0.5 + ((x - 0.5) * u + (y - 0.5) * v) / span;
    const bins = Array.from({ length: Math.min(Math.max(w, h), 128) }, () => [
      0, 0, 0, 0, 0,
    ]);
    each((i, x, y) => {
      const bin =
        bins[
          Math.max(
            0,
            Math.min(bins.length - 1, Math.round(p(x, y) * (bins.length - 1))),
          )
        ];
      for (let k = 0; k < 4; k++) bin[k] += d[i + k];
      bin[4]++;
    });
    const samples = bins
      .map((b, i) => ({
        offset: i / (bins.length - 1),
        values: b.slice(0, 4).map((x) => x / b[4]),
      }))
      .filter((s) => Number.isFinite(s.values[0]));
    check(
      samples.length >= 2,
      "Not enough gradient variation in sample positions",
    );
    const used = [samples[0], samples.at(-1)];
    function at(t) {
      let j = 1;
      while (j < used.length - 1 && used[j].offset < t) j++;
      const a = used[j - 1],
        b = used[j],
        f = Math.max(0, Math.min(1, (t - a.offset) / (b.offset - a.offset)));
      return a.values.map((v, i) => v * (1 - f) + b.values[i] * f);
    }
    while (used.length < (o.maxStops ?? 8)) {
      let worst = 1,
        next;
      for (const s of samples) {
        const diff = Math.max(
          ...at(s.offset).map((v, i) => Math.abs(v - s.values[i])),
        );
        if (diff > worst) {
          worst = diff;
          next = s;
        }
      }
      if (!next) break;
      used.push(next);
      used.sort((a, b) => a.offset - b.offset);
    }
    let err = 0;
    each((i, x, y) => {
      const a = at(p(x, y));
      for (let k = 0; k < 4; k++) err += (a[k] - d[i + k]) ** 2;
    });
    return {
      mode,
      rmse: Math.sqrt(err / (4 * n)),
      ...(radial
        ? { center, radius }
        : {
            start: [0.5 - (u * span) / 2, 0.5 - (v * span) / 2],
            end: [0.5 + (u * span) / 2, 0.5 + (v * span) / 2],
          }),
      stops: used.map(({ values, offset }) => ({
        offset,
        color: hex(values.slice(0, 3)),
        opacity: values[3] / 255,
      })),
    };
  }
  return (o.mode ? [o.mode] : ["linear", "radial"])
    .map(fit)
    .sort((a, b) => a.rmse - b.rmse)[0];
}
