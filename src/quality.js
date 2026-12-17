import { encode } from "fast-png";
import { fidelity } from "../public/fidelity.js";
import { cropPixels } from "./preprocess.js";
import { parse, check } from "./svg.js";
import { frame, raster, fit } from "./images.js";

export function evaluate(store, o, cross) {
  const item = store.get(o.name, o.revision);
  const size = o.size ?? 768;
  let img;
  let reference;
  if (cross) {
    img = frame(item, size);
    const bytes = Buffer.from(o.referenceBase64, "base64");
    check(
      bytes.length <= 3000000 && bytes[0] === 137,
      "Use a reference PNG up to 3 MB",
    );
    reference = raster(bytes, img.data.byteLength);
  } else {
    const source = store.original(o.name);
    check(source, "No original raster is attached to this file");
    if (o.region) {
      const raw = raster(Buffer.from(source)),
        [x, y, w, h] = o.region;
      check(
        o.region.every(Number.isInteger) &&
          x >= 0 &&
          y >= 0 &&
          w > 0 &&
          h > 0 &&
          x + w <= raw.width &&
          y + h <= raw.height,
        "Region outside source",
      );
      const [left, top, width, height] = parse(item.svg).box ?? [
        0,
        0,
        raw.width,
        raw.height,
      ];
      reference = fit(cropPixels(raw, o.region), size);
      img = frame(item, size, [
        left + (x * width) / raw.width,
        top + (y * height) / raw.height,
        (w * width) / raw.width,
        (h * height) / raw.height,
      ]);
    } else {
      reference = frame({ sourceOnly: true, source }, size);
      img = frame(item, size);
    }
  }
  const { diff, ...stats } = fidelity(reference, img, o.threshold);
  return {
    ...stats,
    revision: item.revision,
    reference: cross ? o.renderer : "source",
    passed:
      stats.percentChanged <= (o.maxPercentChanged ?? 1) &&
      stats.ssim >= (o.minSSIM ?? 0.98),
    png: encode({ width: img.width, height: img.height, data: diff }),
  };
}
