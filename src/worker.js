import { gateway, control, unauthorized } from "./gateway.js";
import { price, budget as defaults, quotaError } from "./limits.js";
import { inlineLimit } from "./archive.js";
import { cacheArguments, ImageCache } from "./cache.js";
export { Control } from "./control.js";
import webpWasm from "@jsquash/webp/codec/enc/webp_enc.wasm";
import webpFactory from "@jsquash/webp/codec/enc/webp_enc.js";
import { initEmscriptenModule } from "@jsquash/webp/utils.js";
import { defaultOptions } from "@jsquash/webp/meta.js";
let webpModule;
import { DurableObject } from "cloudflare:workers";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import wasm from "@resvg/resvg-wasm/index_bg.wasm";
import font from "@expo-google-fonts/inter/400Regular/Inter_400Regular.ttf";
import bold from "@expo-google-fonts/inter/700Bold/Inter_700Bold.ttf";
import italic from "@expo-google-fonts/inter/400Regular_Italic/Inter_400Regular_Italic.ttf";
import boldItalic from "@expo-google-fonts/inter/700Bold_Italic/Inter_700Bold_Italic.ttf";
import Lora400Regular from "@expo-google-fonts/lora/400Regular/Lora_400Regular.ttf";
import Lora700Bold from "@expo-google-fonts/lora/700Bold/Lora_700Bold.ttf";
import Lora400Regular_Italic from "@expo-google-fonts/lora/400Regular_Italic/Lora_400Regular_Italic.ttf";
import Lora700Bold_Italic from "@expo-google-fonts/lora/700Bold_Italic/Lora_700Bold_Italic.ttf";
import RobotoMono400Regular from "@expo-google-fonts/roboto-mono/400Regular/RobotoMono_400Regular.ttf";
import RobotoMono700Bold from "@expo-google-fonts/roboto-mono/700Bold/RobotoMono_700Bold.ttf";
import RobotoMono400Regular_Italic from "@expo-google-fonts/roboto-mono/400Regular_Italic/RobotoMono_400Regular_Italic.ttf";
import RobotoMono700Bold_Italic from "@expo-google-fonts/roboto-mono/700Bold_Italic/RobotoMono_700Bold_Italic.ttf";
const faces = [
  font,
  bold,
  italic,
  boldItalic,
  Lora400Regular,
  Lora700Bold,
  Lora400Regular_Italic,
  Lora700Bold_Italic,
  RobotoMono400Regular,
  RobotoMono700Bold,
  RobotoMono400Regular_Italic,
  RobotoMono700Bold_Italic,
];
import { setup, render } from "./images.js";
import { Store } from "./workspace.js";
import { tools } from "./schemas.js";
import {
  catalog,
  containsCredential,
  instructions,
  credential,
  hash,
  newKey,
  project,
  session,
  approve,
} from "./access.js";
import { inspect } from "./svg.js";
const lifetime = 30 * 86400000;

