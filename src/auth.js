import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { hash, newKey } from "./access.js";
import { day } from "./limits.js";
export const origin = "https://svg.fairway3games.com";
const resource = origin + "/mcp",
  rpID = new URL(origin).hostname;
const client = "https://chatgpt.com/oauth/client.json",
  callback = "https://chatgpt.com/connector_platform_oauth_redirect";
export const scope = "svg";
export const metadata = {
  issuer: origin,
  authorization_endpoint: origin + "/authorize",
  token_endpoint: origin + "/token",
  registration_endpoint: origin + "/register",
  scopes_supported: [scope, "offline_access"],
  response_types_supported: ["code"],
  grant_types_supported: ["authorization_code", "refresh_token"],
  code_challenge_methods_supported: ["S256"],
  token_endpoint_auth_methods_supported: ["none"],
  authorization_response_iss_parameter_supported: true,
  client_id_metadata_document_supported: true,
};
export const protectedResource = {
  resource,
  authorization_servers: [origin],
  scopes_supported: [scope],
  bearer_methods_supported: ["header"],
};
export const challenge =
  'Bearer resource_metadata="' +
  origin +
  '/.well-known/oauth-protected-resource/mcp", scope="svg"';
const random = () => newKey().slice(3);
export const cookie = (name, value, seconds) =>
  "__Host-" +
  name +
  "=" +
  value +
  "; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=" +
  seconds;
export function cookies(req) {
  const entries = (req.headers.get("Cookie") || "").split(/; */);
  const get = (name) =>
    entries.find((e) => e.startsWith("__Host-" + name + "="))?.split("=")[1] ||
    "";
  return { bootstrap: get("svg-enroll"), browser: get("svg-login") };
}
export const digest = async (value) =>
  Buffer.from(await hash(value), "hex").toString("base64url");
