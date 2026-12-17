import { parse, serialize, select, check } from "./svg.js";

export function identify(svg, legacy = false) {
  return canonical(parse(svg), legacy);
}

export function assignIds(m, legacy = false) {
  const ids = m.ids;
  let i = 0;
  for (const el of m.nodes) {
    if (
      el.hasAttribute("id") ||
      /^(title|desc|metadata|style)$/.test(el.tagName)
    )
      continue;
    let id;
    do {
      id =
        "fw-" + (legacy ? "legacy-" + ++i : crypto.randomUUID().slice(0, 13));
    } while (ids.has(id));
    ids.set(id, el);
    el.setAttribute("id", id);
  }
}

export function canonical(m, legacy = false) {
  assignIds(m, legacy);
  const result = serialize(m.root);
  check(
    Buffer.byteLength(result) <= 800000,
    "SVG with identifiers exceeds 800 KB",
  );
  return result;
}
export const attrs = (e) =>
  Object.fromEntries(Array.from(e.attributes, (a) => [a.name, a.value]));
const map = (m) =>
  new Map(
    m.nodes
      .filter((e) => e.hasAttribute("id"))
      .map((e) => [e.getAttribute("id"), e]),
  );
function parent(e) {
  return e.parentNode?.getAttribute?.("id") ?? null;
}
function previous(e) {
  let n = e.previousSibling;
  while (n && !n.tagName) n = n.previousSibling;
  return n?.getAttribute("id") ?? null;
}
export function differences(a, b, offset = 0, limit = 40) {
  const left = map(parse(a)),
    right = map(parse(b)),
    changes = [];
  for (const id of new Set([...left.keys(), ...right.keys()])) {
    const x = left.get(id),
      y = right.get(id);
    if (!x || !y) {
      changes.push({
        id,
        change: x ? "removed" : "added",
        tag: (x || y).tagName,
        parent: parent(x || y),
      });
      continue;
    }
    const data = (e) => ({
      ...attrs(e),
      $tag: e.tagName,
      $parent: parent(e),
      $after: previous(e),
      $text: Array.from(e.childNodes)
        .filter((n) => n.nodeType === 3)
        .map((n) => n.data)
        .join("")
        .trim(),
    });
    const before = data(x),
      after = data(y),
      attributes = [];
    for (const k of new Set([...Object.keys(before), ...Object.keys(after)]))
      if (before[k] !== after[k])
        attributes.push({
          key: k,
          before: before[k]?.slice(0, 160) ?? null,
          after: after[k]?.slice(0, 160) ?? null,
        });
    if (attributes.length)
      changes.push({ id, tag: y.tagName, change: "changed", attributes });
  }
  return {
    total: changes.length,
    changes: changes.slice(offset, offset + limit),
  };
}
export function restoreElement(now, old, selector) {
  const m = parse(now),
    past = parse(old),
    elements = select(past, selector);
  check(
    elements.length === 1 && elements[0] !== past.root,
    "Choose one element below the root",
  );
  const el = elements[0],
    current = map(m),
    existing = current.get(el.getAttribute("id"));
  const copy = m.doc.importNode(el, true);
  if (existing) existing.parentNode.replaceChild(copy, existing);
  else {
    const host = current.get(parent(el));
    check(host, "Restore the parent layer first");
    const prev = current.get(previous(el));
    host.insertBefore(
      copy,
      prev?.parentNode === host ? prev.nextSibling : host.firstChild,
    );
  }
  return serialize(m.root);
}
// Capture immutable snapshots before mutating a shared request-local tree.
export function snapshotLocks(m, unlock = false) {
  const locks = [];
  for (const [id, e] of m.ids) {
    if (e.getAttribute("data-locked") !== "true") continue;
    const copy = unlock ? e.cloneNode(true) : e;
    if (unlock) copy.removeAttribute("data-locked");
    locks.push({
      id,
      parentId: parent(e),
      xml: serialize(e),
      unlocked: unlock ? serialize(copy) : null,
    });
  }
  return locks;
}
export function verifyLocks(locks, m) {
  for (const { id, parentId, xml, unlocked } of locks) {
    const n = m.ids.get(id);
    check(
      n &&
        parent(n) === parentId &&
        serialize(n) ===
          (unlocked && !n.hasAttribute("data-locked") ? unlocked : xml),
      "Unlock layer #" + id + " first",
    );
  }
}
export function protectLocks(before, after, unlock = false) {
  if (!before.includes("data-locked")) return;
  verifyLocks(snapshotLocks(parse(before), unlock), parse(after));
}
