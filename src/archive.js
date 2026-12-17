import { Zip, ZipPassThrough, deflateSync } from "fflate";
import { check } from "./svg.js";

export const inlineLimit = 4500000;

// fflate retains the directory entries until the central directory is emitted.
// Compress each bounded file independently so no compressor state is retained.
class FileEntry extends ZipPassThrough {
  compression = 8;
  process(bytes, final) {
    this.ondata(null, deflateSync(bytes, { level: 4 }), final);
  }
}

export function* archive(files) {
  let chunks = [];
  const zip = new Zip((err, data) => {
    if (err) throw err;
    chunks.push(data);
  });
  for (const [name, bytes] of files) {
    const entry = new FileEntry(name);
    zip.add(entry);
    entry.push(bytes, true);
    yield* chunks;
    chunks = [];
  }
  zip.end();
  yield* chunks;
}

export function inlineArchive(files) {
  let total = 0;
  const parts = [];
  for (const part of archive(files)) {
    total += part.length;
    check(
      total <= inlineLimit,
      "ZIP exceeds 4.5 MB. Select fewer files or download all saved SVGs from the review page.",
    );
    parts.push(part);
  }
  return Buffer.concat(parts, total);
}

export function streamArchive(files) {
  const iterator = archive(files);
  return new ReadableStream({
    pull(controller) {
      const { done, value } = iterator.next();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    cancel() {
      iterator.return();
    },
  });
}