export function unique(params) {
  const obj = Object.fromEntries(params);
  if (params.size !== Object.keys(obj).length)
    throw Error("Repeated parameter");
  return obj;
}
function check(condition) {
  if (!condition) throw Error("Access denied");
}
export function authorize(db, q) {
  const redirect =
    q.client_id === client ? callback : db.get("client:" + q.client_id);
  check(
    redirect &&
      q.redirect_uri === redirect &&
      q.response_type === "code" &&
      q.code_challenge_method === "S256" &&
      /^[a-zA-Z0-9_-]{43}$/.test(q.code_challenge || "") &&
      q.state &&
      q.state.length <= 2048 &&
      (q.resource === undefined || q.resource === resource),
  );
  const scopes = (q.scope ?? scope).trim().split(/ +/);
  check(
    scopes.includes(scope) &&
      scopes.every((s) => [scope, "offline_access"].includes(s)),
  );
  return {
    client_id: q.client_id,
    redirect_uri: redirect,
    challenge: q.code_challenge,
    scope: scopes.join(" "),
  };
}
export function register(db, q) {
  const redirect = q.redirect_uris?.[0];
  check(
    Array.isArray(q.redirect_uris) &&
      q.redirect_uris.length === 1 &&
      (redirect === callback ||
        /^https:\/\/chatgpt\.com\/connector\/oauth\/[a-zA-Z0-9_-]{1,160}$/.test(
          redirect,
        )) &&
      (!q.token_endpoint_auth_method ||
        q.token_endpoint_auth_method === "none"),
  );
  const client_id = "dcr_" + random();
  db.put("client:" + client_id, redirect, 90 * day);
  return {
    client_id,
    redirect_uris: [redirect],
    token_endpoint_auth_method: "none",
    grant_types: metadata.grant_types_supported,
    response_types: ["code"],
  };
}
export async function consent(db, params) {
  const q = unique(new URLSearchParams(params)),
    grant = authorize(db, q),
    code = random();
  const key = "code:" + (await hash(code));
  db.put(key, { ...grant, family: random() }, 60000);
  const redirect = new URL(grant.redirect_uri);
  redirect.search = new URLSearchParams({ code, state: q.state, iss: origin });
  return { redirect: redirect.href };
}
export async function exchange(db, q) {
  check(!q.resource || q.resource === resource);
  const first = q.grant_type === "authorization_code";
  check(first || q.grant_type === "refresh_token");
  const secret = first ? q.code : q.refresh_token;
  check(typeof secret === "string" && /^[a-zA-Z0-9_-]{43}$/.test(secret));
  const key = (first ? "code:" : "refresh:") + (await hash(secret));
  const access_token = random(),
    refresh_token = random();
  const [a, r, proof] = await Promise.all([
    hash(access_token),
    hash(refresh_token),
    digest(q.code_verifier || ""),
  ]);
  // The caller runs the following synchronous section in one Durable Object.
  const grant = db.get(key);
  if (!grant && !first) {
    const family = db.get("used:" + key);
    if (family) db.put("revoked:" + family, true, 31 * day);
  }
  check(
    grant &&
      grant.client_id === q.client_id &&
      !db.get("revoked:" + grant.family),
  );
  if (first)
    check(
      q.redirect_uri === grant.redirect_uri &&
        /^[A-Za-z0-9._~-]{43,128}$/.test(q.code_verifier || "") &&
        proof === grant.challenge,
    );
  else check(!q.scope || q.scope === grant.scope);
  db.del(key);
  if (!first) db.put("used:" + key, grant.family, 30 * day);
  db.put("access:" + a, grant.family, 3600000);
  db.put("refresh:" + r, grant, 30 * day);
  return {
    access_token,
    refresh_token,
    token_type: "Bearer",
    expires_in: 3600,
    scope: grant.scope,
  };
}
export async function validToken(db, token) {
  const family = db.get("access:" + (await hash(token)));
  return !!family && !db.get("revoked:" + family);
}
export async function owner(db, action, data, { bootstrap, browser }, pin) {
  const enrolled = db.get("owner");
  const fingerprint = bootstrap ? await hash(bootstrap) : null;
  const ready = !!fingerprint && fingerprint === pin && !enrolled;
  const session = "session:" + (await hash(browser));
  const logged = !!browser && !!db.get(session);
  if (action === "status")
    return {
      logged,
      ready,
      enrolled: !!enrolled,
      fingerprint: enrolled ? undefined : fingerprint,
    };
  if (action === "logout") {
    db.del(session);
    return { ok: true };
  }
  if (action === "options") {
    check(enrolled || ready);
    const options = enrolled
      ? await generateAuthenticationOptions({
          rpID,
          userVerification: "required",
          allowCredentials: [{ id: enrolled.id }],
        })
      : await generateRegistrationOptions({
          rpID,
          rpName: "Fairway SVG",
          userName: "Owner",
          supportedAlgorithmIDs: [-7, -257],
          authenticatorSelection: {
            residentKey: "required",
            userVerification: "required",
          },
        });
    const id = random();
    db.put(
      "challenge:" + id,
      { challenge: options.challenge, register: !enrolled, fingerprint },
      180000,
    );
    return { options, id, register: !enrolled };
  }
  if (action === "verify") {
    const key = "challenge:" + data.id,
      entry = db.get(key);
    check(entry && entry.register === !enrolled);
    db.del(key);
    const config = {
      expectedChallenge: entry.challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserVerification: true,
      response: data.response,
    };
    if (!enrolled) {
      check(ready && entry.fingerprint === fingerprint);
      const { verified, registrationInfo } =
        await verifyRegistrationResponse(config);
      check(verified && registrationInfo && !db.get("owner"));
      const c = registrationInfo.credential;
      db.put("owner", {
        id: c.id,
        publicKey: Buffer.from(c.publicKey).toString("base64url"),
        counter: c.counter,
      });
    } else {
      check(enrolled.id === data.response.id);
      const { verified, authenticationInfo } =
        await verifyAuthenticationResponse({
          ...config,
          credential: {
            ...enrolled,
            publicKey: Buffer.from(enrolled.publicKey, "base64url"),
          },
        });
      check(verified && db.get("owner")?.counter === enrolled.counter);
      db.put("owner", { ...enrolled, counter: authenticationInfo.newCounter });
    }
    const value = random();
    db.put("session:" + (await hash(value)), true, 8 * 3600000);
    return { ok: true, cookie: cookie("svg-login", value, 28800) };
  }
  check(logged);
  if (action === "consent") return consent(db, data.query);
  if (action === "pause") {
    check(typeof data.paused === "boolean");
    db.put("paused", data.paused);
    return { ok: true };
  }
  if (action === "revoke") {
    db.revoke();
    return { ok: true };
  }
  if (action === "summary") return db.summary();
  throw Error("Invalid action");
}
