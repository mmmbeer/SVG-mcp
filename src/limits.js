import ipaddr from "ipaddr.js";
export const source = "https://openai.com/chatgpt-connectors.json";
export const day = 86400000;
export function prefixes(data) {
  if (
    !Array.isArray(data?.prefixes) ||
    data.prefixes.length < 10 ||
    data.prefixes.length > 5000
  )
    throw Error("Unexpected connector list");
  return data.prefixes.map((item) => {
    const str = item.ipv4Prefix ?? item.ipv6Prefix;
    const [address, bits] = ipaddr.parseCIDR(str);
    if (
      bits < (address.kind() === "ipv4" ? 16 : 32) ||
      address.range() !== "unicast"
    )
      throw Error("Unexpected connector range");
    return str;
  });
}
export function allowed(ip, ranges) {
  try {
    const addr = ipaddr.process(ip);
    return ranges.some(
      ([address, bits]) =>
        address.kind() === addr.kind() && addr.match(address, bits),
    );
  } catch {
    return false;
  }
}
export const compile = (ranges) => ranges.map((str) => ipaddr.parseCIDR(str));
export const limits = {
  poll: [30, 1300, 17000],
  create: [3, 10, 25],
  read: [60, 1000, 5000],
  edit: [30, 500, 2000],
  render: [20, 200, 1000],
  trace: [5, 50, 150],
  high: [3, 20, 50],
  batch: [3, 30, 100],
  export: [5, 30, 100],
};
function operationCost(action) {
  if (action === "shape_builder" || action === "refine_region") return 25;
  if (
    /^apply_|^manage_(styles|appearance|symbols)|^warp_geometry|^variable_width|^edit_curve/.test(
      action,
    )
  )
    return 10;
  if (action === "boolean") return 10;
  return /offset|silhouette|nicks|intersections|fit_curves|expand_|nest_artwork|outline_text/.test(
    action,
  )
    ? 15
    : 3;
}

export function price(name, args = {}, read = false, documents = []) {
  if (name === "state") return ["poll", 0];
  const pixels = Number(args.size) || 0;
  const renderCost = pixels > 1024 ? 10 : 5;
  if (name === "create_workspace") return ["create", 3];
  if (name === "export_batch") return ["batch", 5 * (args.names?.length || 1)];
  if (name === "import_batch") return ["batch", 3 * (args.files?.length || 1)];
  if (
    ["edit", "batch_edit", "transaction", "preview_edit"].includes(name) &&
    Array.isArray(args.operations)
  ) {
    const operations = args.operations.reduce(
      (n, op) => n + operationCost(op?.action),
      0,
    );
    const complexity = documents.reduce(
      (n, row) =>
        n +
        Math.max(
          Math.floor((row.elements ?? 0) / 1500),
          Math.floor((row.bytes ?? 0) / 200000),
        ),
      0,
    );
    const work =
      (Math.max(3, operations) + 20 * (args.checks?.length ?? 0)) *
        (args.files?.length || args.variants?.length || 1) +
      complexity;
    if (name === "preview_edit" || name === "transaction")
      return [
        name === "preview_edit" ? "render" : "edit",
        work + renderCost * (args.variants?.length || 1),
      ];
    return [name === "batch_edit" ? "batch" : "edit", work];
  }
  if (name === "inspect" && (args.analysis || args.checks))
    return [
      "render",
      20 * (args.checks?.length ?? 0) +
        (args.analysis === "visibility" ? 50 : 15),
    ];
  if (name === "render" && args.view)
    return [
      "render",
      args.view === "overlap" ? 50 : args.view === "contact_sheet" ? 30 : 15,
    ];
  if (name.startsWith("trace") || name === "reconstruct_gradient")
    return ["trace", 25];
  if (name === "render_high_resolution" || pixels > 2048) {
    const area =
      name === "render_high_resolution" && args.tile
        ? args.tile[2] * args.tile[3]
        : pixels * pixels;
    return ["high", area > 4096 ** 2 ? 200 : area > 1024 ** 2 ? 60 : 10];
  }
  if (name.startsWith("export") || name === "zip")
    return ["export", 5 * (1 + (args.additionalNames?.length || 0))];
  if (/^(segment|preprocess|evaluate_trace)/.test(name)) return ["trace", 15];
  if (
    /^(render|compare|proof|preview|validate_rendering|publish_draft)/.test(
      name,
    )
  )
    return ["render", renderCost];
  if (operationCost(name) === 15) return ["edit", 15];
  if (read) return ["read", name.startsWith("measure") ? 2 : 1];
  return ["edit", 3];
}

