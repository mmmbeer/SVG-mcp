import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
const url = new URL(process.argv[2] || "http://127.0.0.1:8787/mcp");
const key = "svg_" + randomBytes(32).toString("hex");
const client = new Client({ name: "svg-smoke", version: "1" });
await client.connect(
  new StreamableHTTPClientTransport(url, {
    requestInit: { headers: { Authorization: "Bearer " + key } },
  }),
);
const { tools } = await client.listTools();
console.log(tools.length + " tools connected");
const run = async (name, args = {}, fails = false) => {
  const r = await client.callTool({ name, arguments: args });
  assert.equal(!!r.isError, fails, r.content[0].text.slice(0, 300));
  if (!fails)
    return { ...JSON.parse(r.content[0].text), image: r.content[1]?.data };
};
const files = Array.from({ length: 40 }, (_, i) => ({
  name: "part-" + i + ".svg",
  svg: '<svg width="1in" height="1in" viewBox="0 0 100 100"><path d="M0 50H45 M46 50H75" stroke="blue"/><circle cx="36" cy="26" r="12"/><circle cx="87" cy="74" r="4"/></svg>',
}));
await run("import_batch", { files });
const targets = (await run("workspace")).files.map(({ name, revision }) => ({
  name,
  revision,
}));
assert.equal(targets.length, 40);
const ops = {
  files: targets,
  operations: [
    { action: "resize_nicks", fromIn: 0.01, toIn: 0.02 },
    { action: "sort_circles" },
  ],
};
assert(
  (await run("batch_edit", ops)).files.every(
    (f) => f.revision === 1 && f.results[0].gaps === 1,
  ),
);
await run(
  "batch_edit",
  {
    ...ops,
    dryRun: false,
    files: [targets[0], { ...targets[1], revision: 55 }],
  },
  true,
);
assert.equal(
  (await run("workspace")).files.find((f) => f.name === targets[0].name)
    .revision,
  1,
);
assert(
  (await run("batch_edit", { ...ops, dryRun: false })).files.every(
    (f) => f.revision === 2,
  ),
);
console.log("40-file preview, rollback and edit passed");
const name = targets[0].name;
const proposed = await run("preview_edit", {
  name,
  revision: 2,
  operations: [{ action: "recolor", from: "blue", to: "red" }],
  size: 128,
});
assert(proposed.image && proposed.changedPixels > 0);
assert((await run("palette", { name })).colors.some((c) => c.paint === "blue"));
const png = await run("render", { name, size: 128 });
assert(png.image.startsWith("iVBOR"));
assert((await run("compare", { name, size: 256 })).changedPixels > 0);
await run("trace", { name: "trace.svg", threshold: 128, base64: png.image });
assert(
  (
    await run("compare", {
      name: "trace.svg",
      source: true,
      mode: "split",
      size: 128,
    })
  ).image,
);
await run("edit", {
  name,
  revision: 2,
  dryRun: false,
  operations: [
    { action: "boolean", selector: "@2", other: "@3", mode: "union" },
  ],
});
assert((await run("measure", { name, selector: "@2" })).count > 3);
await run("progress", { note: "Checked all files", percent: 100 });
await run("restore", { name, revision: 3, from: 1 });
const review = new URL((await run("review_link")).url).hash.split("=")[1];
const get = (token, path) =>
  fetch(new URL(path, url), { headers: { Authorization: "Bearer " + token } });
assert.equal((await get("fake", "/api/state")).status, 401);
assert.equal((await (await get(review, "/api/state")).json()).files.length, 41);
assert.equal(
  (
    await (
      await get("svg_" + randomBytes(32).toString("hex"), "/api/state")
    ).json()
  ).files.length,
  0,
);
assert.equal(
  (
    await fetch(url, {
      method: "POST",
      headers: { Authorization: "Bearer " + review },
    })
  ).status,
  401,
);
assert.equal((await get(review, "/api/zip")).status, 200);
await client.close();
console.log(
  "PNG, trace, boolean, progress, restore, isolation, review and ZIP passed",
);
