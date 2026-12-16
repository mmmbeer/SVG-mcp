import initial from "./connector-snapshot.json";
const backup =
  "https://raw.githubusercontent.com/mmmbeer/SVG-mcp/svg-connector-data/connectors.json";
import { DurableObject } from "cloudflare:workers";
import { owner, register, exchange, validToken } from "./auth.js";
import { policy, day, estimate, prefixes, reserve, source } from "./limits.js";
export class Control extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS records (k TEXT PRIMARY KEY,v TEXT NOT NULL,expires INTEGER NOT NULL)",
    );
    this.sql.exec("CREATE INDEX IF NOT EXISTS expiry ON records(expires)");
  }
  // All RPCs are private Worker bindings. No user-controlled SQL.
  get(key) {
    const rows = this.sql
      .exec("SELECT v FROM records WHERE k=? AND expires>?", key, Date.now())
      .toArray();
    return rows.length ? JSON.parse(rows[0].v) : null;
  }
  del(key) {
    this.sql.exec("DELETE FROM records WHERE k=?", key);
  }
  put(key, value, ttl) {
    this.sql.exec(
      "INSERT OR REPLACE INTO records VALUES(?,?,?)",
      key,
      JSON.stringify(value),
      ttl ? Date.now() + ttl : Number.MAX_SAFE_INTEGER,
    );
  }
  revoke() {
    this.sql.exec(
      "DELETE FROM records WHERE k GLOB 'access:*' OR k GLOB 'refresh:*' OR k GLOB 'code:*' OR k GLOB 'session:*'",
    );
  }
  async auth(action, data, cookies) {
    try {
      if (action === "register") return register(this, data);
      if (action === "token") return await exchange(this, data);
      return await owner(
        this,
        action,
        data,
        cookies,
        this.env.OWNER_BROWSER_SHA256,
      );
    } catch {
      return null;
    }
  }
  async access(token) {
    return validToken(this, token);
  }
  async browser(value) {
    return (await owner(this, "status", {}, value)).logged;
  }
  spend(id, group, cost) {
    return this.ctx.storage.transactionSync(() =>
      reserve(this, id, group, cost, Date.now(), policy(this.env)),
    );
  }
  rejected(reason, n = 1) {
    const key = "reject:" + Math.floor(Date.now() / day),
      d = this.get(key) || {};
    d[reason] = (d[reason] || 0) + n;
    this.put(key, d, 2 * day);
  }
  async sync() {
    this.sql.exec("DELETE FROM records WHERE expires<=?", Date.now());
    for (const url of [source, backup]) {
      let failure = "fetch";
      try {
        const res = await fetch(url, {
          redirect: "error",
          headers: {
            Accept: "application/json",
            "User-Agent": "FairwaySVG-network-sync/1.0",
          },
          signal: AbortSignal.timeout(9000),
        });
        failure = "HTTP " + res.status;
        if (!res.ok) throw Error("source");
        failure = "invalid snapshot";
        const data = await res.json(),
          list = prefixes(data),
          now = Date.now();
        const at = url === source ? now : data.at;
        if (
          !Number.isSafeInteger(at) ||
          at > now ||
          now - at > 2 * day ||
          at < (this.get("feed")?.at || 0)
        )
          throw Error("old");
        this.put(
          "feed",
          { list, at, provider: url === source ? "OpenAI" : "Fairway mirror" },
          7 * day - (now - at),
        );
        this.del("syncError");
        return;
      } catch {
        console.warn(
          "Connector list",
          url === source ? "OpenAI" : "mirror",
          failure,
        );
      }
    }
    this.put("syncError", Date.now(), 3600000);
  }
  async feed() {
    const now = Date.now();
    if (!this.get("feed") && initial.at <= now && now - initial.at < 7 * day) {
      this.put(
        "feed",
        {
          list: prefixes(initial),
          at: initial.at,
          provider: "bundled snapshot",
        },
        7 * day - (now - initial.at),
      );
      this.del("syncError");
    }
    const feed = this.get("feed");
    if (
      (!feed || feed.provider === "bundled snapshot" || now - feed.at > day) &&
      !this.get("syncError")
    )
      await (this.pending ??= this.sync().finally(() => {
        this.pending = null;
      }));
    return this.get("feed");
  }
  summary() {
    const slot = Math.floor(Date.now() / day),
      usage = this.get("day:" + slot) || {},
      monthly = this.get("month:" + new Date().toISOString().slice(0, 7)) || {
        calls: 0,
        credits: 0,
      };
    const feed = this.get("feed");
    return {
      paused: !!this.get("paused"),
      budget: policy(this.env),
      usage,
      monthly,
      estimate: estimate(monthly.calls, monthly.credits),
      rejects: this.get("reject:" + slot) || {},
      ranges: feed?.list.length || 0,
      lastSync: feed?.at,
      provider: feed?.provider,
      syncError: this.get("syncError"),
      active: this.sql
        .exec(
          "SELECT k,v FROM records WHERE k GLOB 'active:*' AND expires>? ORDER BY expires DESC LIMIT 100",
          Date.now(),
        )
        .toArray()
        .map((r) => ({ id: r.k.slice(7), ...JSON.parse(r.v) })),
    };
  }
}