export function quotaError(b, tool, args, documents = []) {
  const info = { ...b };
  if (tool === "batch_edit" && b.requiredCredits) {
    const available = b.remainingCredits;
    let n = 0;
    while (
      n < args.files.length &&
      price(
        tool,
        { ...args, files: args.files.slice(0, n + 1) },
        false,
        documents.slice(0, n + 1),
      )[1] <= available
    )
      n++;
    info.maxFilesNow = n;
    info.maxFilesPerDay = Math.floor(
      b.capacity / price(tool, { ...args, files: args.files.slice(0, 1) })[1],
    );
  }
  info.message =
    b.retryable === false
      ? "Request exceeds the full budget. Reduce the work before resubmitting. Do not split an atomic batch without approval."
      : b.reason + ". Retry after " + b.seconds + " seconds.";
  return info;
}
export const budget = { daily: 25000, workspace: 2000, monthlyUSD: 5 };
// Planning model only. Reserve 100 ms of processing per credit plus fixed
// request, RPC and SQL write overhead. No account-wide allowances deducted.
export const estimate = (requests, credits) =>
  (requests * 11 + credits * 2.16) / 1e6;
export function policy(env) {
  const usd = Number(env.SVG_MONTHLY_USD);
  return {
    ...budget,
    monthlyUSD: Number.isFinite(usd) && usd > 0 ? usd : budget.monthlyUSD,
  };
}
export function reserve(
  db,
  workspace,
  group,
  cost,
  now = Date.now(),
  caps = budget,
) {
  const slot = Math.floor(now / day),
    month = new Date(now).toISOString().slice(0, 7);
  const daily = db.get("day:" + slot) || {
    credits: 0,
    calls: 0,
    denied: {},
    byToolGroup: {},
  };
  const monthly = db.get("month:" + month) || { credits: 0, calls: 0 };
  const deny = (reason, seconds, fields = {}) => {
    daily.denied[reason] = (daily.denied[reason] || 0) + 1;
    db.put("day:" + slot, daily, 2 * day);
    return {
      reason,
      ...fields,
      ...(seconds == null
        ? { code: "REQUEST_TOO_LARGE", retryable: false }
        : { code: "QUOTA_EXCEEDED", retryable: true, seconds }),
    };
  };
  if (db.get("paused")) return deny("paused", 300);
  const workKey = "usage:" + slot + ":" + workspace;
  const used = db.get(workKey) || 0;
  const tomorrow = Math.ceil(((slot + 1) * day - now) / 1000);
  const remainingCredits = Math.max(
    0,
    Math.min(caps.workspace - used, caps.daily - daily.credits),
  );
  const capacity = Math.min(caps.workspace, caps.daily);
  const fields = { requiredCredits: cost, remainingCredits, capacity };
  if (cost > capacity)
    return deny(
      cost > caps.workspace ? "workspace credits" : "daily credits",
      null,
      fields,
    );
  if (used + cost > caps.workspace)
    return deny("workspace credits", tomorrow, fields);
  if (daily.credits + cost > caps.daily)
    return deny("daily credits", tomorrow, fields);
  if (estimate(monthly.calls + 1, monthly.credits + cost) > caps.monthlyUSD) {
    const d = new Date(now);
    const reset = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
    return deny(
      "monthly estimate",
      estimate(1, cost) > caps.monthlyUSD
        ? null
        : Math.ceil((reset - now) / 1000),
    );
  }
  const bins = [60000, 3600000, day].map((period) => {
    const key =
      "count:" + group + ":" + period + ":" + Math.floor(now / period);
    return { key, period, value: (db.get(key) || 0) + 1 };
  });
  for (const [i, b] of bins.entries())
    if (b.value > limits[group][i])
      return deny(
        group + " quota",
        Math.ceil((b.period - (now % b.period)) / 1000),
      );
  for (const b of bins) db.put(b.key, b.value, b.period * 2);
  daily.calls++;
  daily.credits += cost;
  daily.byToolGroup[group] = (daily.byToolGroup[group] || 0) + 1;
  const alert =
    estimate(monthly.calls, monthly.credits) < caps.monthlyUSD * 0.8 &&
    estimate(monthly.calls + 1, monthly.credits + cost) >=
      caps.monthlyUSD * 0.8;
  monthly.calls++;
  monthly.credits += cost;
  if (alert)
    console.warn(
      "Fairway SVG has reserved 80% of its monthly processing budget.",
    );
  db.put("day:" + slot, daily, 2 * day);
  db.put("month:" + month, monthly, 35 * day);
  // Keep all request counters, but idle review traffic spends no credits.
  if (cost) db.put(workKey, used + cost, 2 * day);
  if (cost && /^[a-f0-9]{64}$/.test(workspace))
    db.put(
      "active:" + workspace.slice(0, 12),
      { last: now, credits: used + cost },
      day,
    );
  return { ok: true };
}

// Workers support manual redirect handling on the pinned compatibility date.
// Refuse all redirects before parsing either trusted feed.
export async function fetchNetworks(url, request = fetch) {
  const response = await request(url, {
    redirect: "manual",
    headers: {
      Accept: "application/json",
      "User-Agent": "FairwaySVG-network-sync/1.0",
    },
    signal: AbortSignal.timeout(9000),
  });
  if (response.status !== 200 || response.redirected)
    throw Error("Unexpected network feed response");
  return response;
}
