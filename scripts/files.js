// Move files between a local checkout and the remote workspace without sending
// encoded image payloads through the model's context window.
import { readFile, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { basename } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
const [cmd, ...args] = process.argv.slice(2);
const url = new URL(
  process.env.SVG_MCP_URL || "https://svg.fairway3games.com/mcp",
);
if (
  url.protocol !== "https:" &&
  !["localhost", "127.0.0.1"].includes(url.hostname)
)
  throw Error("Expected HTTPS");
const token = process.env.SVG_MCP_KEY;
if (!/^svg_[0-9a-f]{64}$/.test(token))
  throw Error("Set SVG_MCP_KEY to your workspace key");
const client = new Client({ name: "svg-files", version: "1.0.0" });
await client.connect(
  new StreamableHTTPClientTransport(url, {
    requestInit: { headers: { Authorization: "Bearer " + token } },
  }),
);
try {
  const run = async (name, params = {}) => {
    const result = await client.callTool({ name, arguments: params });
    const msg = result.content[0].text;
    if (result.isError) throw Error(msg);
    return { ...JSON.parse(msg), image: result.content[1]?.data };
  };
  const save = async (path, data) => {
    await writeFile(path, data, { flag: "wx" });
    console.log("Saved " + path);
  };
  switch (cmd) {
    case "list":
      console.table((await run("workspace")).files);
      break;
    case "import":
      console.log(
        await run("import_batch", {
          files: await Promise.all(
            args.map(async (file) => ({
              name: basename(file),
              svg: await readFile(file, "utf8"),
            })),
          ),
        }),
      );
      break;
    case "subject": {
      const input = await readFile(args[0]);
      if (input.length > 1200000) throw Error("Use an input under 1.2 MB");
      if (!process.env.U2NETP_PATH)
        throw Error("Set U2NETP_PATH to a local copy of u2netp.onnx");
      const local = spawnSync(
        process.env.PYTHON || "python3",
        [
          fileURLToPath(new URL("./subject.py", import.meta.url)),
          process.env.U2NETP_PATH,
        ],
        { input, timeout: 90000, maxBuffer: 5000000 },
      );
      if (local.status !== 0)
        throw local.error ?? Error(local.stderr.toString());
      const maskBase64 = local.stdout.toString("base64");
      if (maskBase64.length > 2000000)
        throw Error("Resize the source to reduce the mask size");
      const { image, ...report } = await run("trace_subject", {
        size: 512,
        ...JSON.parse(args[3] || "{}"),
        name: args[1],
        base64: input.toString("base64"),
        maskBase64,
      });
      await save(args[2], Buffer.from(image, "base64"));
      console.log(report);
      break;
    }
    case "trace":
      console.log(
        await run("trace", {
          name: args[1],
          base64: (await readFile(args[0])).toString("base64"),
          ...JSON.parse(args[2] || "{}"),
        }),
      );
      break;
    case "get":
      await save(args[1], (await run("read_svg", { name: args[0] })).svg);
      break;
    case "render_high_resolution":
    case "render":
    case "compare": {
      const { image, ...stats } = await run(cmd, {
        name: args[0],
        ...JSON.parse(args[2] || "{}"),
      });
      console.log(stats);
      await save(args[1], Buffer.from(image, "base64"));
      break;
    }
    case "zip": {
      const names = args.slice(1);
      await save(
        args[0],
        Buffer.from(
          (
            await run("export_batch", {
              names: names.length
                ? names
                : (await run("workspace")).files.map((f) => f.name),
            })
          ).base64,
          "base64",
        ),
      );
      break;
    }
    default:
      throw Error(
        "Use list, import, trace, subject, render, render_high_resolution, compare, get, or zip. See README for examples.",
      );
  }
} finally {
  await client.close();
}
