import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { Store } from "../src/workspace.js";
import {
  reviewRows,
  versions,
  prior,
  target,
  asset,
} from "../public/review.js";

function database() {
  const db = new DatabaseSync(":memory:");
  return {
    exec(query, ...args) {
      if (!args.length && !/^(SELECT|PRAGMA)/.test(query))
        return db.exec(query);
      const rows = db.prepare(query).all(...args);
      return { toArray: () => rows };
    },
  };
}
test("pre-file progress stays unlinked and later progress records the right file and version", () => {
  const store = new Store(database());
  store.execute("progress", { note: "Starting" });
  assert.equal(store.state().events[0].revision, null);
  store.save("a.svg", 1, "<svg/>", "First");
  store.save("b.svg", 1, "<svg/>", "Second file");
  store.execute("progress", { note: "Working", name: "a.svg" });
  store.save("a.svg", 2, "<svg/>", "Newer");
  const event = store.state().events.find((e) => e.note === "Working");
  assert.equal(event.name, "a.svg");
  assert.equal(event.revision, 1);
  assert.equal(versions({ history: store.history("a.svg") }, event).length, 1);
});
test("a draft follows the original, remains distinct from ZIP inputs and never crosses files", () => {
  const s = new Store(database()),
    name = "a.svg";
  s.save(name, 1, "<svg/>", "First");
  const id = s.preview(name, 1, "<svg><rect/></svg>", "Trial");
  s.execute("progress", { note: "Checking the rectangle" });
  const step = s.state().events[0];
  assert.equal(step.name, name);
  assert.equal(target(step), -id);
  assert.equal(s.files()[0].draft, id);
  assert(!s.get(name).svg.includes("rect"));
  assert(s.draft(name, id).includes("rect"));
  assert.throws(() => s.draft("b.svg", id));
  s.preview(name, 1, "<svg><circle/></svg>", "Later trial");
  s.save(name, 2, "<svg/>", "Finished");
  assert.equal(s.files()[0].draft, null);
  const list = versions(
    { history: s.history(name), drafts: s.drafts(name), source: true },
    step,
  );
  assert.deepEqual(
    list.map((i) => i.revision),
    [-id, 1, 0],
  );
  assert.equal(prior(list, -id), 1);
  assert.equal(asset(list[0], name), "draft?name=a.svg&id=" + id);
  assert.equal(asset(list[2], name), "original?name=a.svg");
});
test("existing workspaces retain their history after migration", () => {
  const sql = database();
  sql.exec(
    "CREATE TABLE log(id INTEGER PRIMARY KEY,note TEXT,name TEXT,percent INTEGER,created INTEGER); CREATE TABLE art(name TEXT,revision INTEGER,svg TEXT,note TEXT,created INTEGER,PRIMARY KEY(name,revision)); INSERT INTO art VALUES('old.svg',1,'<svg/>','v1',10),('old.svg',2,'<svg/>','v2',40); INSERT INTO log VALUES(1,'inspect','old.svg',25,20)",
  );
  new Store(sql);
  const s = new Store(sql);
  assert.equal(s.state().events[0].revision, 1);
  assert.equal(s.history("old.svg").length, 2);
});
test("temporary preview retention never truncates saved versions", () => {
  const s = new Store(database()),
    name = "history.svg";
  for (let i = 1; i <= 21; i++) s.save(name, i, "<svg/>", "Saved");
  for (let i = 0; i < 14; i++) s.preview(name, 21, "<svg/>", "Proposed");
  assert.equal(s.drafts(name).length, 12);
  const expired = s
    .state()
    .events.filter((e) => e.note.endsWith("(draft expired)"));
  assert.equal(expired.length, 2);
  assert(expired.every((e) => target(e) === null));
  assert.equal(s.history(name).length, 21);
  assert.equal(
    versions(
      { history: s.history(name), drafts: s.drafts(name) },
      s.state().events.at(-1),
    )[0].revision,
    1,
  );
});

test("first load and file switches always use the requested artwork", () => {
  const saved = { revision: 1, note: "First" };
  const details = { history: [saved] };
  const previous = { revision: 1, svg: "<svg/>" };
  assert.equal(reviewRows(details, null, "a.svg", null, [])[0], saved);
  assert.equal(
    reviewRows(details, null, "b.svg", "a.svg", [previous])[0],
    saved,
  );
  const withDraft = { ...details, drafts: [{ id: 2, base: 1 }] };
  const rows = reviewRows(withDraft, null, "a.svg", "a.svg", [previous]);
  assert.equal(rows[0].revision, -2);
  assert.equal(rows[1], previous);
});
