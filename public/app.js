import { fidelity } from "./fidelity.js";
import { reviewRows, target, label, prior, asset } from "./review.js";
import { checkTools } from "./check-tools.js";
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
const review =
  new URLSearchParams(location.hash.slice(1)).get("review") ??
  (location.pathname.startsWith("/review") ? "" : null);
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
function waiting(title, note = "") {
  ++serial;
  release();
  active = null;
  items = [];
  version = null;
  selectedStep = null;
  $("empty").hidden = false;
  $("emptyTitle").textContent = title;
  $("emptyNote").textContent = note;
  $("files").replaceChildren(new Option("Workspace"));
  $("files").disabled = true;
  $("history").replaceChildren();
  $("count").textContent = "0 versions";
  $("example").hidden = $("resume").hidden = $("all").hidden = true;
  $("versionsTitle").textContent = "Versions";
  for (const id of ["version", "size", "dimensions", "xml"])
    $(id).textContent = "";
  for (const el of document.querySelectorAll("[data-mode],#download"))
    el.disabled = true;
  for (const id of ["previous", "current"]) $(id).removeAttribute("src");
}
function release() {
  for (const i of items) if (i.url) URL.revokeObjectURL(i.url);
}
let selectedStep = null,
  latestState = null,
  choice = 0,
  visibleCount = 15,
  followFile = null;
