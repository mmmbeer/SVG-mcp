import { test } from "node:test";
import assert from "node:assert/strict";
import {
  containsCredential,
  credential,
  newKey,
  project,
  catalog,
  hash,
} from "../src/access.js";
test("discovery has no shared project and preserves bearer tool inputs", () => {
  const listed = catalog(false);
  for (const t of listed) {
    assert.equal(t._meta.securitySchemes[0].type, "oauth2");
    if (!["create_workspace", "resume_workspace", "validate"].includes(t.name))
      assert(t.inputSchema.required.includes("workspaceKey"));
  }
  assert(!JSON.stringify(catalog(true)).includes("workspaceKey"));
  for (const name of ["workspace", "history", "inspect"]) {
    const { inputSchema } = listed.find((t) => t.name === name);
    assert(!inputSchema.required.includes("limit"));
    assert(!inputSchema.required.includes("eventLimit"));
  }
});
test("client hints cannot substitute for project keys", async () => {
  const key = newKey(),
    meta = { "openai/session": "one" };
  const id = await project(key, meta);
  assert.equal(id, await project(key, meta));
  assert.notEqual(id, await project(key));
  assert.notEqual(id, await project(newKey(), meta));
  assert.notEqual(id, await hash(key));
  for (const k of [undefined, "", {}, "view_" + id, "svg_" + id])
    await assert.rejects(project(k, meta));
});
test("workspace credentials cannot authorize MCP", () => {
  const view = "Bearer view_" + "a".repeat(64);
  assert.equal(credential(view, false).kind, "view");
  assert.equal(credential(view, true), null);
  assert.equal(credential(null, true), null);
  assert.equal(credential(null, false), null);
  for (const h of ["", "Bearer ", "Basic bad"])
    assert.equal(credential(h, true), null);
});

test("credential checks cover nested keys, strings and arrays", () => {
  const key = "ws_" + "a".repeat(43),
    other = "rs_" + "b".repeat(64) + "_1234567890123_" + "c".repeat(43);
  assert.ok(
    containsCredential({ files: [{ svg: "<svg>" + key + "</svg>" }] }, key),
  );
  assert.ok(
    containsCredential(
      { operations: [{ attributes: { [other]: "value" } }] },
      key,
    ),
  );
  assert.equal(
    containsCredential(
      { name: "file.svg", values: [null, false, 5, "safe"] },
      key,
    ),
    false,
  );
});
