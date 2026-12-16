// Run against a local Worker. Uses one isolated disposable project.
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { decode, encode } from "fast-png";
const client = new Client({ name: "quality-check", version: "1" });
await client.connect(
  new StreamableHTTPClientTransport(
    new URL(process.argv[2] ?? "http://127.0.0.1:8787/mcp"),
  ),
);
try {
  const run = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args });
    if (result.isError)
      throw Error(name + " " + result.content[0].text.slice(0, 160));
    return {
      ...JSON.parse(result.content[0].text),
      image: result.content[1]?.data,
    };
  };
  const { workspaceKey } = await run("create_workspace");
  const file = { workspaceKey, name: "proof.svg" };
  await run("create", {
    ...file,
    svg: '<svg viewBox="0 0 200 100"><defs><linearGradient id="g"><stop stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient></defs><path fill="url(#g)" d="M0 0H100V100H0Z"/><text x="120" y="60" opacity=".5" font-weight="700">Hi</text></svg>',
  });
  const proof = await run("render_high_resolution", { ...file, size: 4096 });
  const decoded = decode(Buffer.from(proof.image, "base64"));
  assert.equal(decoded.width, 4096);
  assert.equal(decoded.height, 2048);
  assert.equal(decoded.data.at(-1), 0);
  assert(decoded.data[0] > 240);
  const big = await run("render_high_resolution", {
    ...file,
    size: 8192,
    tile: [0, 0, 128, 128],
  });
  assert.deepEqual(big.canvas, [8192, 4096]);
  assert.equal((await run("list_fonts", file)).available.length, 12);
  const match = await run("detect_primitives", file);
  assert.equal(match.found[0].kind, "rect");
  await run("transaction", {
    ...file,
    revision: 1,
    operations: [{ action: "reconstruct_shapes" }, { action: "outline_text" }],
    dryRun: false,
  });
  assert.doesNotMatch((await run("read_svg", file)).svg, /<text/);
  const data = new Uint8Array(64 * 64 * 4);
  for (let i = 0; i < 64 * 64; i++)
    if (i % 64 > 18 && i % 64 < 26) data[i * 4 + 3] = 255;
  const base64 = Buffer.from(encode({ data, width: 64, height: 64 })).toString(
    "base64",
  );
  const trace = { workspaceKey, name: "ink.svg" };
  await run("trace_centerline", { ...trace, base64 });
  await run("trace_outline", { ...trace, base64, dryRun: false });
  assert((await run("evaluate_trace", { ...trace, size: 64 })).passed);
  assert(
    (
      await run("validate_rendering", {
        ...trace,
        renderer: "fixture",
        size: 64,
        referenceBase64: base64,
      })
    ).passed,
  );
  console.log(
    "4096px proof, 8192px tile, shapes, outlines, ink and quality checks passed",
  );
} finally {
  await client.close();
}
