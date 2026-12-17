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
export function price(name, args = {}, read = false) {
  if (name === "state") return ["poll", 0];
  const count = (key) =>
    Array.isArray(args[key]) ? Math.min(1000, args[key].length) || 1 : 1;
  const pixels = Number(args.size) || 0;
  if (name === "create_workspace") return ["create", 3];
  if (name.includes("batch"))
    return [
      "batch",
      name === "export_batch"
        ? 5 * count("names")
        : 3 * count("files") * count("operations"),
    ];
  if (name.startsWith("trace") || name === "reconstruct_gradient")
    return ["trace", 25];
  if (name === "render_high_resolution" || pixels > 2048)
    return ["high", pixels > 4096 ? 200 : 60];
  if (name.startsWith("export") || name === "zip")
    return ["export", 5 * (1 + (args.additionalNames?.length || 0))];
  if (/^(segment|preprocess|evaluate_trace)/.test(name)) return ["trace", 15];
  if (/^(render|compare|proof|preview|validate_rendering)/.test(name))
    return ["render", 5];
  if (
    /offset|silhouette|nicks|intersections|fit_curves|expand_|nest_artwork|outline_text/.test(
      name,
    )
  )
    return ["edit", 15];
  if (read) return ["read", name.startsWith("measure") ? 2 : 1];
  return [
    "edit",
    Array.isArray(args.operations)
      ? Math.max(
          3,
          args.operations.reduce(
            (n, op) => n + (op?.action === "boolean" ? 10 : 3),
            0,
          ),
        )
      : 3,
  ];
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
  const deny = (reason, seconds = 60) => {
    daily.denied[reason] = (daily.denied[reason] || 0) + 1;
    db.put("day:" + slot, daily, 2 * day);
    return { reason, seconds };
  };
  if (db.get("paused")) return deny("paused", 300);
  const workKey = "usage:" + slot + ":" + workspace;
  const used = db.get(workKey) || 0;
  const tomorrow = Math.ceil(((slot + 1) * day - now) / 1000);
  if (used + cost > caps.workspace) return deny("workspace credits", tomorrow);
  if (daily.credits + cost > caps.daily) return deny("daily credits", tomorrow);
  if (estimate(monthly.calls + 1, monthly.credits + cost) > caps.monthlyUSD)
    return deny("monthly estimate", 3600);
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
  db.put(workKey, used + cost, 2 * day);
  if (/^[a-f0-9]{64}$/.test(workspace))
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
