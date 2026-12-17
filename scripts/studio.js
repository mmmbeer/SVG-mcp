import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  generatePairing,
  fingerprint as keyFingerprint,
  signApproval,
} from "../public/pairing.js";
import assert from "node:assert/strict";
import fs from "node:fs";
const url = new URL(process.argv[2] ?? "http://127.0.0.1:8787/mcp");
const client = new Client({ name: "resume-smoke", version: "1" });
await client.connect(new StreamableHTTPClientTransport(url));
async function call(name, args, session = "first", fail = false) {
  const res = await client.callTool({
    name,
    arguments: args,
    _meta: { "openai/session": session },
  });
  assert.equal(
    !!res.isError,
    fail,
    name +
      " " +
      (res.isError ? res.content[0].text.slice(0, 180) : "unexpected success"),
  );
  if (!fail)
    return { ...JSON.parse(res.content[0].text), png: res.content[1]?.data };
}
const { workspaceKey, reviewUrl } = await call("create_workspace", {});
const workspaceId = new URL(reviewUrl).hash.split("=")[1],
  pair = await generatePairing(),
  fingerprint = await keyFingerprint(pair.publicKey);
await call("pair_browser", { workspaceKey, fingerprint });
const pending = await call("resume_workspace", { workspaceId }, "next");
const resumed = { workspaceKey: pending.workspaceKey };
await call("workspace", resumed, "next", true);
const approve = async (key) =>
  fetch(new URL("/api/approve", url), {
    method: "POST",
    headers: { Origin: url.origin, "Content-Type": "application/json" },
    body: JSON.stringify(
      await signApproval(key, workspaceId, pending.approvalCode),
    ),
  });
assert.equal((await approve(await generatePairing())).status, 403);
assert.equal((await approve(pair)).status, 200);
assert.equal((await approve(pair)).status, 403);
await call("workspace", resumed, "next");
await call("workspace", resumed, "wrong", true);
await call("pair_browser", { ...resumed, fingerprint }, "next", true);
const file = { workspaceKey, name: "test.svg" };
const svg = process.env.TEST_ARTWORK
  ? fs
      .readFileSync(process.env.TEST_ARTWORK, "utf8")
      .replace(/<g id="CutContour">[^]*$/, "</svg>")
  : '<svg viewBox="0 0 200 400"><g id="Artwork"><rect x="10" y="10" width="140" height="350" fill="#dd9900"/><circle cx="85" cy="80" r="80" fill="#55ccff"/></g></svg>';
const { draft } = await call("publish_draft", {
  ...file,
  revision: 0,
  svg,
  size: 128,
});
assert.equal((await call("workspace", resumed, "next")).files[0].draft, draft);
await call("commit_draft", { ...file, draft, revision: 0 });
const options = {
  ...file,
  action: "create_offset_path",
  revision: 1,
  selector: "#Artwork",
  boundary: "outer_silhouette",
  offset: 0.0625,
  units: "in",
  join: "round",
  ignoreInteriorHoles: true,
  finalHeight: 1.5,
  includeOffsetInFinalSize: true,
  nicks: {
    width: 0.02,
    spacing: 3,
    placement: "avoid_corners",
    distribution: "maximum_spacing",
  },
  output: { layer: "CutContour", stroke: "#FF00FF", fill: "none" },
  dryRun: true,
};
const preview = await call("create_offset_path", options);
assert.equal(preview.revision, 1);
assert.ok(preview.png && Math.abs(preview.dimensions.height - 1.5) < 1e-6);
assert.ok(preview.nicks[0].actualSpacing.every((d) => d <= 3));
assert.ok(
  Math.abs(
    preview.perimeter -
      preview.nicks[0].cutLength -
      preview.nicks[0].locations.length * 0.02,
  ) < 1e-6,
);
const saved = await call("create_offset_path", { ...options, dryRun: false });
assert.equal(saved.revision, 2);
assert.equal(saved.png, preview.png);
const measure = await call("measure_geometry", {
  ...file,
  selector: "#CutContour",
});
assert.ok(Math.abs(measure.perimeter - preview.nicks[0].cutLength) < 1e-6);
console.log(
  "Recovery and contour verified",
  JSON.stringify({
    height: preview.dimensions.height,
    perimeter: preview.perimeter,
    nicks: preview.nicks[0].locations.length,
    spacing: preview.nicks[0].actualSpacing,
    cut: measure.perimeter,
  }),
);
if (process.env.TEST_OUTPUT)
  fs.writeFileSync(
    process.env.TEST_OUTPUT + "/preview.png",
    Buffer.from(saved.png, "base64"),
  );
for (const [format, magic] of Object.entries({
  svg: "<svg",
  optimized_svg: "<svg",
  png: "\x89PNG",
  webp: "RIFF",
  pdf: "%PDF",
  eps: "%!PS",
  layers_zip: "PK",
  symbol: "<svg",
  dxf: "0\r\nSECTION",
})) {
  const r = await call("export_artwork", {
    ...file,
    format,
    size: 256,
    selector: "#CutContour",
  });
  const bytes = Buffer.from(r.base64, "base64");
  assert.ok(bytes.toString("latin1").startsWith(magic), format);
  if (process.env.TEST_OUTPUT)
    fs.writeFileSync(
      process.env.TEST_OUTPUT +
        "/" +
        format +
        "." +
        r.filename.split(".").at(-1),
      bytes,
    );
}
await call("pair_browser", { workspaceKey });
await call("workspace", resumed, "next", true);
console.log("All nine export variants and revocation passed");
await client.close();
