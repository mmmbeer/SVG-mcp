import { DurableObject } from "cloudflare:workers";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import wasm from "@resvg/resvg-wasm/index_bg.wasm";
import font from "@expo-google-fonts/inter/400Regular/Inter_400Regular.ttf";
import { setup } from "./images.js";
import { Store } from "./workspace.js";
import { tools } from "./schemas.js";
import {
  catalog,
  instructions,
  credential,
  hash,
  newKey,
  project,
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
  async alarm() {
    await this.ctx.storage.deleteAll();
    this.db = undefined;
  }
  async begin() {
    await this.ctx.storage.setAlarm(Date.now() + lifetime);
    await this.ctx.storage.put("anonymous", true);
  }
  async run(tool, args, link, anonymous) {
    if (anonymous && !(await this.ctx.storage.get("anonymous")))
      return errorResult(
        "Workspace unavailable. Use the original workspaceKey in its original chat or create_workspace for a new project.",
      );
    try {
      if (["render", "compare", "preview_edit"].includes(tool))
        await setup(wasm, font);
      const { png, ...result } = this.ctx.storage.transactionSync(() => {
        const output = this.store.execute(tool, args, link);
        if (this.ctx.storage.sql.databaseSize > 48000000)
          throw Error("Workspace storage limit reached");
        return output;
      });
      if (
        !tools[tool].definition.annotations.readOnlyHint &&
        !result.dryRun &&
        (tool !== "preview_edit" || result.draft)
      )
        await this.ctx.storage.setAlarm(Date.now() + lifetime);
      const content = [{ type: "text", text: JSON.stringify(result) }];
      if (png)
        content.push({
          type: "image",
          mimeType: "image/png",
          data: Buffer.from(png).toString("base64"),
        });
      return { content };
    } catch (e) {
      return errorResult(e.message);
    }
  }
  async fetch(req) {
    const url = new URL(req.url),
      p = url.pathname,
      s = this.store;
    try {
      const name = url.searchParams.get("name"),
        rev = Number(url.searchParams.get("revision")) || undefined;
      if (p === "/api/state") return json(s.state());
      if (p === "/api/draft")
        return binary(
          s.draft(name, Number(url.searchParams.get("id"))),
          "image/svg+xml",
          name,
        );
      if (p === "/api/history")
        return json({
          history: s.history(name),
          drafts: s.drafts(name),
          source: !!s.original(name),
        });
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
        return binary(
          s.zip(s.files().map((f) => f.name)),
          "application/zip",
          "artwork.zip",
        );
      return failure("Not found", 404);
    } catch (e) {
      return failure(e.message);
    }
  }
}

const errorResult = (message) => ({
  isError: true,
  content: [{ type: "text", text: String(message).slice(0, 1400) }],
});
const result = (value) => ({
  content: [{ type: "text", text: JSON.stringify(value) }],
});
async function mcpRequest(req, env, auth) {
  let data;
  try {
    data = await body(req);
  } catch {
    return failure("Invalid or oversized JSON request");
  }
  // Do not route an envelope of calls through the authority of its first item.
  if (Array.isArray(data)) return failure("Use one MCP message per request");
  const bearer = auth.kind === "svg";
  const server = new Server(
    { name: "svg-mcp", version: "1.2.0" },
    {
      capabilities: { tools: {} },
      instructions: instructions(bearer),
    },
  );
  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: catalog(bearer),
  }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const { name, arguments: input = {}, _meta } = params;
    try {
      if (!bearer && name === "create_workspace") {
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
      if (!Object.hasOwn(tools, name)) return errorResult("Unknown tool");
      if (!bearer && name === "validate")
        return result(inspect(tools.validate.schema.parse(input).svg, 0, 0));
      const { workspaceKey, ...args } = input;
      if (bearer && Object.hasOwn(input, "workspaceKey"))
        return errorResult(
          "Do not combine bearer and anonymous workspace access",
        );
      const id = bearer
        ? await hash(auth.value)
        : await project(workspaceKey, _meta);
      if (!bearer && JSON.stringify(args).includes(workspaceKey))
        return errorResult(
          "Keep the private workspaceKey out of artwork, filenames, and progress notes.",
        );
      const link = new URL(req.url).origin + "/review#review=view_" + id;
      return await env.WORKSPACES.getByName(id).run(name, args, link, !bearer);
    } catch (e) {
      return errorResult(e.message);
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
  if (req.method !== (mcp ? "POST" : "GET"))
    return new Response(null, {
      status: 405,
      headers: { Allow: mcp ? "POST" : "GET" },
    });
  if (
    !(
      await env.LIMIT.limit({
        key: req.headers.get("CF-Connecting-IP") || "local",
      })
    ).success
  )
    return failure("Rate limit reached", 429);
  const auth = credential(req.headers.get("Authorization"), mcp);
  if (!auth)
    return json(
      { error: "Invalid or missing workspace credential" },
      { status: 401, headers: { "WWW-Authenticate": "Bearer" } },
    );
  if (mcp) return mcpRequest(req, env, auth);
  const id = auth.kind === "view" ? auth.value : await hash(auth.value);
  return env.WORKSPACES.getByName(id).fetch(new Request(u.href));
}
export default {
  async fetch(req, env) {
    const r = await route(req, env);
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
