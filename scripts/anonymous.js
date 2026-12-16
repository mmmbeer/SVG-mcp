import Ajv from "ajv/dist/2020.js";
import { checkTools } from "../public/check-tools.js";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const url = new URL(process.argv[2] || "http://127.0.0.1:8787/mcp");
async function connect() {
  const c = new Client({ name: "anonymous-check", version: "1" });
  await c.connect(new StreamableHTTPClientTransport(url));
  return c;
}
const [a, b] = await Promise.all([connect(), connect()]);
async function call(client, name, args = {}, meta, fail = false) {
  const res = await client.callTool({ name, arguments: args, _meta: meta });
  if (fail) {
    assert(res.isError, "Expected rejection " + name);
    return;
  }
  if (res.isError) throw new Error(name + ": " + res.content[0].text);
  return { ...JSON.parse(res.content[0].text), image: res.content[1]?.data };
}
const { tools } = await a.listTools();
checkTools(tools);
const validator = new Ajv({ strict: true });
for (const t of tools) validator.compile(t.inputSchema);
assert(tools.find((t) => t.name === "create_workspace"));
assert(tools.every((t) => t._meta?.securitySchemes?.[0]?.type === "noauth"));
console.log("No-auth discovery passed:", tools.length, "tools");
const meta = {
  "openai/subject": "test-subject",
  "openai/session": "test-chat",
};
const { workspaceKey: first, reviewUrl } = await call(
  a,
  "create_workspace",
  {},
  meta,
);
assert(
  reviewUrl.includes("/review#review=view_") && !reviewUrl.includes(first),
);
assert.equal(
  (await fetch(new URL(new URL(reviewUrl).pathname, url))).status,
  200,
);
const reviewHeaders = {
  Authorization: "Bearer " + new URL(reviewUrl).hash.split("=")[1],
};
const reviewGet = async (path) =>
  fetch(new URL("/api/" + path, url), { headers: reviewHeaders });
assert.equal((await (await reviewGet("state")).json()).files.length, 0);
const second = (await call(b, "create_workspace")).workspaceKey;
const third = (await call(a, "create_workspace", {}, meta)).workspaceKey;
assert(first && second && third && first !== second && first !== third);
const name = "private.svg";
const file = { name, workspaceKey: first };
await call(a, "create", { ...file, width: 121, height: 101 }, meta);
await call(b, "create", { name, workspaceKey: second, width: 77, height: 88 });
const trial = {
  ...file,
  revision: 1,
  size: 64,
  operations: [
    {
      action: "append",
      selector: "svg",
      tag: "rect",
      attributes: { width: 35, height: 32, fill: "red" },
    },
  ],
};
await call(a, "preview_edit", { ...trial, showInReview: false }, meta);
assert.equal(
  (await (await reviewGet("history?name=" + name)).json()).drafts.length,
  0,
);
const { draft } = await call(
  a,
  "preview_edit",
  { ...trial, note: "First draft" },
  meta,
);
assert(draft > 0);
assert.match(
  await (await reviewGet("draft?name=" + name + "&id=" + draft)).text(),
  /rect/,
);
assert.equal((await (await reviewGet("state")).json()).files[0].draft, draft);
assert.equal(
  (await (await reviewGet("history?name=" + name)).json()).history.length,
  1,
);
assert.equal(
  (await fetch(new URL("/api/draft?name=" + name + "&id=" + draft, url)))
    .status,
  401,
);
await call(a, "progress", { workspaceKey: first, note: "Private event" }, meta);
await call(
  a,
  "edit",
  {
    ...file,
    revision: 1,
    dryRun: false,
    operations: [
      {
        action: "append",
        selector: "svg",
        tag: "circle",
        attributes: { cx: 20, cy: 20, r: 18 },
      },
    ],
  },
  meta,
);
assert((await call(a, "render", { ...file, size: 64 }, meta)).image);
assert.match((await call(a, "read_svg", file, meta)).svg, /width="121"/);
assert.match(
  (await call(b, "read_svg", { name, workspaceKey: second })).svg,
  /width="77"/,
);
assert.equal(
  (await call(b, "history", { name, workspaceKey: second })).revisions.length,
  1,
);
assert.equal(
  (await call(a, "workspace", { workspaceKey: third }, meta)).files.length,
  0,
);
assert(
  !(await call(b, "workspace", { workspaceKey: second })).events.some(
    (e) => e.note === "Private event",
  ),
);
await call(b, "read_svg", file, undefined, true);
await call(b, "read_svg", file, { ...meta, "openai/session": "other" }, true);
await call(b, "read_svg", file, { ...meta, "openai/subject": "other" }, true);
await call(
  b,
  "replace_svg",
  { ...file, revision: 2, svg: "<svg/>" },
  undefined,
  true,
);
await call(b, "create_workspace", { workspaceKey: second }, undefined, true);
await call(
  b,
  "workspace",
  { workspaceKey: "ws_" + "A".repeat(43) },
  undefined,
  true,
);
for (const tool of [
  "workspace",
  "review_link",
  "read_svg",
  "create",
  "export_batch",
]) {
  await call(
    a,
    tool,
    tool === "workspace" || tool === "review_link"
      ? {}
      : tool === "export_batch"
        ? { names: [name] }
        : { name },
    meta,
    true,
  );
}
assert.equal(
  (await call(a, "workspace", { workspaceKey: first }, meta)).files[0].revision,
  2,
);
await call(a, "progress", { workspaceKey: first, note: first }, meta, true);
const link = (await call(a, "review_link", { workspaceKey: first }, meta)).url;
assert(!link.includes(first));
assert.equal(link, reviewUrl);
const token = new URL(link).hash.split("=")[1];
await call(b, "workspace", { workspaceKey: token }, undefined, true);
const headers = { Authorization: "Bearer " + token };
const state = await (
  await fetch(new URL("/api/state", url), { headers })
).json();
assert.equal(state.files[0].revision, 2);
assert.equal(state.files[0].draft, null);
assert.equal(state.events.find((e) => e.note === "Private event").draft, draft);
assert.equal(state.events.find((e) => e.note === "Private event").revision, 1);
console.log(
  "Early review URL, temporary previews, progression and commit passed",
);
assert.equal((await fetch(url, { method: "POST", headers })).status, 401);
for (const path of ["state", "svg", "zip", "original", "history"])
  assert.equal((await fetch(new URL("/api/" + path, url))).status, 401);
await Promise.all([a.close(), b.close()]);
console.log(
  "Independent projects, same filename, history, events, chat scope, review privileges and API denial passed",
);
