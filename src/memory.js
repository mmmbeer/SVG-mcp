// Estimated concurrent scratch space. Reserve the remainder of the isolate
// for the JS heap, cached results, WASM, codecs and MCP transport.
export const rasterBudget = 72000000;

function dimensions(width, height, decodePerPixel) {
  if (
    !width ||
    !height ||
    width * height > 4000000 ||
    Math.max(width, height) > 8192
  )
    throw Error("Use an image up to 4 megapixels");
  return { width, height, decodeBytes: width * height * decodePerPixel };
}

// Read the frame before allocating a full-size source or mask.
export function imageInfo(b) {
  if (
    b[0] === 137 &&
    b.length >= 33 &&
    b.toString("ascii", 12, 16) === "IHDR"
  ) {
    // PNG inflate chunks, joined scanlines, decoded channels and conversion.
    return dimensions(
      b.readUInt32BE(16),
      b.readUInt32BE(20),
      b[24] === 16 ? 30 : 16,
    );
  }
  if (b[0] === 255 && b[1] === 216) {
    let i = 2;
    while (i < b.length && b[i++] === 255) {
      while (b[i] === 255) i++;
      const marker = b[i++];
      if (marker === 218 || marker === 217 || i + 2 > b.length) break;
      if (marker === 1 || (marker >= 208 && marker <= 215)) continue;
      const len = b.readUInt16BE(i);
      if (len < 2 || i + len > b.length) break;
      if ([192, 193, 194].includes(marker) && len >= 8)
        return dimensions(b.readUInt16BE(i + 5), b.readUInt16BE(i + 3), 17);
      i += len;
    }
  }
  throw Error("Expected PNG or JPEG");
}

export function checkMemory(bytes, hint) {
  if (bytes > rasterBudget) {
    const error = new Error(
      "Image exceeds the processing memory budget. " + hint,
    );
    error.details = {
      code: "MEMORY_BUDGET",
      retryable: false,
      estimatedBytes: bytes,
      budgetBytes: rasterBudget,
    };
    throw error;
  }
}

export function planImage(source, mask, rect, size, op) {
  const [, , width, height] = rect;
  if (mask && (mask.width !== source.width || mask.height !== source.height))
    throw Error("Mask must match full source dimensions");
  const ratio = Math.min(1, size / Math.max(width, height));
  const area =
    Math.max(1, Math.round(width * ratio)) *
    Math.max(1, Math.round(height * ratio));
  const cropped = width !== source.width || height !== source.height;
  const crop = cropped ? width * height * 4 : 0;
  const sampled = ratio < 1 ? area * 4 : 0;
  const preCrop =
    "Crop or downsample the source and any mask before upload. Use 8-bit PNG for large images.";
  const smaller = "Reduce size or select a smaller region.";
  const full = source.width * source.height * 4;
  checkMemory(Math.max(source.decodeBytes, full + crop + sampled), preCrop);
  if (mask)
    checkMemory(
      Math.max(mask.decodeBytes, full + crop + sampled) + area * 4,
      preCrop,
    );
  if (op.foregroundSeeds && area > 1500000)
    throw Error("Use a smaller region for guided segmentation");
  // Account for RGBA, selection queue, enhancement, encoder and output.
  // Centerlines use additional thinning buffers. ImageTracer uses JS arrays.
  const scratch =
    op.engine === "centerline"
      ? 22
      : op.engine === "outline"
        ? 14
        : op.tracing
          ? 52
          : 19;
  checkMemory(
    area * (scratch + (mask ? 4 : 0) + (op.foregroundSeeds ? 5 : 0)),
    smaller,
  );
  if (
    op.tracing &&
    (!op.engine || op.engine === "color") &&
    (area > 1000000 || area * (op.palette?.length ?? op.colors ?? 6) > 10000000)
  )
    throw Error(
      "Reduce color count or select a smaller region for color tracing",
    );
}
