// Only immutable revision IDs participate in the cache. A write changes the
// lookup for "latest" while old revisions remain valid until LRU eviction.
const cached = new Set([
  "render",
  "render_high_resolution",
  "compare",
  "export_artwork",
  "validate_rendering",
  "preview_svg",
]);

export function cacheArguments(store, tool, a) {
  if (!cached.has(tool)) return null;
  if (tool === "preview_svg") return { args: a, current: () => true };
  const heads = new Map();
  const current = (name) => {
    if (!heads.has(name)) heads.set(name, store.metadata(name).revision);
    return heads.get(name);
  };
  const key = { ...a, revision: a.revision ?? current(a.name) };
  if (tool === "compare" && a.beforeName && !a.source)
    key.beforeRevision = a.beforeRevision ?? current(a.beforeName);
  if (tool === "export_artwork" && a.format === "symbol")
    key.dependencies = (a.additionalNames ?? []).map(current);
  return {
    args: key,
    current: () => {
      for (const [name, revision] of heads)
        if (store.metadata(name).revision !== revision) return false;
      return true;
    },
  };
}

export class ImageCache {
  entries = new Map();
  clear() {
    this.entries.clear();
  }
  get(key) {
    const hit = this.entries.get(key);
    if (hit) {
      this.entries.delete(key);
      this.entries.set(key, hit);
    }
    return hit;
  }
  retain(key, value, bytes) {
    if (bytes > 3000000) return;
    this.entries.delete(key);
    if (this.entries.size >= 3)
      this.entries.delete(this.entries.keys().next().value);
    this.entries.set(key, value);
  }
}
