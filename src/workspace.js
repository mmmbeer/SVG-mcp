import { createHash } from "node:crypto";
import { finish } from "./finish.js";
import { listFonts } from "./fonts.js";
import { reconstruct } from "./paints.js";
import { evaluate } from "./quality.js";
import { proof } from "./proof.js";
import { region } from "./images.js";
import { exportArtwork } from "./export.js";
import { precision } from "./precision.js";
import {
  identify,
  canonical,
  differences,
  restoreElement,
  protectLocks,
} from "./revisions.js";
import { inlineArchive, streamArchive } from "./archive.js";
import { paints, check, parse, inspect } from "./svg.js";
import { measure, apply } from "./vector.js";
import { render, trace, segment } from "./images.js";
import { tools, actions } from "./schemas.js";
import { describe } from "./capabilities.js";
import {
  analyze,
  inspection,
  runChecks,
  variantPreview,
} from "./inspection.js";
import { expandSteps, recipe } from "./recipes.js";

// Inline legacy values start with XML. New references stay inside this workspace.
const payloadKey = (svg) =>
  "@" + createHash("sha256").update(svg).digest("hex");

function operationSummary(results, detail) {
  if (
    detail === "full" ||
    (detail !== "summary" &&
      results.length <= 8 &&
      JSON.stringify(results).length <= 4096)
  )
    return { results };
  const warnings = [...new Set(results.flatMap((r) => r?.warnings ?? []))];
  return {
    operationCount: results.length,
    ...(results.every((r) => Number.isInteger(r?.matches))
      ? { matches: results.reduce((total, r) => total + r.matches, 0) }
      : {}),
    resultsOmitted: true,
    ...(warnings.length ? { warnings } : {}),
  };
}

