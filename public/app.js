const $ = (id) => document.getElementById(id);
const icons = {
  code: "M7 7l-5 5 5 5m10-10 5 5-5 5M14 4l-4 16",
  plug: "M14 3v5m-5-5v5m-3 0h11v4a5.5 5.5 0 0 1-11 0ZM11.5 18v4",
  file: "M6 2h8l5 5v15H5V2ZM14 2v6h5M8 13h8M8 17h6",
  download: "M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5",
  fit: "M4 9V4H9M15 4H20V9M20 15V20H15M9 20H4V15",
};
for (const el of document.querySelectorAll("[data-icon]"))
  el.innerHTML =
    '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="' +
    icons[el.dataset.icon] +
    '"/></svg>';
const make = (tag, text, cls) => {
  const e = document.createElement(tag);
  if (text) e.textContent = text;
  if (cls) e.className = cls;
  return e;
};
function historyReplace() {
  window.history.replaceState(null, "", "/");
  location.reload();
}
const review = new URLSearchParams(location.hash.slice(1)).get("review");
const token = review !== null ? review : localStorage.getItem("svgKey");
// A new review fragment must never leave the previous workspace visible.
window.addEventListener("hashchange", () => location.reload());
const endpoint = location.origin + "/mcp";
let mode = "preview",
  zoom = 1,
  ratio = 1,
  active,
  version,
  items = [],
  baseline = 0,
  latest = 0,
  sample = true,
  stamp = "",
  serial = 0,
  notice;
function toast(text) {
  clearTimeout(notice);
  $("toast").textContent = text;
  $("toast").hidden = false;
  notice = setTimeout(() => ($("toast").hidden = true), 3500);
}
const api = async (path) => {
  const r = await fetch("/api/" + path, {
    headers: { Authorization: "Bearer " + token },
  });
  if (!r.ok) throw Error((await r.json()).error || "Request failed");
  return r;
};
const download = (blob, name) => {
  const a = make("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
};
function fit() {
  const w = $("canvas").clientWidth - 50,
    h = $("canvas").clientHeight - 138;
  const width = Math.max(1, Math.min(w, h * ratio)) * zoom;
  $("paper").style.width = width + "px";
  $("paper").style.height = width / ratio + "px";
  $("fit").textContent = Math.round(zoom * 100) + "%";
}
new ResizeObserver(fit).observe($("stage"));
for (const [id, delta] of Object.entries({
  minus: -0.25,
  plus: 0.25,
  fit: 0,
  expand: 0,
}))
  $(id).onclick = () => {
    zoom = delta ? Math.max(0.25, Math.min(8, zoom + delta)) : 1;
    fit();
    $("canvas").scrollTo(
      ($("canvas").scrollWidth - $("canvas").clientWidth) / 2,
      ($("canvas").scrollHeight - $("canvas").clientHeight) / 2,
    );
  };
function split() {
  const x = $("slide").value;
  $("previous").style.clipPath = "inset(0 " + (100 - x) + "% 0 0)";
  $("divider").style.left = x + "%";
}
$("slide").oninput = split;
function display() {
  const item = items.find((i) => i.revision === version);
  if (!item) return;
  if (
    (mode === "compare" && items.length < 2) ||
    (mode === "source" && !item.svg)
  )
    mode = "preview";
  for (const el of document.querySelectorAll("[data-mode]")) {
    el.setAttribute("aria-pressed", el.dataset.mode === mode);
    el.disabled =
      (el.dataset.mode === "compare" && items.length < 2) ||
      (el.dataset.mode === "source" && !item.svg);
  }
  for (const id of ["slide", "previous", "divider", "baseline"])
    $(id).hidden = mode !== "compare";
  $("canvas").hidden = $("zoom").hidden = mode === "source";
  $("xml").hidden = mode !== "source";
  $("xml").textContent = item.svg?.replaceAll("><", ">\n<") || "";
  $("current").src = item.url;
  $("current").onload = () => {
    const img = $("current");
    ratio = img.naturalWidth / img.naturalHeight || 1;
    fit();
    $("dimensions").textContent =
      img.naturalWidth + " × " + img.naturalHeight + " px";
  };
  $("version").textContent = version
    ? "Revision " + version + " of " + latest
    : "Original raster";
  $("size").textContent = (item.blob.size / 1024).toFixed(1) + " KB";
  const others = items.filter((i) => i !== item);
  if (!others.some((i) => i.revision === baseline))
    baseline =
      others.find((i) => i.revision < version)?.revision ?? others[0]?.revision;
  $("before").replaceChildren(
    ...others.map(
      (i) =>
        new Option(
          i.revision ? "Revision " + i.revision : "Original",
          i.revision,
          false,
          i.revision === baseline,
        ),
    ),
  );
  if (others.length)
    $("previous").src = others.find((i) => i.revision === baseline).url;
  for (const b of $("history").children)
    b.classList.toggle("selected", Number(b.dataset.rev) === version);
  fit();
}
$("before").onchange = () => {
  baseline = Number($("before").value);
  display();
};
for (const b of document.querySelectorAll("[data-mode]"))
  b.onclick = () => {
    mode = b.dataset.mode;
    display();
  };
$("download").onclick = () => {
  const item = items.find((i) => i.revision === version);
  if (item)
    download(
      item.blob,
      item.svg
        ? active
        : active.slice(0, -4) +
            (item.blob.type === "image/jpeg" ? ".jpg" : ".png"),
    );
};
$("savepng").onclick = async () => {
  const canvas = make("canvas"),
    ctx = canvas.getContext("2d");
  const imgs = [$("previous"), $("current")];
  await Promise.all(imgs.map((i) => i.decode()));
  canvas.width = 2048;
  canvas.height = 1064;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, 2048, 1064);
  ctx.fillStyle = "#242233";
  ctx.font = "24px sans-serif";
  imgs.forEach((img, i) => {
    const s = 1000 / Math.max(img.naturalWidth, img.naturalHeight),
      w = img.naturalWidth * s,
      h = img.naturalHeight * s;
    ctx.drawImage(img, 512 + 1024 * i - w / 2, 512 - h / 2, w, h);
    ctx.fillText(
      i
        ? "After · " + $("version").textContent
        : "Before · " + $("before").selectedOptions[0].text,
      25 + 1024 * i,
      1048,
    );
  });
  canvas.toBlob((b) => download(b, "comparison.png"));
};
$("all").onclick = async () =>
  download(await (await api("zip")).blob(), "artwork.zip");
