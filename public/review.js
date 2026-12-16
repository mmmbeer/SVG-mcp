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