async function fetchRow(row, name) {
  if (row.blob) return row;
  if (!row.loading)
    row.loading = (async () => {
      const blob = await (await api(asset(row, name))).blob();
      row.svg = row.revision ? await blob.text() : null;
      row.blob = blob;
      return row;
    })().finally(() => {
      delete row.loading;
    });
  return row.loading;
}
function objectURL(row) {
  if (!row.url) row.url = URL.createObjectURL(row.blob);
  return row.url;
}
async function display() {
  const item = items.find((i) => i.revision === version);
  if (!item) return;
  const change = ++choice;
  $("proof").hidden = sample || version <= 0;
  if (
    (mode === "compare" && items.length < 2) ||
    (mode === "source" && version === 0)
  )
    mode = "preview";
  const others = items.filter((i) => i !== item);
  if (!others.some((i) => i.revision === baseline))
    baseline = prior(items, version);
  const old = others.find((i) => i.revision === baseline);
  $("download").disabled = $("savepng").disabled = true;
  await Promise.all([
    fetchRow(item, active),
    mode === "compare" && old ? fetchRow(old, active) : null,
  ]);
  if (change !== choice || !items.includes(item)) return;
  $("empty").hidden = true;
  $("download").disabled = $("savepng").disabled = false;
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
  const img = $("current");
  img.onload = () => {
    ratio = img.naturalWidth / img.naturalHeight || 1;
    fit();
    $("dimensions").textContent =
      img.naturalWidth + " × " + img.naturalHeight + " px";
  };
  img.src = objectURL(item);
  $("version").textContent =
    version > 0
      ? label(version) + " of " + latest
      : label(version) +
        (version < 0 ? " · Based on revision " + item.base : "");
  $("size").textContent = (item.blob.size / 1024).toFixed(1) + " KB";
  $("before").replaceChildren(
    ...others.map(
      (i) =>
        new Option(
          label(i.revision),
          i.revision,
          false,
          i.revision === baseline,
        ),
    ),
  );
  if (mode === "compare" && old) $("previous").src = objectURL(old);
  for (const b of $("history").querySelectorAll("[data-rev]")) {
    const chosen = Number(b.dataset.rev) === version;
    b.classList.toggle("selected", chosen);
    b.setAttribute("aria-pressed", chosen);
    if (chosen && b.querySelector(".thumb")) thumbnail(b, item);
  }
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
        ? version < 0
          ? active.slice(0, -4) + "-draft-" + -version + ".svg"
          : active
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
async function thumbnail(row, item) {
  try {
    await fetchRow(item, active);
    if (!items.includes(item) || !row.isConnected) return;
    const image = make("img");
    image.alt = "";
    image.src = objectURL(item);
    row.querySelector(".thumb")?.replaceWith(image);
  } catch {
    /* A failed thumbnail must not block the main preview. */
  }
}
function history() {
  $("versionsTitle").textContent = selectedStep ? "At this step" : "Versions";
  $("count").textContent =
    items.length + (items.length === 1 ? " version" : " versions");
  $("resume").hidden = !selectedStep;
  $("resume").textContent = sample ? "All versions" : "Back to live";
  $("history").replaceChildren();
  for (const [index, i] of items.slice(0, visibleCount).entries()) {
    const row = make("button", null, "rev"),
      text = make("div", i.checkpoint || label(i.revision));
    row.dataset.rev = i.revision;
    text.append(make("span", i.note));
    row.append(
      make(
        "div",
        i.revision > 0 ? "v" + i.revision : i.revision === 0 ? "PNG" : "Draft",
        "thumb",
      ),
      text,
    );
    row.onclick = () => {
      version = i.revision;
      baseline = prior(items, version);
      if (!selectedStep && version !== items[0].revision) {
        selectedStep = { id: Infinity, name: active, revision: latest };
        $("resume").hidden = false;
      }
      display();
    };
    $("history").append(row);
    if (index < 4 || i.blob || i.revision === version) thumbnail(row, i);
  }
  if (items.length > visibleCount) {
    const more = make("button", "Show earlier versions");
    more.onclick = () => {
      visibleCount += 15;
      history();
      display();
    };
    $("history").append(more);
  }
}
function events(log) {
  const el = $("timeline");
  const scroll = el.scrollTop;
  el.replaceChildren();
  for (const event of log) {
    const linked = event.revision != null;
    const e = make(linked ? "button" : "div", event.note, "event");
    if (linked) {
      e.setAttribute("aria-pressed", event.id === selectedStep?.id);
      e.onclick = () => openStep(event);
      e.title = "Show artwork at this step";
    }
    e.append(
      make(
        "span",
        [
          event.extra,
          event.name,
          linked ? label(target(event)) : "",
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
    el.append(e);
  }
  el.scrollTop = scroll;
}
async function openStep(step) {
  mode = "preview";
  await load(step.name, sample, step);
  if (matchMedia("(max-width: 780px)").matches)
    $("stage").scrollIntoView({ block: "center" });
}
function currentFile() {
  const state = latestState;
  const name = followFile ?? state.events.find((e) => e.revision != null)?.name;
  return state.files.find((f) => f.name === name) || state.files[0];
}
$("resume").onclick = () => {
  followFile = null;
  mode = "preview";
  if (sample) return example();
  return load(currentFile().name);
};
async function load(name, demo = false, step = null) {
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
    const details = await (await api("history?" + path)).json();
    if (request !== serial) return;
    rows.push(
      ...reviewRows(details, step, name, sample ? null : active, items),
    );
  }
  if (demo && step)
    rows.splice(
      0,
      rows.findIndex((i) => i.revision === step.revision),
    );
  const next = step ? target(step) : rows[0]?.revision;
  const item = rows.find((i) => i.revision === next);
  if (!item)
    throw Error("This version is unavailable. Return to the latest artwork.");
  await fetchRow(item, name);
  if (request !== serial) return;
  for (const i of items)
    if (i.url && !rows.includes(i)) URL.revokeObjectURL(i.url);
  selectedStep = step;
  active = name;
  sample = demo;
  items = rows;
  latest = rows.find((r) => r.revision > 0)?.revision ?? 0;
  version = next;
  baseline = prior(items, next);
  zoom = 1;
  visibleCount = 15;
  $("files").disabled = false;
  $("files").value = name;
  $("example").hidden = !demo;
  events(latestState.events);
  history();
  await display();
}
async function example() {
  $("files").replaceChildren(new Option("alpine.svg"));
  $("status").textContent = "Example";
  $("hint").textContent =
    "Connect an MCP client to follow your agent’s edits here.";
  latestState = {
    events: [
      {
        id: 1,
        revision: 1,
        name: "alpine.svg",
        note: "Built the landscape",
        extra: "Sky, mountain and lake shapes",
      },
      {
        id: 2,
        revision: 2,
        name: "alpine.svg",
        note: "Added the foreground",
        extra: "Pines and water reflections",
      },
      {
        id: 3,
        revision: 3,
        name: "alpine.svg",
        note: "Applied the final palette",
        extra: "Warm sky and cool shadows",
      },
    ],
  };
  await load("alpine.svg", true);
}
let busy = false;
async function refresh() {
  if (busy || document.hidden || !token) return;
  busy = true;
  try {
    const state = await (await api("state")).json();
    const key = JSON.stringify(state);
    if (stamp === key) return;
    latestState = state;
    const { files } = state;
    $("hint").textContent =
      (review ? "Read-only · " : "") +
      "Select an activity step to see the versions available then.";
    if (files.length) {
      $("files").replaceChildren(
        ...files.map(
          (f) => new Option(f.name, f.name, false, f.name === active),
        ),
      );
      const selected = currentFile();
      if (
        !selectedStep &&
        (selected.name !== active ||
          selected.revision !== latest ||
          target(selected) !== items[0]?.revision)
      )
        await load(selected.name);
      $("all").hidden = files.length < 2;
    } else {
      waiting(
        "Waiting for the first preview",
        state.events[0]?.note ??
          "The artwork will appear here as soon as your agent creates it.",
      );
    }
    events(state.events);
    $("status").textContent = files.length
      ? "Live"
      : state.events.length
        ? "Working"
        : "Waiting";
    stamp = key;
  } catch (e) {
    $("status").textContent = "Offline";
    stamp = "";
    if (!items.length)
      waiting(
        "Unable to open workspace",
        "Check the full review link. Retrying automatically.",
      );
    toast(e.message);
  } finally {
    busy = false;
  }
}
$("files").onchange = () => {
  followFile = $("files").value;
  return load(followFile).catch((e) => toast(e.message));
};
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
waiting("Opening artwork…");
if (review !== null && !/^view_[0-9a-f]{64}$/.test(review)) {
  waiting(
    "Incomplete review link",
    "Open the full link from your agent, including the #review section.",
  );
  $("status").textContent = "Unavailable";
  $("hint").textContent = "Ask your agent for the full review link.";
} else if (!token) await example();
else {
  await refresh();
  setInterval(refresh, 3000);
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
    checkTools(tools);
    status.textContent =
      "Connected without authentication. " +
      tools.length +
      " tool definitions checked.";
  } catch (e) {
    status.textContent = "Connection failed. " + e.message;
  } finally {
    $("checkConnection").disabled = false;
  }
};

if (/^view_[a-f0-9]{64}$/.test(review)) {
  $("pairing").hidden = false;
  const hex = (bytes) =>
    Array.from(new Uint8Array(bytes), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("");
  const storageKey = "pair-" + review;
  $("pairing").ontoggle = async () => {
    if (!$("pairing").open) return;
    let secret = localStorage.getItem(storageKey);
    if (!secret) {
      secret = hex(crypto.getRandomValues(new Uint8Array(32)));
      localStorage.setItem(storageKey, secret);
    }
    $("fingerprint").value = hex(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret)),
    );
  };
  $("copyFingerprint").onclick = () =>
    navigator.clipboard.writeText($("fingerprint").value);
  $("approve").onclick = async () => {
    const challenge = $("challenge").value.trim();
    if (!/^\d{13}-[0-9a-f]{32}$/.test(challenge))
      return ($("pairStatus").textContent =
        "Enter a valid code from the new chat.");
    try {
      const r = await fetch("/api/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceId: review,
          secret: localStorage.getItem(storageKey),
          challenge,
        }),
      });
      $("pairStatus").textContent = r.ok
        ? "Approved. Return to the new chat to continue."
        : (await r.json()).error;
      if (r.ok) $("challenge").value = "";
    } catch {
      $("pairStatus").textContent = "Could not reach the server.";
    }
  };
}

