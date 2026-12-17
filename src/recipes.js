import { actions } from "./schemas.js";
import { check } from "./svg.js";

export function recipe(store, id) {
  const row = store.rows("SELECT steps FROM recipes WHERE id=?", id)[0];
  check(row, "Unknown recipe " + id);
  return JSON.parse(row.steps);
}
function bind(steps, bindings = {}) {
  // Bind whole scalar values only. Never interpolate keys, XML, or action names.
  let replaced = 0;
  const mapped = steps.map((step) =>
    JSON.parse(
      JSON.stringify(step, (key, value) => {
        if (
          key === "action" ||
          !["string", "number", "boolean"].includes(typeof value) ||
          !Object.hasOwn(bindings, value)
        )
          return value;
        const next = bindings[value];
        replaced += String(next).length;
        check(replaced <= 160000, "Bindings exceed recipe budget");
        return next;
      }),
    ),
  );
  check(
    Buffer.byteLength(JSON.stringify(mapped)) <= 160000,
    "Expanded recipe too large",
  );
  return mapped.map((step) => actions.parse(step));
}
export function expandSteps(store, ops, bindings) {
  const output = [];
  for (const op of ops) {
    if (op.action !== "apply_recipe") output.push(op);
    else output.push(...bind(recipe(store, op.params.id), op.params.bindings));
    check(output.length <= 60, "Expanded operation limit exceeded");
  }
  check(
    !output.some((o) => o.action === "apply_recipe"),
    "Nested recipes are disabled",
  );
  check(
    Buffer.byteLength(JSON.stringify(output)) <= 160000,
    "Expanded recipe too large",
  );
  return bindings ? bind(output, bindings) : output;
}
