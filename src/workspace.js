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
import { tools } from "./schemas.js";

export class Store {
  constructor(sql) {
    this.sql = sql;
    sql.exec(
      "CREATE TABLE IF NOT EXISTS art(name TEXT,revision INTEGER,svg TEXT,note TEXT,created INTEGER,PRIMARY KEY(name,revision));CREATE TABLE IF NOT EXISTS originals(name TEXT PRIMARY KEY,source BLOB);CREATE TABLE IF NOT EXISTS log(id INTEGER PRIMARY KEY,note TEXT,name TEXT,percent INTEGER,created INTEGER)",
    );
    // Separate metadata preserves historical rows and older writers. Missing
    // metadata means the revision may still need legacy identifier handling.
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
  }
  rows(query, ...args) {
    return this.sql.exec(query, ...args).toArray();
  }
  files() {
    return this.rows(
      `SELECT a.*, (SELECT max(d.id) FROM drafts d WHERE d.name=a.name AND d.base=a.revision) AS draft
        FROM (SELECT name,max(revision) AS revision,created FROM (
        SELECT name,revision,created FROM art UNION ALL SELECT name,0,created FROM drafts WHERE base=0) GROUP BY name) a
        ORDER BY created DESC,name`,
    );
  }
  state() {
    return {
      files: this.files(),
      events: this.rows("SELECT * FROM log ORDER BY id DESC LIMIT 100"),
    };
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
  preview(name, base, svg, note) {
    const id = this.log(note, name, null, base);
    this.sql.exec("UPDATE log SET draft=? WHERE id=?", id, id);
    this.sql.exec(
      "INSERT INTO drafts VALUES(?,?,?,?,?,?)",
      id,
      name,
      base,
      note,
      Date.now(),
      svg,
    );
    // Keep temporary previews bounded independently from saved revisions.
    this.sql.exec(
      "DELETE FROM drafts WHERE id IN (SELECT id FROM drafts ORDER BY id DESC LIMIT -1 OFFSET 12)",
    );
    this.sql.exec(
      "UPDATE log SET draft=NULL, revision=NULL, note=note || ' (draft expired)' WHERE draft IS NOT NULL AND draft NOT IN (SELECT id FROM drafts)",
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
    return row.svg;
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
    if (elements != null) return record;
    // Never make large legacy revisions unreadable just because adding IDs would exceed the limit.
    try {
      return { ...record, svg: identify(row.svg, true) };
    } catch (e) {
      if (!/identifiers/.test(e.message)) throw e;
      return record;
    }
  }
  original(name) {
    return this.rows("SELECT source FROM originals WHERE name=?", name)[0]
      ?.source;
  }
  history(name) {
    return this.rows(
      "SELECT revision,created,note,(SELECT group_concat(label, ' · ') FROM checkpoints c WHERE c.name=art.name AND c.revision=art.revision) AS checkpoint FROM art WHERE name=? ORDER BY revision DESC",
      name,
    );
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
    if (revision === 1) {
      check(
        !this.rows("SELECT 1 FROM art WHERE name=?", name).length,
        "Already exists: " + name,
      );
      check(
        this.rows("SELECT count(DISTINCT name) AS n FROM art")[0].n < 100,
        "Workspace limit is 100 files",
      );
    }
    const clean = canonical(m);
    if (!checked && revision > 1) protectLocks(this.get(name).svg, clean);
    check(Buffer.byteLength(clean) <= 800000, "SVG exceeds 800 KB");
    this.sql.exec(
      "INSERT INTO art(name,revision,svg,note,created) VALUES (?,?,?,?,?)",
      name,
      revision,
      clean,
      note,
      Date.now(),
    );
    this.sql.exec(
      "INSERT INTO art_stats VALUES(?,?,?,?)",
      name,
      revision,
      m.nodes.length,
      Buffer.byteLength(clean),
    );
    if (source)
      this.sql.exec("INSERT INTO originals VALUES (?,?)", name, source);
    this.log(note, name, null, revision);
    return { name, revision, warnings: m.warnings };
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
    return this.executeValidated(tool, tools[tool].schema.parse(input), link);
  }
  executeValidated(tool, a, link) {
    const { name, revision, note } = a;
    if (tools[tool].query)
      return precision(parse(this.get(name, revision).svg), {
        ...a,
        action: tool,
      });
    if (tools[tool].feature || tool === "transaction") {
      const original = this.current(a);
      const { svg, results } = apply(
        original.svg,
        a.operations ?? [{ ...a, action: tool }],
        true,
      );
      const image = render({ svg }, a);
      const meta = tool === "transaction" ? { results } : results[0];
      const saved = a.dryRun
        ? {
            name,
            revision,
            ...(a.showInReview
              ? {
                  draft: this.preview(
                    name,
                    revision,
                    svg,
                    note ?? "Proposed changes",
                  ),
                }
              : {}),
          }
        : this.save(name, revision + 1, svg, note ?? tool, undefined, true);
      return {
        ...saved,
        ...meta,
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
        return this.state();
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
      case "inspect":
        return inspect(this.get(name, revision).svg, a.offset, a.limit);
      case "measure":
        return measure(this.get(name, revision).svg, a.selector, a.offset);
      case "history":
        return {
          revisions: this.history(name),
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
          this.original(name),
        );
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
        if (revision === 0) check(!this.history(name).length, "Stale revision");
        else this.current(a);
        if (tool === "publish_draft") {
          const svg = identify(a.svg);
          if (revision) protectLocks(this.get(name).svg, svg);
          const image = render({ svg }, a);
          return {
            ...image,
            draft: this.preview(
              name,
              revision,
              svg,
              note ?? "Work in progress",
            ),
            revision,
          };
        }
        check(
          this.drafts(name).some(
            (d) => d.id === a.draft && d.base === revision,
          ),
          "Draft missing or stale",
        );
        return this.save(
          name,
          revision + 1,
          this.draft(name, a.draft),
          note ?? "Saved draft " + a.draft,
        );
      }
      case "restore":
        this.current(a);
        return this.save(
          name,
          revision + 1,
          this.get(name, a.from).svg,
          "Restored revision " + a.from,
        );
      case "replace_svg":
        this.current(a);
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
          const { svg, results } = apply(row.svg, a.operations, true);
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
          return { ...result, changed, results };
        });
        return { dryRun: a.dryRun, files: rows };
      }
      case "preview_edit": {
        const original = this.current(a);
        const { svg, results } = apply(original.svg, a.operations, true);
        const image = render({ svg }, a, a.mode === "result" ? null : original);
        const draft =
          a.showInReview === false
            ? undefined
            : this.preview(
                name,
                revision,
                svg,
                note ||
                  "Previewed " +
                    a.operations
                      .map((o) => o.action)
                      .join(", ")
                      .slice(0, 285),
              );
        return { results, ...image, draft };
      }
      case "palette":
        return paints(parse(this.get(name, revision).svg));
      case "render":
        return render(this.get(name, revision), a);
      case "compare": {
        const row = this.get(name, revision);
        const source =
          a.source ??
          (!a.beforeName &&
            !a.beforeRevision &&
            row.revision === 1 &&
            !!this.original(name));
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