export class Store {
  constructor(sql) {
    this.sql = sql;
    sql.exec(
      "CREATE TABLE IF NOT EXISTS recipes(id TEXT PRIMARY KEY,steps TEXT NOT NULL)",
    );
    sql.exec(
      "CREATE TABLE IF NOT EXISTS art(name TEXT,revision INTEGER,svg TEXT,note TEXT,created INTEGER,PRIMARY KEY(name,revision));CREATE TABLE IF NOT EXISTS originals(name TEXT PRIMARY KEY,source BLOB);CREATE TABLE IF NOT EXISTS log(id INTEGER PRIMARY KEY,note TEXT,name TEXT,percent INTEGER,created INTEGER)",
    );
    // Legacy inline revisions without metadata may need deterministic identifiers.
    sql.exec(
      "CREATE TABLE IF NOT EXISTS art_stats(name TEXT,revision INTEGER,elements INTEGER NOT NULL,bytes INTEGER NOT NULL,PRIMARY KEY(name,revision)) WITHOUT ROWID",
    );
    // Keep old workspace databases and links usable. Backfill only versions
    // that already existed when a historical progress note was posted.
    const columns = this.rows("PRAGMA table_info(log)").map((c) => c.name);
    if (!columns.includes("revision")) {
      sql.exec("ALTER TABLE log ADD COLUMN revision INTEGER");
      sql.exec(
        "UPDATE log SET revision=(SELECT a.revision FROM art a WHERE a.name=log.name AND a.created<=log.created ORDER BY a.revision DESC LIMIT 1)",
      );
    }
    if (!columns.includes("draft"))
      sql.exec("ALTER TABLE log ADD COLUMN draft INTEGER");
    sql.exec(
      "CREATE TABLE IF NOT EXISTS checkpoints(name TEXT,label TEXT,revision INTEGER, PRIMARY KEY(name,label)); CREATE TABLE IF NOT EXISTS branches(name TEXT PRIMARY KEY,origin TEXT,revision INTEGER); CREATE TABLE IF NOT EXISTS drafts(id INTEGER PRIMARY KEY, name TEXT, base INTEGER, note TEXT, created INTEGER, svg TEXT)",
    );
    sql.exec(`CREATE TABLE IF NOT EXISTS svg_payloads(key TEXT PRIMARY KEY,svg TEXT NOT NULL,saved INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS temporary_svg ON svg_payloads(saved) WHERE saved=0;
      CREATE TABLE IF NOT EXISTS source_refs(name TEXT PRIMARY KEY,owner TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS draft_stats(id INTEGER PRIMARY KEY,elements INTEGER,bytes INTEGER,warnings TEXT);
      CREATE TABLE IF NOT EXISTS heads(name TEXT PRIMARY KEY,revision INTEGER,created INTEGER,submitted TEXT)`);
    if (!this.rows("SELECT 1 FROM heads LIMIT 1").length)
      sql.exec(
        "INSERT INTO heads(name,revision,created) SELECT name,max(revision),created FROM art GROUP BY name",
      );
  }
  rows(query, ...args) {
    return this.sql.exec(query, ...args).toArray();
  }
  files() {
    return this.rows(
      `SELECT a.*, (SELECT max(d.id) FROM drafts d WHERE d.name=a.name AND d.base=a.revision) AS draft
        FROM (SELECT name,max(revision) AS revision,created FROM (
        SELECT name,revision,created FROM heads UNION ALL SELECT name,0,created FROM drafts WHERE base=0) GROUP BY name) a
        ORDER BY created DESC,name`,
    );
  }
  state(limit = 100) {
    return {
      files: this.files(),
      events: this.rows("SELECT * FROM log ORDER BY id DESC LIMIT ?", limit),
    };
  }
  changes(since) {
    const cursor = this.rows("SELECT coalesce(max(id),0) AS id FROM log")[0].id;
    if (since === cursor) return null;
    if (
      !Number.isSafeInteger(since) ||
      since < 0 ||
      since > cursor ||
      cursor - since >= 100
    )
      return { cursor, ...this.state() };
    const events = this.rows(
      "SELECT * FROM log WHERE id>? ORDER BY id DESC LIMIT 100",
      since,
    );
    // A new draft can expire older links in the retained timeline.
    if (events.some((e) => e.draft === e.id))
      return { cursor, ...this.state() };
    return { cursor, delta: true, files: this.files(), events };
  }
  log(note, name = null, percent = null, revision = null, draft = null) {
    this.sql.exec(
      "INSERT INTO log(note,name,percent,created,revision,draft) VALUES(?,?,?,?,?,?)",
      note,
      name,
      percent,
      Date.now(),
      revision,
      draft,
    );
    const id = this.rows("SELECT last_insert_rowid() AS id")[0].id;
    this.sql.exec("DELETE FROM log WHERE id <= (SELECT max(id)-250 FROM log)");
    return id;
  }
  retain(svg, saved, key = payloadKey(svg)) {
    this.sql.exec(
      `INSERT INTO svg_payloads VALUES(?,?,?)
      ON CONFLICT(key) DO UPDATE SET saved=1 WHERE saved=0 AND excluded.saved=1`,
      key,
      svg,
      saved,
    );
    return key;
  }
  body(value) {
    if (!value.startsWith("@")) return value;
    const row = this.rows("SELECT svg FROM svg_payloads WHERE key=?", value)[0];
    check(row, "Missing SVG data");
    return row.svg;
  }
  share(name, revision, svg, note, stats) {
    const key = payloadKey(svg);
    const last = this.rows(
      "SELECT id,base,note,svg FROM drafts WHERE name=? ORDER BY id DESC LIMIT 1",
      name,
    )[0];
    let draft;
    if (last?.base === revision && last.note === note && last.svg === key)
      draft = last.id;
    else {
      draft = this.preview(name, revision, svg, note, key);
      // Only a canonical draft validated against this immutable base can be promoted.
      this.sql.exec(
        "INSERT INTO draft_stats VALUES(?,?,?,?)",
        draft,
        stats.elements,
        Buffer.byteLength(svg),
        JSON.stringify(stats.warnings),
      );
    }
    return {
      draft,
      commit: { tool: "commit_draft", arguments: { name, revision, draft } },
    };
  }
  preview(name, base, svg, note, key = payloadKey(svg)) {
    const id = this.log(note, name, null, base);
    this.sql.exec("UPDATE log SET draft=? WHERE id=?", id, id);
    this.sql.exec(
      "INSERT INTO drafts VALUES(?,?,?,?,?,?)",
      id,
      name,
      base,
      note,
      Date.now(),
      this.retain(svg, 0, key),
    );
    // Keep temporary previews bounded independently from saved revisions.
    this.sql.exec(
      "DELETE FROM drafts WHERE id IN (SELECT id FROM drafts ORDER BY id DESC LIMIT -1 OFFSET 12)",
    );
    this.sql.exec(
      "UPDATE log SET draft=NULL, revision=NULL, note=note || ' (draft expired)' WHERE draft IS NOT NULL AND draft NOT IN (SELECT id FROM drafts)",
    );
    this.sql.exec(
      "DELETE FROM svg_payloads WHERE saved=0 AND key NOT IN (SELECT svg FROM drafts)",
    );
    this.sql.exec(
      "DELETE FROM draft_stats WHERE id NOT IN (SELECT id FROM drafts)",
    );
    return id;
  }
  drafts(name) {
    return this.rows(
      "SELECT id,base,note,created FROM drafts WHERE name=? ORDER BY id DESC",
      name,
    );
  }
  draft(name, id) {
    const row = this.rows(
      "SELECT svg FROM drafts WHERE name=? AND id=?",
      name,
      id,
    )[0];
    check(row, "This draft is no longer available");
    return this.body(row.svg);
  }
  revisionRow(name, revision, includeSvg) {
    // Use the composite key directly for historical lookups.
    const select = includeSvg
      ? "a.*,t.elements"
      : "a.name,a.revision,t.elements,coalesce(t.bytes,length(CAST(a.svg AS BLOB))) AS bytes";
    const current = revision == null;
    const row = this.rows(
      `SELECT ${select} FROM art a LEFT JOIN art_stats t USING(name,revision)
       WHERE a.name=? ${current ? "ORDER BY a.revision DESC LIMIT 1" : "AND a.revision=?"}`,
      name,
      ...(current ? [] : [revision]),
    )[0];
    check(row, "File or revision not found: " + name);
    return row;
  }
  metadata(name, revision) {
    return this.revisionRow(name, revision, false);
  }
  get(name, revision) {
    const row = this.revisionRow(name, revision, true);
    const { elements, ...record } = row;
    record.svg = this.body(record.svg);
    if (elements != null) return record;
    // Never make large legacy revisions unreadable just because adding IDs would exceed the limit.
    try {
      return { ...record, svg: identify(record.svg, true) };
    } catch (e) {
      if (!/identifiers/.test(e.message)) throw e;
      return record;
    }
  }
  originalOwner(name) {
    return this.rows(
      "SELECT name FROM originals WHERE name=? UNION ALL SELECT owner AS name FROM source_refs WHERE name=? LIMIT 1",
      name,
      name,
    )[0]?.name;
  }
  original(name) {
    return this.rows(
      "SELECT source FROM originals WHERE name=coalesce((SELECT owner FROM source_refs WHERE name=?),?)",
      name,
      name,
    )[0]?.source;
  }
  history(name, before = Number.MAX_SAFE_INTEGER, limit = -1) {
    return this.rows(
      "SELECT revision,created,note,(SELECT group_concat(label, ' · ') FROM checkpoints c WHERE c.name=art.name AND c.revision=art.revision) AS checkpoint FROM art WHERE name=? AND revision<? ORDER BY revision DESC LIMIT ?",
      name,
      before,
      limit,
    );
  }
  historyPage(name, before, limit = 20) {
    const revisions = this.history(name, before, limit + 1);
    if (revisions.length <= limit) return { revisions };
    revisions.pop();
    return { revisions, nextBefore: revisions.at(-1).revision };
  }
  checkRevision(a, row = this.metadata(a.name)) {
    if (row.revision !== a.revision) {
      const e = new Error(
        "Stale revision for " + a.name + ". Latest is " + row.revision,
      );
      e.details = {
        code: "STALE_REVISION",
        retryable: false,
        name: a.name,
        latestRevision: row.revision,
      };
      throw e;
    }
    return row;
  }
  current(a) {
    // Repeat inside the transaction after the asynchronous quota reservation.
    return this.checkRevision(a, this.get(a.name));
  }
  prepare(a) {
    if (a.operations?.some((op) => op.action === "apply_recipe"))
      a.operations = expandSteps(this, a.operations);
    return a;
  }
  preflight(tool, a) {
    if (tool === "batch_edit") {
      check(
        new Set(a.files.map((f) => f.name)).size === a.files.length,
        "Duplicate target",
      );
      return a.files.map((f) => this.checkRevision(f));
    }
    if (
      tools[tool].feature ||
      [
        "edit",
        "transaction",
        "preview_edit",
        "replace_svg",
        "restore",
        "restore_element",
        "publish_draft",
        "commit_draft",
      ].includes(tool)
    ) {
      if (a.revision === 0) {
        check(
          !this.rows("SELECT 1 FROM art WHERE name=? LIMIT 1", a.name).length,
          "Stale revision",
        );
      } else return [this.checkRevision(a)];
    }
    return [];
  }
  save(name, revision, svg, note, source, checked = false) {
    const m = parse(svg);
    const clean = canonical(m);
    if (!checked && revision > 1) protectLocks(this.get(name).svg, clean);
    const key = payloadKey(clean);
    return this.record(name, revision, note, {
      key,
      svg: clean,
      elements: m.nodes.length,
      bytes: Buffer.byteLength(clean),
      warnings: m.warnings,
      submitted: svg === clean ? key : payloadKey(svg),
      source,
    });
  }
  record(
    name,
    revision,
    note,
    { key, svg, elements, bytes, warnings, submitted, source },
  ) {
    if (revision === 1) {
      check(
        !this.rows("SELECT 1 FROM art WHERE name=? LIMIT 1", name).length,
        "Already exists: " + name,
      );
      check(
        this.rows("SELECT count(*) AS n FROM heads")[0].n < 100,
        "Workspace limit is 100 files",
      );
    } else {
      const previous = this.rows(
        "SELECT svg FROM art WHERE name=? AND revision=?",
        name,
        revision - 1,
      )[0]?.svg;
      if (
        previous === key ||
        (previous &&
          !previous.startsWith("@") &&
          this.get(name, revision - 1).svg === (svg ?? this.body(key)))
      )
        return { name, revision: revision - 1, changed: false, warnings };
    }
    if (svg !== undefined) this.retain(svg, 1, key);
    else
      this.sql.exec(
        "UPDATE svg_payloads SET saved=1 WHERE key=? AND saved=0",
        key,
      );
    const created = Date.now();
    this.sql.exec(
      "INSERT INTO art(name,revision,svg,note,created) VALUES (?,?,?,?,?)",
      name,
      revision,
      key,
      note,
      created,
    );
    this.sql.exec(
      "INSERT OR REPLACE INTO heads VALUES(?,?,?,?)",
      name,
      revision,
      created,
      submitted ?? key,
    );
    this.sql.exec(
      "INSERT INTO art_stats VALUES(?,?,?,?)",
      name,
      revision,
      elements,
      bytes,
    );
    if (source)
      this.sql.exec("INSERT INTO originals VALUES (?,?)", name, source);
    this.log(note, name, null, revision);
    return { name, revision, warnings };
  }
  *archiveFiles(entries) {
    for (const { name, revision } of entries) {
      if (revision) yield [name, Buffer.from(this.get(name, revision).svg)];
    }
  }
  zip(names) {
    const files = new Map(this.files().map((f) => [f.name, f]));
    const entries = [...new Set(names)].map((name) => {
      check(files.has(name), "File not found: " + name);
      return files.get(name);
    });
    return inlineArchive(this.archiveFiles(entries));
  }
  zipStream() {
    // Pin revisions before returning the response. Pull one file at a time.
    return streamArchive(this.archiveFiles(this.files()));
  }
  execute(tool, input, link) {
    check(Object.hasOwn(tools, tool), "Unknown tool");
    return this.executeValidated(
      tool,
      this.prepare(tools[tool].schema.parse(input)),
      link,
    );
  }
  executeValidated(tool, a, link) {
    const { name, revision, note } = a;
    const context = (file) => ({
      get: (ref) => this.get(ref.name, ref.revision).svg,
      original: () => this.original(file),
    });
    if (tools[tool].query)
      return precision(parse(this.get(name, revision).svg), {
        ...a,
        action: tool,
      });
    if (tools[tool].feature || tool === "transaction") {
      const original = this.current(a);
      const verify = (svg) => {
        if (!a.checks) return;
        const report = runChecks(svg, original.svg, a.checks, a.proofSize);
        if (!report.passed && !a.dryRun) {
          const error = Error("Appearance or preservation checks failed");
          error.details = { code: "CHECK_FAILED", report };
          throw error;
        }
        return report;
      };
      if (a.saveRecipe) {
        check(
          !a.showInReview && !a.variants,
          "Save recipes in a private transaction",
        );
        check(
          !this.rows("SELECT 1 FROM recipes WHERE id=?", a.saveRecipe).length,
          "Recipe already exists",
        );
        check(
          this.rows("SELECT count(*) AS n FROM recipes")[0].n < 200,
          "Workspace recipe limit",
        );
        check(
          Buffer.byteLength(JSON.stringify(a.operations)) <= 32000,
          "Recipe exceeds 32 KB",
        );
      }
      if (a.variants) {
        check(!a.showInReview, "Preview variants privately");
        check(
          new Set(a.variants.map((v) => v.name)).size === a.variants.length,
          "Duplicate variant",
        );
        check(
          this.rows("SELECT count(*) AS n FROM heads")[0].n +
            a.variants.length <=
            100,
          "Workspace file limit",
        );
        const variants = a.variants.map((v) => {
          check(
            !this.rows(
              "SELECT 1 FROM heads WHERE name=? UNION ALL SELECT 1 FROM drafts WHERE name=? LIMIT 1",
              v.name,
              v.name,
            ).length,
            "Variant already exists: " + v.name,
          );
          const { svg, stats } = apply(
            original.svg,
            expandSteps(this, a.operations, v.bindings),
            true,
            context(name),
          );
          return { name: v.name, svg, stats, checks: verify(svg) };
        });
        const preview = variantPreview(variants, a.size);
        const files = variants.map(({ name, svg, ...info }) => ({
          ...info,
          ...(a.dryRun
            ? { name }
            : this.save(
                name,
                1,
                svg,
                note ?? "Generated variant",
                undefined,
                true,
              )),
        }));
        return {
          files,
          dryRun: a.dryRun,

          ...preview,
        };
      }
      const { svg, results, stats } = apply(
        original.svg,
        a.operations ?? [{ ...a, action: tool }],
        true,
        context(name),
      );
      const checks = verify(svg);
      check(
        !a.showInReview || checks?.passed !== false,
        "Cannot share a failing draft",
      );
      const image = render({ svg }, a);
      const meta =
        tool === "transaction"
          ? operationSummary(results, a.detail)
          : results[0];
      const saved = a.dryRun
        ? {
            name,
            revision,
            ...(a.showInReview
              ? this.share(
                  name,
                  revision,
                  svg,
                  note ?? "Proposed changes",
                  stats,
                )
              : {}),
          }
        : this.save(name, revision + 1, svg, note ?? tool, undefined, true);
      if (a.saveRecipe && !a.dryRun)
        this.sql.exec(
          "INSERT INTO recipes VALUES (?,?)",
          a.saveRecipe,
          JSON.stringify(a.operations),
        );
      return {
        ...saved,
        ...meta,
        ...(checks ? { checks } : {}),
        ...(a.saveRecipe && !a.dryRun ? { recipe: a.saveRecipe } : {}),
        warnings: [
          ...new Set([...(saved.warnings ?? []), ...(meta.warnings ?? [])]),
        ],
        preview: { width: image.width, height: image.height },
        png: image.png,
        dryRun: a.dryRun,
      };
    }
    switch (tool) {
      case "workspace":
        if (a.recipe)
          return { recipe: a.recipe, operations: recipe(this, a.recipe) };
        if (a.capabilities || a.operation || a.search !== undefined)
          return {
            capabilities: describe(actions, tools, a),
            recipes: this.rows("SELECT id FROM recipes ORDER BY id").map(
              (r) => r.id,
            ),
          };
        return this.state(a.eventLimit);
      case "review_link":
        return {
          url: link,
          scope:
            "Read all workspace files, revisions, shared drafts, originals and progress",
        };
      case "progress": {
        const files = this.files();
        const recent = this.rows(
          "SELECT name FROM log WHERE revision IS NOT NULL ORDER BY id DESC LIMIT 1",
        )[0];
        const file =
          files.find((f) => f.name === (name ?? recent?.name)) ??
          (name ? null : files[0]);
        this.log(
          note,
          name ?? file?.name,
          a.percent,
          file?.revision,
          file?.draft,
        );
        return { posted: true };
      }
      case "create": {
        const w = a.width ?? 800,
          h = a.height ?? 600;
        return this.save(
          name,
          1,
          a.svg ??
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' +
              w +
              " " +
              h +
              '" width="' +
              w +
              '" height="' +
              h +
              '"/>',
          note || "Created document",
        );
      }
      case "import_batch":
        return {
          files: a.files.map((f) =>
            this.save(f.name, 1, f.svg, "Imported SVG"),
          ),
        };
      case "render_high_resolution":
        return proof(this.get(name, revision), a);
      case "list_fonts":
        return listFonts(name ? parse(this.get(name, revision).svg) : null);
      case "evaluate_trace":
      case "validate_rendering":
        return evaluate(this, a, tool === "validate_rendering");
      case "reconstruct_gradient": {
        const { rmse, ...gradient } = reconstruct(
          region({ ...a, mode: "all", size: 512 }).img,
          a,
        );
        return { rmse, operation: { action: "edit_gradient", ...gradient } };
      }
      case "detect_artifacts":
      case "detect_primitives":
        return finish(parse(this.get(name, revision).svg), {
          ...a,
          action: tool,
        });
      case "segment_subject":
        check(
          a.foregroundSeeds || a.maskBase64,
          "Provide foregroundSeeds or a mask",
        );
        return segment({ ...a, size: a.size ?? 1024 });
      case "preprocess_image":
      case "segment_image":
        return segment(a);
      case "trace_adaptive":
      case "trace_centerline":
      case "trace_outline":
      case "trace_region":
      case "trace_subject": {
        check(
          tool !== "trace_region" || a.region || a.seed,
          "Choose a region or seed",
        );
        const custom = [
          "trace_adaptive",
          "trace_centerline",
          "trace_outline",
        ].includes(tool);
        const { svg, source, paths, report } = trace({
          ...a,
          advanced: true,
          engine:
            tool === "trace_centerline"
              ? "centerline"
              : tool === "trace_outline"
                ? "outline"
                : a.engine,
          preprocess: a.preprocess ?? (custom ? "auto" : "none"),
          size:
            a.size ??
            (custom && !a.region
              ? tool === "trace_outline"
                ? 4096
                : Math.min(
                    960,
                    Math.floor(
                      Math.sqrt(
                        10000000 / (a.palette?.length ?? a.colors ?? 6),
                      ),
                    ),
                  )
              : undefined),
          mode:
            a.mode ??
            (a.seed
              ? "connected"
              : tool === "trace_subject" && !a.foregroundSeeds && !a.maskBase64
                ? "foreground"
                : "all"),
        });
        const image = render({ svg }, { size: Math.min(1280, a.size ?? 768) });
        return {
          ...(a.dryRun
            ? { dryRun: true }
            : this.save(name, 1, svg, note ?? "Traced selection", source)),
          ...image,
          report,
          paths,
        };
      }
      case "trace": {
        const { svg, source, paths } = trace(a);
        return {
          ...this.save(name, 1, svg, "Traced " + paths + " paths", source),
          paths,
        };
      }
      case "validate":
        return inspect(a.svg, 0, 0);
      case "read_svg":
        return this.get(name, revision);
      case "inspect": {
        const row = this.get(name, revision);
        if (
          a.selector ||
          a.analysis ||
          a.checks ||
          a.inside ||
          a.region ||
          a.paint
        )
          return analyze(
            row,
            a,
            a.beforeRevision ? this.get(name, a.beforeRevision).svg : undefined,
          );
        const page = inspect(row.svg, a.offset, a.limit);
        const next = (a.offset ?? 0) + page.elements.length;
        return {
          ...page,
          revision: row.revision,
          ...(next < page.total ? { nextOffset: next } : {}),
        };
      }
      case "measure":
        return measure(this.get(name, revision).svg, a.selector, a.offset);
      case "history":
        return {
          ...this.historyPage(name, a.before, a.limit),
          drafts: this.drafts(name),
          branch: this.rows(
            "SELECT origin,revision FROM branches WHERE name=?",
            name,
          )[0],
        };
      case "checkpoint": {
        this.get(name, revision);
        check(
          !this.rows(
            "SELECT 1 FROM checkpoints WHERE name=? AND label=?",
            name,
            a.label,
          ).length,
          "Label already exists",
        );
        this.sql.exec(
          "INSERT INTO checkpoints VALUES(?,?,?)",
          name,
          a.label,
          revision,
        );
        this.log(a.label, name, null, revision);
        return { name, revision, label: a.label };
      }
      case "branch": {
        const base = this.get(name, revision);
        const saved = this.save(
          a.as,
          1,
          base.svg,
          "Branched from " + name + " v" + base.revision,
        );
        const owner = this.originalOwner(name);
        if (owner)
          this.sql.exec("INSERT INTO source_refs VALUES(?,?)", a.as, owner);
        this.sql.exec(
          "INSERT INTO branches VALUES(?,?,?)",
          a.as,
          name,
          base.revision,
        );
        return saved;
      }
      case "diff_elements":
        return differences(
          this.get(a.beforeName ?? name, a.from).svg,
          this.get(name, revision).svg,
          a.offset,
          a.limit,
        );
      case "restore_element": {
        const row = this.current(a);
        const svg = restoreElement(
          row.svg,
          this.get(name, a.from).svg,
          a.selector,
        );
        parse(svg);
        protectLocks(row.svg, svg);
        return a.dryRun
          ? { dryRun: true, ...differences(row.svg, svg) }
          : this.save(
              name,
              revision + 1,
              svg,
              note ?? "Restored " + a.selector + " from v" + a.from,
            );
      }
      case "preview_svg":
        return render({ svg: a.svg }, a);
      case "publish_draft":
      case "commit_draft": {
        if (revision === 0)
          check(
            !this.rows("SELECT 1 FROM art WHERE name=? LIMIT 1", name).length,
            "Stale revision",
          );
        else this.checkRevision(a);
        if (tool === "publish_draft") {
          const m = parse(a.svg);
          const svg = canonical(m);
          if (revision) protectLocks(this.get(name).svg, svg);
          const image = render({ svg }, a);
          return {
            ...image,
            ...this.share(name, revision, svg, note ?? "Work in progress", {
              elements: m.nodes.length,
              warnings: m.warnings,
            }),
            revision,
          };
        }
        const draft = this.rows(
          "SELECT d.svg,t.elements,t.bytes,t.warnings FROM drafts d LEFT JOIN draft_stats t USING(id) WHERE d.name=? AND d.id=? AND d.base=?",
          name,
          a.draft,
          revision,
        )[0];
        check(draft, "Draft missing or stale");
        const message = note ?? "Saved draft " + a.draft;
        if (draft.elements != null)
          return this.record(name, revision + 1, message, {
            key: draft.svg,
            elements: draft.elements,
            bytes: draft.bytes,
            warnings: JSON.parse(draft.warnings),
          });
        // Older drafts have no validation metadata.
        return this.save(name, revision + 1, this.body(draft.svg), message);
      }
      case "restore":
        this.checkRevision(a);
        return this.save(
          name,
          revision + 1,
          this.get(name, a.from).svg,
          "Restored revision " + a.from,
        );
      case "replace_svg":
        this.checkRevision(a);
        // A repeated raw upload must not generate a second set of random IDs.
        if (
          this.rows(
            "SELECT 1 FROM heads WHERE name=? AND revision=? AND submitted=?",
            name,
            revision,
            payloadKey(a.svg),
          ).length
        )
          return {
            name,
            revision,
            changed: false,
            warnings: parse(a.svg).warnings,
          };
        return this.save(name, revision + 1, a.svg, note || "Updated artwork");
      case "edit":
      case "batch_edit": {
        const files = a.files || [a];
        check(
          new Set(files.map((f) => f.name)).size === files.length,
          "Duplicate target",
        );
        const rows = files.map((f) => {
          const row = this.current(f);
          const { svg, results } = apply(
            row.svg,
            a.operations,
            true,
            context(f.name),
          );
          const changed = row.svg !== svg;
          const result =
            a.dryRun || !changed
              ? { name: f.name, revision: f.revision }
              : this.save(
                  f.name,
                  f.revision + 1,
                  svg,
                  note ||
                    a.operations
                      .map((o) => o.action)
                      .join(", ")
                      .slice(0, 300),
                  undefined,
                  true,
                );
          const summary = operationSummary(results, a.detail);
          return {
            ...result,
            changed,
            ...summary,
            ...(summary.warnings
              ? {
                  warnings: [
                    ...new Set([
                      ...(result.warnings ?? []),
                      ...summary.warnings,
                    ]),
                  ],
                }
              : {}),
          };
        });
        return { dryRun: a.dryRun, files: rows };
      }
      case "preview_edit": {
        const original = this.current(a);
        const { svg, results, stats } = apply(
          original.svg,
          a.operations,
          true,
          context(name),
        );
        const image = render({ svg }, a, a.mode === "result" ? null : original);
        const shared =
          a.showInReview === false
            ? {}
            : this.share(
                name,
                revision,
                svg,
                note ||
                  "Previewed " +
                    a.operations
                      .map((o) => o.action)
                      .join(", ")
                      .slice(0, 285),
                stats,
              );
        return { ...operationSummary(results, a.detail), ...image, ...shared };
      }
      case "palette":
        return paints(parse(this.get(name, revision).svg));
      case "render":
        if (a.view) return inspection(this.get(name, revision), a);
        return render(this.get(name, revision), a);
      case "compare": {
        const row = this.get(name, revision);
        const source =
          a.source ??
          (!a.beforeName &&
            !a.beforeRevision &&
            row.revision === 1 &&
            !!this.originalOwner(name));
        const base = source
          ? { sourceOnly: true, source: this.original(name) }
          : this.get(
              a.beforeName || name,
              a.beforeRevision ?? (a.beforeName ? undefined : row.revision - 1),
            );
        check(!source || base.source, "Missing source image");
        return render(row, a, base);
      }
      case "export_artwork":
        return exportArtwork(this, a, this.encodeWebp);
      case "export_batch":
        return { base64: this.zip(a.names).toString("base64") };
    }
  }
}