const json = Response.json.bind(Response);
const failure = (message, status = 400) => json({ error: message }, { status });
const MAX = 6000000;
async function body(req) {
  if (Number(req.headers.get("Content-Length")) > MAX)
    throw Error("Request exceeds 6 MB");
  const parts = [];
  let n = 0;
  for await (const chunk of req.body || []) {
    n += chunk.length;
    if (n > MAX) throw Error("Request exceeds 6 MB");
    parts.push(chunk);
  }
  return JSON.parse(Buffer.concat(parts).toString());
}
function binary(data, type, name) {
  return new Response(data, {
    headers: {
      "Content-Type": type,
      "Content-Disposition": 'attachment; filename="' + name + '"',
    },
  });
}
export class Workspace extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
  }
  get store() {
    return (this.db ??= new Store(this.ctx.storage.sql));
  }
  images = new ImageCache();
  async alarm() {
    this.images.clear();
    await this.ctx.storage.deleteAll();
    this.db = undefined;
  }
  async begin() {
    await this.ctx.storage.setAlarm(Date.now() + lifetime);
    await this.ctx.storage.put("anonymous", true);
  }
  async allow(secret, challenge) {
    const fingerprint = await hash(secret);
    return this.ctx.storage.transaction(async (tx) => {
      const state = approve(await tx.get("recovery"), fingerprint, challenge);
      await tx.put("recovery", state);
      return true;
    });
  }
  async run(tool, args, link, anonymous, grant, requestID) {
    if (anonymous && !(await this.ctx.storage.get("anonymous")))
      return errorResult(
        "Workspace unavailable. Use the original workspaceKey in its original chat or create_workspace for a new project.",
      );
    try {
      if (grant) {
        const recovery = await this.ctx.storage.get("recovery");
        if (
          !recovery?.grants.some(
            (g) => g.challenge === grant && g.expires > Date.now(),
          )
        )
          return errorResult("Browser approval required or session expired");
      }
      if (tool === "pair_browser") {
        if (
          !anonymous ||
          grant ||
          Object.keys(args).some((k) => k !== "fingerprint") ||
          (args.fingerprint !== undefined &&
            (typeof args.fingerprint !== "string" ||
              !/^[0-9a-f]{64}$/.test(args.fingerprint)))
        )
          return errorResult(
            "Pair only from the original agent with an owner-provided fingerprint",
          );
        await this.ctx.storage.put("recovery", {
          fingerprint: args.fingerprint ?? null,
          grants: [],
        });
        return result({
          paired: !!args.fingerprint,
          resumedSessionsRevoked: true,
        });
      }
      const read = tools[tool].definition.annotations.readOnlyHint;
      const workspaceId = link.split("view_").pop();
      const writes = (output) =>
        !read && (output.draft || (!output.dryRun && tool !== "preview_edit"));
      const replay = !read && requestID != null;
      let key = replay
        ? await hash(JSON.stringify([tool, args, requestID]))
        : null;
      const sql = this.ctx.storage.sql;
      if (replay) {
        sql.exec(
          "CREATE TABLE IF NOT EXISTS recent_requests (id TEXT PRIMARY KEY, expires INTEGER NOT NULL)",
        );
      }
      const duplicate = () =>
        replay &&
        sql
          .exec(
            "SELECT id FROM recent_requests WHERE id=? AND expires>?",
            key,
            Date.now(),
          )
          .toArray().length;
      if (duplicate())
        return errorResult(
          "Duplicate request. Check workspace history before retrying.",
        );
      const store = this.store;
      let cache, documents;
      try {
        args = store.prepare(tools[tool].schema.parse(args));
        // Reject impossible batches before even looking up the target files.
        documents =
          tool === "batch_edit" && price(tool, args)[1] > defaults.workspace
            ? []
            : store.preflight(tool, args);
        cache = read && cacheArguments(store, tool, args);
      } catch (e) {
        const b = await control(this.env).spend(workspaceId, "read", 1);
        if (!b.ok) return errorResult(quotaError(b, "validation", {}));
        return toolError(e);
      }
      if (cache) key = await hash(JSON.stringify([tool, cache.args]));
      const hit = cache ? this.images.get(key) : null;
      const charge = hit ? ["read", 1] : price(tool, args, read, documents);
      const budget = await control(this.env).spend(workspaceId, ...charge);
      if (!budget.ok)
        return errorResult(quotaError(budget, tool, args, documents));
      if (hit && this.db === store && cache.current()) return hit;
      if (hit) return changedResult();
      if (
        (tool === "inspect" && (args.analysis || args.checks)) ||
        tools[tool].image ||
        ["render", "compare", "preview_edit", "edit", "batch_edit"].includes(
          tool,
        )
      )
        await setup(wasm, ...faces);
      if (tool === "export_artwork" && args.format === "webp") {
        const module = await (webpModule ??= initEmscriptenModule(
          webpFactory,
          webpWasm,
        ));
        this.store.encodeWebp = ({ data, width, height }, quality) =>
          module.encode(data, width, height, { ...defaultOptions, quality });
      }
      // No await between checking the revision snapshot and executing the tool.
      if (this.db !== store || (cache && !cache.current()))
        return changedResult();
      const { png, ...payload } = this.ctx.storage.transactionSync(() => {
        if (duplicate())
          throw Error("Duplicate request. Check workspace history.");
        const output = store.executeValidated(tool, args, link);
        if (output.png?.byteLength > inlineLimit)
          throw Error(
            "PNG exceeds 4.5 MB. Reduce size or select a smaller region.",
          );
        if (replay && writes(output)) {
          sql.exec("DELETE FROM recent_requests WHERE expires<=?", Date.now());
          sql.exec(
            "INSERT OR REPLACE INTO recent_requests VALUES (?,?)",
            key,
            Date.now() + 120000,
          );
        }
        if (this.ctx.storage.sql.databaseSize > 48000000)
          throw Error("Workspace storage limit reached");
        return output;
      });
      if (writes(payload))
        await this.ctx.storage.setAlarm(Date.now() + lifetime);
      const content = [{ type: "text", text: JSON.stringify(payload) }];
      if (png)
        content.push({
          type: "image",
          mimeType: "image/png",
          data: Buffer.from(png).toString("base64"),
        });
      if (cache)
        this.images.retain(
          key,
          { content },
          content.reduce((n, v) => n + Buffer.byteLength(v.text || v.data), 0),
        );
      return { content };
    } catch (e) {
      return toolError(e);
    }
  }
  async fetch(req) {
    const url = new URL(req.url),
      p = url.pathname,
      s = this.store;
    try {
      const name = url.searchParams.get("name"),
        rev = Number(url.searchParams.get("revision")) || undefined;
      if (p === "/api/state") {
        const since = url.searchParams.get("since");
        const state = s.changes(since === null ? null : Number(since));
        return state === null
          ? new Response(null, { status: 204 })
          : json(state);
      }
      if (p === "/api/draft")
        return binary(
          s.draft(name, Number(url.searchParams.get("id"))),
          "image/svg+xml",
          name,
        );
      if (p === "/api/history") {
        const limit = Number(url.searchParams.get("limit"));
        const before = Number(url.searchParams.get("before")) || undefined;
        // Preserve the unpaged endpoint for older review tabs.
        const { revisions: history, nextBefore } =
          Number.isSafeInteger(limit) && limit > 0
            ? s.historyPage(name, before, Math.min(limit, 100))
            : { revisions: s.history(name) };
        return json({
          history,
          nextBefore,
          drafts: s.drafts(name),
          source: !!s.originalOwner(name),
        });
      }
      if (p === "/api/proof") {
        await setup(wasm, ...faces);
        const revision = rev ?? s.metadata(name).revision;
        const key = "proof:" + name + ":" + revision;
        const png =
          this.images.get(key) ??
          render(s.get(name, revision), { size: 768 }).png;
        this.images.retain(key, png, png.byteLength);
        return binary(png, "image/png", "proof.png");
      }
      if (p === "/api/svg")
        return binary(s.get(name, rev).svg, "image/svg+xml", name);
      if (p === "/api/original") {
        const bytes = s.original(name);
        if (!bytes) return failure("No original", 404);
        const jpg = new Uint8Array(bytes)[0] === 255;
        return binary(
          bytes,
          jpg ? "image/jpeg" : "image/png",
          name + (jpg ? ".jpg" : ".png"),
        );
      }
      if (p === "/api/zip")
        return binary(s.zipStream(), "application/zip", "artwork.zip");
      return failure("Not found", 404);
    } catch (e) {
      return failure(e.message);
    }
  }
}

