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
  async alarm() {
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
  async run(tool, args, link, anonymous, grant) {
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
      if (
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
      const store = this.store;
      const { png, ...payload } = this.ctx.storage.transactionSync(() => {
        const output = store.execute(tool, args, link);
        if (this.ctx.storage.sql.databaseSize > 48000000)
          throw Error("Workspace storage limit reached");
        return output;
      });
      if (
        !tools[tool].definition.annotations.readOnlyHint &&
        !payload.dryRun &&
        (tool !== "preview_edit" || payload.draft)
      )
        await this.ctx.storage.setAlarm(Date.now() + lifetime);
      const content = [{ type: "text", text: JSON.stringify(payload) }];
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
      if (p === "/api/proof") {
        await setup(wasm, ...faces);
        const item = s.get(name, rev);
        return binary(
          render(item, { size: 768 }).png,
          "image/png",
          "proof.png",
        );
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
    { name: "svg-mcp", version: "2.1.0" },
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
      if (!bearer && name === "resume_workspace") {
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
      if (!(name === "pair_browser" && !bearer) && !Object.hasOwn(tools, name))
        return errorResult("Unknown tool");
      if (!bearer && name === "validate")
        return result(inspect(tools.validate.schema.parse(input).svg, 0, 0));
      const { workspaceKey, ...args } = input;
      if (bearer && Object.hasOwn(input, "workspaceKey"))
        return errorResult(
          "Do not combine bearer and anonymous workspace access",
        );
      const { id, grant } = bearer
        ? { id: await hash(auth.value) }
        : await session(workspaceKey, _meta);
      if (
        !bearer &&
        (JSON.stringify(args).includes(workspaceKey) ||
          /(?:ws_[A-Za-z0-9_-]{43}|rs_[0-9a-f]{64}_\d{13}_[A-Za-z0-9_-]{43})/.test(
            JSON.stringify(args),
          ))
      )
        return errorResult(
          "Keep the private workspaceKey out of artwork, filenames, and progress notes.",
        );
      const link = new URL(req.url).origin + "/review#review=view_" + id;
      return await env.WORKSPACES.getByName(id).run(
        name,
        args,
        link,
        !bearer,
        grant,
      );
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
  const approval = u.pathname === "/api/approve";
  if (req.method !== (mcp || approval ? "POST" : "GET"))
    return new Response(null, {
      status: 405,
      headers: { Allow: mcp || approval ? "POST" : "GET" },
    });
  if (
    !(
      await env.LIMIT.limit({
        key: req.headers.get("CF-Connecting-IP") || "local",
      })
    ).success
  )
    return failure("Rate limit reached", 429);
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
