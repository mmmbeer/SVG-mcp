// Saved revisions are positive. Zero is the original raster. Drafts use the
// negative event id so they never collide with saved revision numbers.
export function versions({ history, drafts = [], source }, step) {
  const rows = [];
  for (const row of history) {
    if (step && row.revision > step.revision) continue;
    for (const d of drafts) {
      if (d.base === row.revision && (!step || d.id <= step.id))
        rows.push({ ...d, revision: -d.id });
    }
    rows.push(row);
  }
  for (const d of drafts)
    if (!d.base && (!step || d.id <= step.id))
      rows.push({ ...d, revision: -d.id });
  if (source) rows.push({ revision: 0, note: "Original upload" });
  return rows;
}
export function reviewRows(details, step, name, active, items) {
  const rows = versions(details, step);
  if (name !== active) return rows;
  const cached = new Map(items.map((item) => [item.revision, item]));
  return rows.map((row) => Object.assign(cached.get(row.revision) ?? row, row));
}
export function target(step) {
  return step.draft ? -step.draft : step.revision;
}
export function label(v) {
  if (v === 0) return "Original raster";
  if (v < 0) return "Draft " + -v;
  return "Revision " + v;
}
export function prior(items, v) {
  const item = items.find((row) => row.revision === v);
  if (item?.base) return item.base;
  return (
    items.find((row) => row.revision >= 0 && row.revision < v)?.revision ??
    items.find((row) => row.revision !== v)?.revision
  );
}
export function asset(row, name) {
  const query = "name=" + encodeURIComponent(name);
  if (row.revision === 0) return "original?" + query;
  if (row.revision < 0) return "draft?" + query + "&id=" + row.id;
  return "svg?" + query + "&revision=" + row.revision;
}

export function mergeState(previous, update) {
  if (!update.delta) return update;
  return {
    files: update.files,
    cursor: update.cursor,
    events: [...update.events, ...previous.events].slice(0, 100),
  };
}

export function pollDelay(idle) {
  return Math.min(30000, 3000 * 2 ** Math.min(idle, 4));
}

// Elect one visible tab per workspace. Only announce the cursor. Each tab
// must still authenticate to read artwork or activity after a change.
export async function watchReview(token, refresh, cursor, retryAt) {
  let channel, lockName;
  if (
    navigator.locks &&
    globalThis.BroadcastChannel &&
    globalThis.crypto?.subtle
  ) {
    try {
      const hash = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(token),
      );
      lockName = "review-" + Array.from(new Uint8Array(hash)).join("-");
      channel = new BroadcastChannel(lockName);
    } catch {
      /* Use independent timers when storage is restricted. */
    }
  }
  let timer,
    controller,
    leader = false,
    idle = 0,
    watching = false,
    running = false,
    again = false;
  function schedule(delay) {
    clearTimeout(timer);
    if (watching)
      timer = setTimeout(tick, Math.max(delay, retryAt() - Date.now()));
  }
  async function tick() {
    if (!watching) return;
    if (running) {
      again = true;
      return;
    }
    if (Date.now() < retryAt()) return schedule(0);
    running = true;
    const changed = await refresh();
    running = false;
    if (!watching) return;
    idle = changed ? 0 : Math.min(idle + 1, 4);
    if (leader && changed) channel?.postMessage(cursor());
    if (again) {
      again = false;
      schedule(0);
    } else if (leader || cursor() == null) schedule(pollDelay(idle));
  }
  if (channel)
    channel.onmessage = ({ data }) => {
      if (watching && !leader && data !== cursor()) schedule(0);
    };
  function stop() {
    watching = false;
    leader = false;
    clearTimeout(timer);
    controller?.abort();
  }
  function start() {
    if (document.hidden) return stop();
    if (watching) return;
    watching = true;
    idle = 0;
    if (!channel) {
      leader = true;
      schedule(0);
      return;
    }
    const { signal } = (controller = new AbortController());
    // A follower needs one initial snapshot, even if the leader stays idle.
    schedule(0);
    navigator.locks
      .request(lockName, { signal }, async () => {
        if (signal.aborted) return;
        leader = true;
        if (!running) schedule(0);
        await new Promise((resolve) =>
          signal.addEventListener("abort", resolve, { once: true }),
        );
      })
      .catch(() => {
        if (!signal.aborted) {
          leader = true;
          schedule(0);
        }
      });
  }
  document.addEventListener("visibilitychange", start);
  window.addEventListener("pagehide", stop);
  window.addEventListener("pageshow", start);
  start();
}