const label = (r) => (r ? "Revision " + r : "Source raster");
function history() {
  $("count").textContent =
    items.length + (items.length === 1 ? " version" : " versions");
  $("history").replaceChildren();
  for (const i of items) {
    const row = make("button", null, "rev"),
      img = make("img"),
      text = make("div", label(i.revision));
    row.dataset.rev = i.revision;
    img.src = i.url;
    img.alt = "";
    text.append(make("span", i.note));
    row.append(img, text);
    row.onclick = () => {
      version = i.revision;
      baseline = version - 1;
      display();
    };
    $("history").append(row);
  }
}
function events(log) {
  $("timeline").replaceChildren();
  for (const event of log.slice(0, 10)) {
    const e = make("div", event.note, "event");
    e.append(
      make(
        "span",
        [
          event.extra,
          event.name,
          event.percent != null ? event.percent + "%" : "",
          event.created
            ? new Date(event.created).toLocaleTimeString([], {
                hour: "2-digit",
                minute: "2-digit",
              })
            : "",
        ]
          .filter(Boolean)
          .join(" · "),
      ),
    );
    $("timeline").append(e);
  }
}
async function load(name, demo = false) {
  const request = ++serial;
  const path = "name=" + encodeURIComponent(name);
  const rows = [];
  if (demo) {
    const svg = await (await fetch("/alpine.svg")).text();
    const draft = svg.replace(
      /#[0-9A-Fa-f]{6}/g,
      (v) =>
        ({
          "#14284c": "#202839",
          "#fff4da": "#fff",
          "#fff6cd": "#fff",
          "#455493": "#566276",
          "#13506b": "#39465e",
          "#ff924f": "#aab6c8",
          "#ffe6a2": "#eff1f5",
        })[v] || "#8190a6",
    );
    const rough =
      draft.slice(0, draft.indexOf('<g transform="translate(')) + "</g></svg>";
    for (const [i, s] of [svg, draft, rough].entries())
      rows.push({
        revision: 3 - i,
        svg: s,
        blob: new Blob([s], { type: "image/svg+xml" }),
        note: ["Final palette", "Foreground detail", "Base shapes"][i],
      });
  } else {
    const { history, source } = await (await api("history?" + path)).json();
    const entries = history.slice(0, 15);
    if (source) entries.push({ revision: 0, note: "Original upload" });
    for (const row of entries) {
      const cached =
        !sample &&
        name === active &&
        items.find((i) => i.revision === row.revision);
      const blob =
        cached?.blob ??
        (await (
          await api(
            row.revision
              ? "svg?" + path + "&revision=" + row.revision
              : "original?" + path,
          )
        ).blob());
      rows.push({ ...row, blob, svg: row.revision ? await blob.text() : null });
      if (request !== serial) return;
    }
  }
  if (request !== serial) return;
  for (const i of items) URL.revokeObjectURL(i.url);
  items = rows.map((i) => ({ ...i, url: URL.createObjectURL(i.blob) }));
  sample = demo;
  active = name;
  version = latest = items[0].revision;
  baseline = version - 1;
  zoom = 1;
  $("example").hidden = !demo;
  history();
  display();
}
async function example() {
  $("files").replaceChildren(new Option("alpine.svg"));
  events([
    { note: "Built the landscape", extra: "Sky, mountain and lake shapes" },
    { note: "Added the foreground", extra: "Pines and water reflections" },
    { note: "Applied the final palette", extra: "Warm sky and cool shadows" },
  ]);
  await load("alpine.svg", true);
}
let busy = false;
async function refresh() {
  if (busy || document.hidden || !token) return;
  busy = true;
  try {
    const state = await (await api("state")).json();
    const key = JSON.stringify(state);
    if (stamp !== key) {
      const files = state.files;
      $("hint").textContent = review
        ? "Read-only workspace"
        : "Waiting for your agent’s first file. Showing an example.";
      if (files.length) {
        $("hint").textContent =
          (review ? "Read-only · " : "") +
          "Showing up to 15 recent revisions per file.";
        $("files").replaceChildren(
          ...files.map(
            (f) =>
              new Option(f.name, f.name, false, !sample && f.name === active),
          ),
        );
        const selected =
          files.find((f) => !sample && f.name === active) || files[0];
        if (sample || selected.name !== active || selected.revision !== latest)
          await load(selected.name);
        $("all").hidden = files.length < 2;
      } else if (!sample || !items.length) await example();
      if (state.events.length || files.length) events(state.events);
      $("status").textContent = files.length ? "Live" : "Waiting";
      stamp = key;
    }
  } catch (e) {
    $("status").textContent = "Offline";
    stamp = "";
    toast(e.message);
  } finally {
    busy = false;
  }
}
$("files").onchange = () =>
  load($("files").value).catch((e) => toast(e.message));
