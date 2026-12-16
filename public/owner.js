const $ = (id) => document.getElementById(id);
const text = (id, t) => ($(id).textContent = t);
const show = (id) => ($(id).hidden = false);
async function call(action, data = {}) {
  const r = await fetch("/owner/" + action, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  if (!r.ok)
    throw Error(
      r.status === 429
        ? "Too many requests. Wait a minute."
        : "Access denied. Check your sign-in and try again.",
    );
  return r.json();
}
function click(id, fn) {
  $(id).onclick = async () => {
    text("message", "");
    $(id).disabled = true;
    try {
      await fn();
    } catch (e) {
      text("message", e.message);
    } finally {
      $(id).disabled = false;
    }
  };
}
function table(id, head, rows) {
  const t = $(id);
  t.replaceChildren();
  for (const [i, row] of [
    head,
    ...(rows.length ? rows : [["None"]]),
  ].entries()) {
    const tr = t.insertRow();
    for (const v of row) {
      const cell = document.createElement(i ? "td" : "th");
      cell.textContent = v;
      tr.append(cell);
    }
  }
}
let paused;
async function render() {
  const s = await call("summary"),
    d = s.usage;
  paused = s.paused;
  const warnings = [];
  if (s.estimate >= 0.8 * s.budget.monthlyUSD)
    warnings.push("Monthly spending estimate reached 80% of the limit.");
  if (d.credits >= 0.8 * s.budget.daily)
    warnings.push("At least 80% of daily credits used.");
  if (s.syncError || !s.ranges)
    warnings.push("Check connector list synchronization.");
  text("warning", warnings.join(" "));
  text("credits", (d.credits || 0).toLocaleString());
  text("limit", "of " + s.budget.daily.toLocaleString() + " daily credits");
  text("count", (d.calls || 0).toLocaleString());
  text("cost", "$" + s.estimate.toFixed(4));
  text("cap", "$" + s.budget.monthlyUSD + " monthly cutoff");
  text(
    "state",
    paused
      ? "Paused. Tool calls and project reads are blocked."
      : "Running. Pausing blocks new tool calls and project reads. You can still sign in here.",
  );
  text("pause", paused ? "Resume service" : "Pause service");
  $("pause").className = paused ? "" : "danger";
  table(
    "groups",
    ["Category", "Requests"],
    Object.entries(d.byToolGroup || {}),
  );
  table(
    "denied",
    ["Reason", "Count"],
    Object.entries({ ...d.denied, ...s.rejects }),
  );
  table(
    "work",
    ["Workspace", "Last activity", "Credits"],
    s.active.map((w) => [
      w.id,
      new Date(w.last).toLocaleString(),
      w.last >= Math.floor(Date.now() / 86400000) * 86400000 ? w.credits : 0,
    ]),
  );
  text(
    "sync",
    s.ranges +
      " connector ranges (" +
      (s.provider || "pending") +
      "). " +
      (s.lastSync
        ? "Last updated " + new Date(s.lastSync).toLocaleString() + "."
        : "Waiting for first update."),
  );
  show("dashboard");
}
async function start() {
  const s = await call("status");
  if (!s.logged) {
    show("signin");
    if (!s.enrolled && !s.ready) {
      text("title", "Authorize this browser");
      text(
        "note",
        "In the svg-mcp Worker settings, set OWNER_BROWSER_SHA256 to the fingerprint below. Reload this page in the same browser within 24 hours to register the owner passkey.",
      );
      if (s.fingerprint) {
        text("fingerprint", s.fingerprint);
        show("fingerprint");
      }
      return;
    }
    text("title", s.enrolled ? "Owner sign-in" : "Register the owner passkey");
    text(
      "note",
      s.enrolled
        ? "Use your saved Fairway SVG passkey."
        : "Save this passkey in a password manager you can recover. Only one owner can enroll.",
    );
    text("login", s.enrolled ? "Use passkey" : "Create passkey");
    show("login");
    click("login", async () => {
      const { options, id, register } = await call("options");
      const PK = window.PublicKeyCredential;
      if (!PK?.parseCreationOptionsFromJSON)
        throw Error("Use a current version of Chrome, Safari or Edge.");
      const cred = register
        ? await navigator.credentials.create({
            publicKey: PK.parseCreationOptionsFromJSON(options),
          })
        : await navigator.credentials.get({
            publicKey: PK.parseRequestOptionsFromJSON(options),
          });
      await call("verify", { id, response: cred.toJSON() });
      location.reload();
    });
    return;
  }
  if (location.pathname === "/authorize") {
    show("consent");
    click("allow", async () =>
      location.replace(
        (await call("consent", { query: location.search })).redirect,
      ),
    );
    return;
  }
  if (/^#review=view_[a-f0-9]{64}$/.test(location.hash))
    return location.replace("/review" + location.hash);
  await render();
  click("pause", async () => {
    if (
      paused ||
      confirm("Pause all Fairway SVG processing and review requests?")
    ) {
      await call("pause", { paused: !paused });
      await render();
    }
  });
  click("refresh", render);
  click("logout", async () => {
    await call("logout");
    location.reload();
  });
  click("revoke", async () => {
    if (
      confirm(
        "Sign out every browser and revoke ChatGPT access? Your passkey will still work.",
      )
    ) {
      await call("revoke");
      location.reload();
    }
  });
}
start().catch((e) => text("message", e.message));
