const encode = (text) => new TextEncoder().encode(text);
const hex = (bytes) =>
  Array.from(new Uint8Array(bytes), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");

export const curve = { name: "ECDSA", namedCurve: "P-256" };
export const algorithm = { name: "ECDSA", hash: "SHA-256" };
export const approvalMessage = (workspaceId, challenge) =>
  encode(JSON.stringify(["svg-mcp:approve:v2", workspaceId, challenge]));

export async function fingerprint(publicKey) {
  return hex(
    await crypto.subtle.digest(
      "SHA-256",
      encode("svg-mcp:pair:v2:" + publicKey),
    ),
  );
}

export async function generatePairing() {
  const pair = await crypto.subtle.generateKey(curve, false, [
    "sign",
    "verify",
  ]);
  const publicKey = hex(await crypto.subtle.exportKey("raw", pair.publicKey));
  return { publicKey, privateKey: pair.privateKey };
}

export async function signApproval(pair, workspaceId, challenge) {
  const signature = await crypto.subtle.sign(
    algorithm,
    pair.privateKey,
    approvalMessage(workspaceId, challenge),
  );
  return {
    workspaceId,
    challenge,
    publicKey: pair.publicKey,
    signature: hex(signature),
  };
}

// Generate outside the transaction. A read/write transaction serializes two
// tabs opening the same workspace and returns only the key that was committed.
export async function openPairing(workspaceId) {
  const candidate = await generatePairing();
  const db = await new Promise((resolve, reject) => {
    const req = indexedDB.open("svg-mcp-pairing", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("keys");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("keys", "readwrite");
      const store = tx.objectStore("keys");
      const req = store.get(workspaceId);
      req.onsuccess = () => {
        if (!req.result) store.add(candidate, workspaceId);
      };
      tx.oncomplete = () => resolve(req.result ?? candidate);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export async function approvePairing(pair, workspaceId, challenge) {
  const proof = await signApproval(pair, workspaceId, challenge);
  // Only the old browser has this preimage. Retire it after the server
  // atomically replaces the old fingerprint and grants the signed request.
  const legacyKey = "pair-" + workspaceId;
  const legacy = localStorage.getItem(legacyKey);
  if (legacy && /^[a-f0-9]{64}$/.test(legacy)) proof.legacy = legacy;
  const response = await fetch("/api/approve", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(proof),
    redirect: "error",
  });
  const result = await response.json();
  if (!response.ok || result.approved !== true)
    throw Error(result.error || "Approval failed.");
  if (legacy) localStorage.removeItem(legacyKey);
}
