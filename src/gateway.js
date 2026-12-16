import {
  origin,
  metadata,
  protectedResource,
  cookies,
  cookie,
  challenge,
  unique,
} from "./auth.js";
import { allowed, compile, day } from "./limits.js";
import { newKey } from "./access.js";
export const control = (env) => env.CONTROL.getByName("fairway-svg");
const json = (obj, status = 200, headers = {}) =>
  Response.json(obj, { status, headers });
const fail = (error, status = 403, headers) => json({ error }, status, headers);
export const unauthorized = () =>
  fail("invalid_token", 401, { "WWW-Authenticate": challenge });
let cache;
async function connector(ip, db) {
  if (!cache || cache.expires <= Date.now()) {
    const feed = await db.feed();
    cache = {
      ranges: compile(feed?.list || []),
      expires: Math.min((feed?.at || Date.now()) + 7 * day, Date.now() + 60000),
    };
  }
  return cache.ranges.length ? allowed(ip, cache.ranges) : null;
}
async function readSmall(req) {
  const parts = [];
  let size = 0;
  for await (const part of req.body || []) {
    size += part.byteLength;
    if (size > 32768) throw Error("Too large");
    parts.push(part);
  }
  return Buffer.concat(parts).toString();
}
export async function gateway(req, env, ctx, route) {
  const u = new URL(req.url),
    p = u.pathname,
    method = req.method;
  if (u.origin !== origin) return fail("Invalid host");
  if (
    [
      "/.well-known/oauth-protected-resource",
      "/.well-known/oauth-protected-resource/mcp",
    ].includes(p)
  )
    return json(protectedResource);
  if (p === "/.well-known/oauth-authorization-server") return json(metadata);
  const mcp = p === "/mcp",
    api = p.startsWith("/api/"),
    review = p === "/review" || p === "/review/";
  const page = p === "/admin" || p === "/authorize";
  const action = p.startsWith("/owner/") ? p.slice(7) : null;
  const oauth = p === "/token" || p === "/register";
  if (!mcp && !api && !page && !action && !oauth && !review)
    return route(req, env);
  const db = control(env),
    ip = req.headers.get("CF-Connecting-IP");
  const reject = (reason, response) => {
    ctx.waitUntil(db.rejected(reason));
    return response;
  };
  const rate = async (binding, key) =>
    (await binding.limit({ key: "svg-mcp:" + key })).success;
  if (!ip) return fail("Missing network identity");
  if (
    !(await rate(
      env.LIMIT,
      (mcp ? "mcp:" : api ? "review:" : "login:") + ip,
    )) ||
    ((mcp || action || oauth) &&
      !(await rate(env.BURST, (mcp ? "mcp:" : "login:") + ip)))
  ) {
    if (await rate(env.REPORT, ip))
      ctx.waitUntil(db.rejected("edge throttling (sampled)"));
    return fail("Too many requests", 429, { "Retry-After": "60" });
  }
  if (mcp) {
    const trusted = await connector(ip, db);
    if (trusted === null)
      return fail("Connector list unavailable", 503, { "Retry-After": "3600" });
    if (!trusted) {
      if (await rate(env.REPORT, "network:" + ip))
        ctx.waitUntil(db.rejected("network (sampled)"));
      return fail("Connector access only");
    }
    if (method !== "POST") return fail("POST required", 405, { Allow: "POST" });
    const header = req.headers.get("Authorization");
    if (header) {
      const token = /^Bearer ([a-zA-Z0-9_-]{43})$/i.exec(header)?.[1];
      if (!token || !(await db.access(token)))
        return reject("OAuth", unauthorized());
    }
    return route(req, env);
  }
  if (page) {
    const response = await env.ASSETS.fetch(origin + "/owner");
    const result = new Response(response.body, response);
    if (!cookies(req).bootstrap)
      result.headers.append(
        "Set-Cookie",
        cookie("svg-enroll", newKey().slice(3), 86400),
      );
    return result;
  }
  if (api || review) {
    const c = cookies(req);
    if (!c.browser || !(await db.browser(c)))
      return review
        ? Response.redirect(origin + "/admin?review=1", 302)
        : reject("browser", fail("Owner login required", 401));
    return route(req, env);
  }
  if (method !== "POST") return fail("POST required", 405, { Allow: "POST" });
  if (action && req.headers.get("Origin") !== origin)
    return fail("Same origin required");
  const type = req.headers.get("content-type")?.split(";")[0].trim();
  if (
    type !==
    (p === "/token" ? "application/x-www-form-urlencoded" : "application/json")
  )
    return fail("Invalid content type", 415);
  let data;
  try {
    const content = await readSmall(req);
    data =
      p === "/token"
        ? unique(new URLSearchParams(content))
        : JSON.parse(content);
  } catch {
    return fail("invalid_request", 400);
  }
  if (
    action &&
    ![
      "status",
      "options",
      "verify",
      "logout",
      "consent",
      "pause",
      "revoke",
      "summary",
    ].includes(action)
  )
    return fail("Unknown action", 404);
  const result = await db.auth(action || p.slice(1), data, cookies(req));
  if (!result)
    return reject(
      oauth ? "OAuth" : "owner",
      oauth
        ? fail(
            p === "/token" ? "invalid_grant" : "invalid_client_metadata",
            400,
          )
        : fail("Access denied"),
    );
  const headers = {};
  if (result.cookie) {
    headers["Set-Cookie"] = result.cookie;
    delete result.cookie;
  }
  if (action === "logout" || action === "revoke")
    headers["Set-Cookie"] = cookie("svg-login", "", 0);
  return json(result, p === "/register" ? 201 : 200, headers);
}