$("proof").onclick = async () => {
  const id = choice,
    item = items.find((i) => i.revision === version);
  if (sample || version <= 0 || !item?.svg) return;
  const button = $("proof");
  button.disabled = true;
  try {
    const res = await api(
      "proof?" + new URLSearchParams({ name: active, revision: version }),
    );
    const proof = await createImageBitmap(await res.blob());
    const canvas = $("proofDiff"),
      ctx = canvas.getContext("2d", { willReadFrequently: true });
    const { width, height } = proof;
    canvas.width = width;
    canvas.height = height;
    ctx.drawImage(proof, 0, 0);
    proof.close();
    const server = ctx.getImageData(0, 0, width, height);
    const doc = new DOMParser().parseFromString(item.svg, "image/svg+xml");
    const root = doc.documentElement;
    if (!root.hasAttribute("viewBox"))
      root.setAttribute(
        "viewBox",
        "0 0 " + $("current").naturalWidth + " " + $("current").naturalHeight,
      );
    root.setAttribute("width", width);
    root.setAttribute("height", height);
    const img = new Image();
    img.src = URL.createObjectURL(
      new Blob([new XMLSerializer().serializeToString(root)], {
        type: "image/svg+xml",
      }),
    );
    try {
      await img.decode();
    } finally {
      URL.revokeObjectURL(img.src);
    }
    if (id !== choice) return;
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);
    const client = ctx.getImageData(0, 0, width, height);
    const result = fidelity(client, server);
    client.data.set(result.diff);
    ctx.putImageData(client, 0, 0);
    $("proofStats").textContent =
      active +
      " · v" +
      version +
      " · " +
      result.percentChanged.toFixed(2) +
      "% of pixels differ · SSIM " +
      result.ssim.toFixed(4);
    $("proofDialog").showModal();
  } catch (e) {
    toast(e.message);
  } finally {
    button.disabled = false;
  }
};
