import { test } from "node:test";
import assert from "node:assert/strict";
import { hash, verifyApproval, grantApproval } from "../src/access.js";
import {
  generatePairing,
  signApproval,
  fingerprint,
  approvePairing,
} from "../public/pairing.js";

const workspaceId = "view_" + "a".repeat(64);
const now = Date.now();
const code = (c) => now + "-" + c.repeat(32);
const enroll = async (pair) => ({
  fingerprint: await fingerprint(pair.publicKey),
  grants: [],
});

test("the browser can sign but cannot export its private pairing key", async () => {
  const pair = await generatePairing();
  assert.equal(pair.privateKey.extractable, false);
  await assert.rejects(crypto.subtle.exportKey("jwk", pair.privateKey));
  const stored = structuredClone(pair);
  const proof = await signApproval(stored, workspaceId, code("a"));
  assert.deepEqual(Object.keys(proof).sort(), [
    "challenge",
    "publicKey",
    "signature",
    "workspaceId",
  ]);
  const checked = await verifyApproval(proof);
  const state = await enroll(pair);
  const granted = grantApproval(state, checked, now);
  assert.equal(granted.grants[0].challenge, proof.challenge);
  assert.throws(() => grantApproval(granted, checked, now), /Already approved/);
  assert.throws(() => grantApproval(state, checked, now + 600001), /expired/);
  assert.throws(() => grantApproval(state, checked, now - 1), /expired/);
});

test("signature binds the browser, workspace and exact approval code", async () => {
  const pair = await generatePairing(),
    other = await generatePairing();
  const proof = await signApproval(pair, workspaceId, code("a"));
  for (const change of [
    { workspaceId: "view_" + "b".repeat(64) },
    { challenge: code("b") },
    { publicKey: other.publicKey },
    { signature: "00".repeat(64) },
    { signature: "bad" },
    { legacy: [] },
  ]) {
    await assert.rejects(verifyApproval({ ...proof, ...change }));
  }
  const checked = await verifyApproval(proof);
  const state = await enroll(other);
  assert.throws(() => grantApproval(state, checked), /Pair this browser/);
  assert.throws(
    () => grantApproval({ fingerprint: null, grants: [] }, checked),
    /Pair this browser/,
  );
  await assert.rejects(
    verifyApproval({
      workspaceId,
      challenge: code("a"),
      secret: "f".repeat(64),
    }),
  );
});

test("legacy enrollment upgrades once, preserves active sessions and rejects the retired secret", async () => {
  const legacy = "d".repeat(64);
  const state = {
    fingerprint: await hash(legacy),
    grants: [{ challenge: code("b"), expires: now + 1000 }],
  };
  const pair = await generatePairing();
  const proof = await signApproval(pair, workspaceId, code("a"));
  const verified = await verifyApproval({ ...proof, legacy });
  assert.throws(() => grantApproval(state, verified, now + 600001), /expired/);
  assert.equal(state.fingerprint, await hash(legacy));
  const updated = grantApproval(state, verified, now);
  assert.equal(updated.fingerprint, await fingerprint(pair.publicKey));
  assert.equal(updated.grants.length, 2);
  assert.ok(!JSON.stringify(updated).includes(legacy));
  const other = await verifyApproval({
    ...(await signApproval(await generatePairing(), workspaceId, code("c"))),
    legacy,
  });
  assert.throws(() => grantApproval(updated, other, now), /Pair this browser/);
  const next = await verifyApproval(
    await signApproval(pair, workspaceId, code("d")),
  );
  assert.equal(grantApproval(updated, next, now).grants.length, 3);
});

test("the browser removes only this workspace's legacy value after a confirmed upgrade", async (t) => {
  const existing = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const entries = new Map([
    ["pair-" + workspaceId, "b".repeat(64)],
    ["pair-other", "preserve"],
  ]);
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key) => entries.get(key),
      removeItem: (key) => entries.delete(key),
    },
  });
  t.after(() => {
    if (existing) Object.defineProperty(globalThis, "localStorage", existing);
    else delete globalThis.localStorage;
  });
  let ok = false;
  const bodies = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "/api/approve");
    bodies.push(JSON.parse(options.body));
    return Response.json({ approved: ok }, { status: ok ? 200 : 403 });
  });
  const pair = await generatePairing();
  await assert.rejects(approvePairing(pair, workspaceId, code("a")));
  assert.equal(entries.size, 2);
  ok = true;
  await approvePairing(pair, workspaceId, code("b"));
  assert.deepEqual([...entries], [["pair-other", "preserve"]]);
  await approvePairing(pair, workspaceId, code("c"));
  assert.equal(bodies[1].legacy, "b".repeat(64));
  assert.equal(bodies[2].legacy, undefined);
});
