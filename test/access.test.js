import { test } from "node:test";
import assert from "node:assert/strict";
import { credential, newKey, project, catalog, hash } from "../src/access.js";
test("discovery has no shared project and preserves bearer tool inputs", () => {
  const listed = catalog(false);
  for (const t of listed) {
    assert.equal(t._meta.securitySchemes[0].type, "noauth");
    if (!["create_workspace", "resume_workspace", "validate"].includes(t.name))
      assert(t.inputSchema.required.includes("workspaceKey"));
  }
  assert(!JSON.stringify(catalog(true)).includes("workspaceKey"));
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
test("only absent MCP credentials enable anonymous setup", () => {
  const view = "Bearer view_" + "a".repeat(64);
  assert.equal(credential(view, false).kind, "view");
  assert.equal(credential(view, true), null);
  assert.equal(credential(null, true).kind, "anonymous");
  assert.equal(credential(null, false), null);
  for (const h of ["", "Bearer ", "Basic bad"])
    assert.equal(credential(h, true), null);
});