$("address").value = endpoint;
$("config").textContent =
  '[mcp_servers.svg]\nurl = "' +
  endpoint +
  '"\nbearer_token_env_var = "SVG_MCP_KEY"';
$("connect").onclick = () => {
  $("key").value = review ? "" : token || "";
  $("settings").showModal();
};
$("new").onclick = () => {
  $("key").value =
    "svg_" +
    Array.from(crypto.getRandomValues(new Uint8Array(32)), (x) =>
      x.toString(16).padStart(2, "0"),
    ).join("");
  $("notice").textContent =
    "Copy this key to your agent and save a backup. Open workspace to remember it in this browser. Files expire after 30 days without writes.";
};
$("open").onclick = () => {
  if (!/^svg_[a-f0-9]{64}$/.test($("key").value))
    return ($("notice").textContent = "Paste a valid key or create a new one.");
  localStorage.setItem("svgKey", $("key").value);
  historyReplace();
};
for (const [id, field] of [
  ["urlcopy", "address"],
  ["keycopy", "key"],
])
  $(id).onclick = async () => {
    if (!$(field).value)
      return ($("notice").textContent =
        "Create a key first or paste an existing one.");
    try {
      await navigator.clipboard.writeText($(field).value);
      $(id).textContent = "Copied";
      setTimeout(() => ($(id).textContent = "Copy"), 1600);
    } catch {
      $(field).select();
      $("notice").textContent = "Copy the selected value with your keyboard.";
    }
  };
$("tools").onclick = async () => {
  $("catalog").showModal();
  const tools = await (await fetch("/tools.json")).json();
  $("list").replaceChildren(
    ...tools.flatMap((t) => [make("code", t.name), make("p", t.description)]),
  );
};
window.addEventListener("unhandledrejection", (e) => toast(e.reason.message));
if (!token) await example();
else {
  await refresh();
  setInterval(refresh, 5000);
  document.addEventListener("visibilitychange", refresh);
}

// Exercise the public Streamable HTTP handshake without sending a bearer key,
// creating a workspace, or requesting access to any artwork.
$("checkConnection").onclick = async () => {
  const status = $("testResult");
  $("checkConnection").disabled = true;
  status.hidden = false;
  status.textContent = "Checking the MCP endpoint…";
  const send = async (method, params, id) => {
    const response = await fetch(endpoint, {
      method: "POST",
      credentials: "omit",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    });
    if (!response.ok) throw Error("HTTP " + response.status);
    if (id === undefined) return;
    const message = await response.json();
    if (message.error || !message.result) throw Error("MCP request failed");
    return message.result;
  };
  try {
    await send(
      "initialize",
      {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "SVG MCP reviewer", version: "1.1" },
      },
      1,
    );
    await send("notifications/initialized", {});
    const { tools } = await send("tools/list", {}, 2);
    if (!tools.some((t) => t.name === "create_workspace"))
      throw Error("Workspace creation is unavailable");
    status.textContent =
      "Connected without authentication. " + tools.length + " tools available.";
  } catch (e) {
    status.textContent = "Connection failed. " + e.message;
  } finally {
    $("checkConnection").disabled = false;
  }
};
