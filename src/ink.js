import { check } from "./svg.js";

// Follow the exposed sides of foreground pixels. A right turn at a
// diagonal contact keeps separate islands and preserves interior holes.
export function outline(img) {
  const { width: w, height: h, data } = img,
    step = w + 1,
    edges = new Uint8Array(step * (h + 1));
  const filled = (i) => data[4 * i + 3] > 0;
  let count = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x,
        j = y * step + x;
      if (!filled(i)) continue;
      if (!y || !filled(i - w)) edges[j] |= 1;
      if (x === w - 1 || !filled(i + 1)) edges[j + 1] |= 2;
      if (y === h - 1 || !filled(i + w)) edges[j + step + 1] |= 4;
      if (!x || !filled(i - 1)) edges[j + step] |= 8;
    }
  const delta = [1, step, -1, -step],
    loops = [];
  for (let i = 0; i < edges.length; i++)
    while (edges[i]) {
      let k = i,
        dir = Math.log2(edges[i] & -edges[i]),
        d = "M" + (k % step) + " " + Math.floor(k / step);
      do {
        edges[k] &= ~(1 << dir);
        k += delta[dir];
        if (k === i) break;
        if (edges[k] & (1 << ((dir + 1) % 4))) dir = (dir + 1) % 4;
        else if (edges[k] & (1 << dir)) continue;
        else dir = (dir + 3) % 4;
        check(edges[k] & (1 << dir), "Broken contour");
        check(++count < 65000, "Too many outline points. Reduce noise or size");
        d += dir % 2 ? "H" + (k % step) : "V" + Math.floor(k / step);
      } while (k !== i);
      loops.push(d + "Z");
    }
  check(loops.length, "No ink found");
  return '<path id="trace-1" fill-rule="evenodd" d="' + loops.join("") + '"/>';
}

// Zhang-Suen thinning followed by edge-disjoint walks between graph junctions.
export function centerline(img, width) {
  const { width: w, height: h, data } = img,
    s = w + 2,
    N = s * (h + 2);
  const grid = new Uint8Array(N),
    remove = new Int32Array(N),
    visited = new Uint8Array(N);
  const offset = [-s, 1 - s, 1, s + 1, s, s - 1, -1, -s - 1];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      grid[(y + 1) * s + x + 1] = data[4 * (y * w + x) + 3] ? 1 : 0;
  let dirty = true;
  for (let round = 0; dirty; round++) {
    check(
      round * N <= 18000000,
      "Thick strokes exceed thinning budget. Select a smaller region",
    );
    dirty = false;
    for (let phase = 0; phase < 2; phase++) {
      let n = 0;
      for (let i = s + 1; i < N - s - 1; i++)
        if (grid[i]) {
          const a = grid[i - s],
            b = grid[i + 1],
            c = grid[i + s],
            d = grid[i - 1];
          if (phase ? a * d * (b + c) : b * c * (a + d)) continue;
          let run = 0,
            neighbors = 0,
            prev = grid[i - s - 1];
          for (const step of offset) {
            const v = grid[i + step];
            neighbors += v;
            if (!prev && v) run++;
            prev = v;
          }
          if (run === 1 && neighbors >= 2 && neighbors <= 6) remove[n++] = i;
        }
      for (let j = 0; j < n; j++) grid[remove[j]] = 0;
      dirty ||= n > 0;
    }
  }
  function links(i) {
    let mask = 0;
    for (let k = 0; k < 8; k++) {
      if (k % 2 && (grid[i + offset[k - 1]] || grid[i + offset[(k + 1) % 8]]))
        continue;
      if (grid[i + offset[k]]) mask |= 1 << k;
    }
    return mask;
  }
  const two = (n) => {
    const b = n & (n - 1);
    return !!b && !(b & (b - 1));
  };
  const point = (i) => (i % s) - 0.5 + " " + (Math.floor(i / s) - 0.5);
  const paths = [];
  let count = 0;
  for (const cycle of [false, true])
    for (let i = s + 1; i < N - s - 1; i++)
      if (grid[i] && two(links(i)) === cycle) {
        let next;
        while ((next = links(i) & ~visited[i])) {
          let k = i,
            d = "M" + point(i),
            last;
          do {
            const dir = Math.log2(next & -next);
            if (last !== undefined && dir !== last) d += "L" + point(k);
            visited[k] |= 1 << dir;
            k += offset[dir];
            visited[k] |= 1 << ((dir + 4) % 8);
            last = dir;
            next = links(k) & ~visited[k];
            check(
              ++count <= 100000,
              "Too much line detail. Select a smaller region",
            );
          } while (k !== i && next && two(links(k)));
          paths.push(d + (k === i ? "Z" : "L" + point(k)));
        }
      }
  check(paths.length, "No centerlines found. Adjust threshold");
  return (
    '<path id="trace-1" fill="none" stroke="#000000" stroke-linecap="round" stroke-linejoin="round" stroke-width="' +
    width +
    '" d="' +
    paths.join("") +
    '"/>'
  );
}