const errorResult = (message) => ({
  isError: true,
  content: [
    {
      type: "text",
      text:
        typeof message === "string"
          ? message.slice(0, 1400)
          : JSON.stringify(message),
    },
  ],
});
const toolError = (e) =>
  errorResult(e.details ? { ...e.details, message: e.message } : e.message);
const changedResult = () =>
  errorResult({
    code: "STALE_REVISION",
    retryable: false,
    message: "Workspace changed. Request the current revision.",
  });
const result = (value) => ({
  content: [{ type: "text", text: JSON.stringify(value) }],
});
async function mcpRequest(req, env) {
  let data;
  try {
    data = await body(req);
  } catch {
    return failure("Invalid or oversized JSON request");
  }
  // Do not route an envelope of calls through the authority of its first item.
  if (Array.isArray(data)) return failure("Use one MCP message per request");
  if (
    !req.headers.get("Authorization") &&
    !["initialize", "ping", "notifications/initialized", "tools/list"].includes(
      data?.method,
    )
  ) {
    await control(env).rejected("OAuth");
    return unauthorized();
  }
  const server = new Server(
    { name: "svg-mcp", version: "2.1.0" },
    {
      capabilities: { tools: {} },
      instructions: instructions(false),
    },
  );
  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: catalog(false),
  }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const { name, arguments: input = {}, _meta } = params;
    try {
      if (
        [
          "create_workspace",
          "resume_workspace",
          "validate",
          "pair_browser",
        ].includes(name)
      ) {
        const b = await control(env).spend(
          "setup",
          ...price(name, input, name === "validate"),
        );
        if (!b.ok) return errorResult(quotaError(b, name, input));
      }
      if (name === "create_workspace") {
        if (Object.keys(input).length)
          return errorResult("create_workspace takes no arguments.");
        const workspaceKey = newKey();
        const id = await project(workspaceKey, _meta);
        await env.WORKSPACES.getByName(id).begin();
        return result({
          workspaceKey,
          reviewUrl: new URL(req.url).origin + "/review#review=view_" + id,
          expiresAfterInactiveDays: 30,
          instructions:
            "Reuse workspaceKey only with this SVG MCP server. Keep it private. Share the complete reviewUrl with the user now, including its fragment. Post progress and save early versions as you work.",
        });
      }
      if (name === "resume_workspace") {
        if (
          Object.keys(input).length !== 1 ||
          typeof input.workspaceId !== "string" ||
          !/^view_[a-f0-9]{64}$/.test(input.workspaceId)
        )
          return errorResult(
            "Supply workspaceId from the original review link",
          );
        const workspaceKey =
          "rs_" +
          input.workspaceId.slice(5) +
          "_" +
          Date.now() +
          "_" +
          newKey().slice(3);
        const { grant } = await session(workspaceKey, _meta);
        return result({
          workspaceKey,
          approvalCode: grant,
          instructions:
            "Keep workspaceKey private. Ask the owner to enter only approvalCode in the original paired browser on the workspace review page under Connect an agent within 10 minutes. Then call workspace. Session expires in 24 hours.",
        });
      }
      if (name !== "pair_browser" && !Object.hasOwn(tools, name))
        return errorResult("Unknown tool");
      if (name === "validate")
        return result(inspect(tools.validate.schema.parse(input).svg, 0, 0));
      const { workspaceKey, ...args } = input;
      const { id, grant } = await session(workspaceKey, _meta);
      if (containsCredential(args, workspaceKey))
        return errorResult(
          "Keep the private workspaceKey out of artwork, filenames, and progress notes.",
        );
      const link = new URL(req.url).origin + "/review#review=view_" + id;
      return await env.WORKSPACES.getByName(id).run(
        name,
        args,
        link,
        true,
        grant,
        data.id,
      );
    } catch (e) {
      return toolError(e);
    }
  });
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  return transport.handleRequest(req, { parsedBody: data });
}
async function route(req, env) {
  const u = new URL(req.url),
    mcp = u.pathname === "/mcp";
  if (u.pathname === "/review" || u.pathname === "/review/")
    return env.ASSETS.fetch(new URL("/", u).href);
  if (u.pathname === "/tools.json")
    return json(
      catalog(false).map(({ name, description }) => ({ name, description })),
    );
  if (!mcp && !u.pathname.startsWith("/api/")) return env.ASSETS.fetch(req);
  const origin = req.headers.get("Origin");
  if (
    origin !== null &&
    origin !== u.origin &&
    !(mcp && origin === "https://chatgpt.com")
  )
    return failure("Invalid origin", 403);
  const approval = u.pathname === "/api/approve";
  if (req.method !== (mcp || approval ? "POST" : "GET"))
    return new Response(null, {
      status: 405,
      headers: { Allow: mcp || approval ? "POST" : "GET" },
    });
  if (mcp) return mcpRequest(req, env);
  const group = u.pathname.split("/").pop();
  if (approval) {
    if (
      origin !== u.origin ||
      req.headers.get("Content-Type") !== "application/json"
    )
      return failure("Same origin only", 403);
    try {
      const { workspaceId, secret, challenge } = await body(req);
      if (
        [workspaceId, secret, challenge].some((x) => typeof x !== "string") ||
        !/^view_[0-9a-f]{64}$/.test(workspaceId) ||
        !/^[0-9a-f]{64}$/.test(secret)
      )
        return failure("Invalid request");
      const b = await control(env).spend(workspaceId.slice(5), "edit", 3);
      if (!b.ok) return failure(b.reason, 429);
      await env.WORKSPACES.getByName(workspaceId.slice(5)).allow(
        secret,
        challenge,
      );
      return json({ approved: true });
    } catch {
      return failure(
        "Check browser pairing and request a fresh approval code",
        403,
      );
    }
  }
  const auth = credential(req.headers.get("Authorization"), mcp);
  if (!auth)
    return json(
      { error: "Invalid or missing workspace credential" },
      { status: 401, headers: { "WWW-Authenticate": "Bearer" } },
    );

  const id = auth.kind === "view" ? auth.value : await hash(auth.value);
  const b = await control(env).spend(id, ...price(group, {}, true));
  if (!b.ok)
    return json(
      { error: b.reason },
      {
        status: b.reason === "paused" ? 503 : 429,
        headers: b.seconds ? { "Retry-After": String(b.seconds) } : {},
      },
    );
  return env.WORKSPACES.getByName(id).fetch(new Request(u.href));
}
export default {
  async scheduled(event, env) {
    await control(env).sync();
  },
  async fetch(req, env, ctx) {
    const r = await gateway(req, env, ctx, route);
    const out = new Response(r.body, r);
    out.headers.set("Cache-Control", "no-store");
    out.headers.set("Referrer-Policy", "no-referrer");
    out.headers.set("X-Content-Type-Options", "nosniff");
    out.headers.set(
      "Content-Security-Policy",
      "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    return out;
  },
};
