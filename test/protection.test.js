import test from "node:test";
import assert from "node:assert/strict";
import {
  origin,
  consent,
  exchange,
  validToken,
  digest,
  register,
  owner,
  unique,
} from "../src/auth.js";
import {
  prefixes,
  compile,
  allowed,
  price,
  reserve,
  day,
  policy,
} from "../src/limits.js";
import { gateway } from "../src/gateway.js";
import { hash, catalog } from "../src/access.js";
function memory() {
  const m = new Map();
  return {
    get: (k) => structuredClone(m.get(k)),
    put: (k, v) => m.set(k, structuredClone(v)),
    del: (k) => m.delete(k),
  };
}
const verifier = "p".repeat(43);
const q = {
  client_id: "https://chatgpt.com/oauth/client.json",
  redirect_uri: "https://chatgpt.com/connector_platform_oauth_redirect",
  state: "abc",
  resource: origin + "/mcp",
  scope: "svg",
  response_type: "code",
  code_challenge_method: "S256",
  code_challenge: await digest(verifier),
};
test("OAuth client, exact redirect, resource, PKCE and scope are bound", async () => {
  const db = memory();
  for (const bad of [
    { redirect_uri: q.redirect_uri + "/extra" },
    { client_id: "bad" },
    { resource: "other" },
    { scope: "admin" },
    { state: "" },
    { code_challenge_method: "plain" },
  ])
    await assert.rejects(consent(db, new URLSearchParams({ ...q, ...bad })));
  assert.throws(() => register(db, { redirect_uris: ["https://example.org"] }));
  assert.throws(() => unique(new URLSearchParams("code=1&code=2")));
  const client = register(db, { redirect_uris: [q.redirect_uri] });
  assert(client.client_id);
  assert.equal(catalog(false).length, 77);
});
test("codes are single use, refresh rotates and replay invalidates that grant", async () => {
  const db = memory(),
    u = new URL((await consent(db, new URLSearchParams(q))).redirect);
  assert.equal(u.searchParams.get("iss"), origin);
  const params = {
    ...q,
    code: u.searchParams.get("code"),
    grant_type: "authorization_code",
    code_verifier: verifier,
  };
  for (const bad of [
    { code_verifier: "q".repeat(43) },
    { client_id: "other" },
    { redirect_uri: "other" },
    { resource: "other" },
  ])
    await assert.rejects(exchange(db, { ...params, ...bad }));
  const t = await exchange(db, params);
  assert(await validToken(db, t.access_token));
  await assert.rejects(exchange(db, params));
  const next = {
    grant_type: "refresh_token",
    client_id: q.client_id,
    refresh_token: t.refresh_token,
  };
  const rotated = await exchange(db, next);
  assert(await validToken(db, rotated.access_token));
  await assert.rejects(exchange(db, next));
  assert(!(await validToken(db, rotated.access_token)));
});
test("a browser cannot enroll without the dashboard pin or overwrite an enrolled owner", async () => {
  const db = memory(),
    c = { browser: "", bootstrap: "sample" },
    pin = await hash(c.bootstrap);
  for (const action of ["summary", "pause", "consent", "revoke", "options"])
    await assert.rejects(owner(db, action, {}, c, "bad"));
  assert((await owner(db, "status", {}, c, pin)).ready);
  db.put("owner", { id: "abc" });
  assert(!(await owner(db, "status", {}, c, pin)).ready);
  await assert.rejects(owner(db, "verify", { id: "expired" }, c, pin));
});
test("connector lists reject empty and overly broad updates and check both IP families", () => {
  assert.throws(() => prefixes({ prefixes: [] }));
  assert.throws(() =>
    prefixes({ prefixes: Array(12).fill({ ipv4Prefix: "8.0.0.0/8" }) }),
  );
  const ranges = compile(["8.8.8.0/24", "2606:4700::/32"]);
  assert(allowed("8.8.8.8", ranges));
  assert(allowed("2606:4700::1", ranges));
  assert(!allowed("8.8.7.1", ranges));
  assert(!allowed("invalid", ranges));
});
test("central budgets enforce quotas, UTC resets, pause and weighted calls", () => {
  const db = memory(),
    id = "a".repeat(64),
    now = 100 * day;
  assert.deepEqual(price("batch_edit", { files: [1, 2], operations: [1, 2] }), [
    "batch",
    12,
  ]);
  assert.deepEqual(price("render_high_resolution", { size: 8192 }), [
    "high",
    200,
  ]);
  for (let i = 0; i < 3; i++) assert(reserve(db, id, "create", 3, now).ok);
  assert.equal(reserve(db, id, "create", 3, now).reason, "create quota");
  assert.equal(reserve(db, id, "edit", 2000, now).reason, "workspace credits");
  assert(reserve(db, id, "edit", 2000, now + day).ok);
  assert.equal(
    reserve(db, "other", "edit", 1, now, policy({ SVG_MONTHLY_USD: 0.000001 }))
      .reason,
    "monthly estimate",
  );
  assert.equal(
    reserve(db, "other", "edit", 1, now, { daily: 9, workspace: 100 }).reason,
    "daily credits",
  );
  db.put("paused", true);
  assert.equal(reserve(db, id, "read", 1, now).reason, "paused");
});
test("host isolation, bearer enforcement, edge throttling and owner-only review", async () => {
  const db = {
    feed: () => ({ list: ["8.8.8.0/24"], at: Date.now() }),
    access: () => false,
    rejected: () => {},
    browser: () => false,
  };
  const yes = { limit: () => ({ success: true }) };
  const env = {
    CONTROL: { getByName: () => db },
    LIMIT: yes,
    BURST: yes,
    REPORT: yes,
  };
  const req = (path, headers = {}, host = origin) =>
    gateway(
      new Request(host + path, {
        method: "POST",
        headers: { "CF-Connecting-IP": "8.8.8.8", ...headers },
      }),
      env,
      { waitUntil() {} },
      () => {
        throw Error("Should not dispatch");
      },
    );
  assert.equal((await req("/mcp", {}, "https://other.example")).status, 403);
  assert.equal(
    (await req("/mcp", { "CF-Connecting-IP": "8.8.7.7" })).status,
    403,
  );
  assert.equal(
    (await req("/mcp", { Authorization: "Bearer svg_" + "a".repeat(64) }))
      .status,
    401,
  );
  assert.equal((await req("/api/state")).status, 401);
  assert.equal(
    (await req("/owner/pause", { Origin: "https://other.example" })).status,
    403,
  );
  env.LIMIT = { limit: () => ({ success: false }) };
  assert.equal((await req("/mcp")).status, 429);
});
test("connector retrieval uses Worker-compatible redirect handling and never follows redirects", async () => {
  const { fetchNetworks, source } = await import("../src/limits.js");
  const data = await fetchNetworks(source, async (url, init) => {
    assert.equal(url, source);
    assert.equal(init.redirect, "manual");
    return Response.json({ ok: true });
  });
  assert.equal((await data.json()).ok, true);
  await assert.rejects(
    fetchNetworks(source, async () => Response.redirect("https://example.org")),
  );
  await assert.rejects(
    fetchNetworks(source, async () => new Response("error", { status: 403 })),
  );
});
