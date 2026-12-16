import { test } from "node:test";
import assert from "node:assert/strict";
import Ajv from "ajv/dist/2020.js";
import { catalog } from "../src/access.js";
import { tools } from "../src/schemas.js";
import { checkTools } from "../public/check-tools.js";
test("all published tool inputs compile as JSON Schema 2020-12", () => {
  const validate = new Ajv({ strict: true, strictRequired: true });
  for (const bearer of [true, false]) {
    const list = catalog(bearer);
    for (const tool of list) validate.compile(tool.inputSchema);
    if (!bearer) checkTools(list);
  }
});
test("discovery preflight rejects legacy tuple definitions", () => {
  const list = structuredClone(catalog(false));
  list.find((t) => t.name === "render").inputSchema.properties.crop.items = [
    { type: "number" },
  ];
  assert.throws(() => checkTools(list), /render/);
});
test("compact operation descriptors preserve every action and strict execution checks", () => {
  const args = {
    name: "a.svg",
    revision: 1,
    operations: [
      { action: "path", selector: "path", matrix: [1, 0, 0, 1, 4, 5] },
    ],
  };
  for (const name of ["edit", "preview_edit", "batch_edit"]) {
    const props =
      tools[name].definition.inputSchema.properties.operations.items.properties;
    for (const action of props.action.enum)
      assert(
        tools.edit.schema.shape.operations.element.options.find(
          (v) => v.shape.action.value === action,
        ),
      );
    assert.equal(
      props.action.enum.length,
      tools.edit.schema.shape.operations.element.options.length,
    );
  }
  assert(tools.edit.schema.safeParse(args).success);
  assert(
    !tools.edit.schema.safeParse({
      ...args,
      operations: [{ action: "set", selector: "path" }],
    }).success,
  );
  assert(
    !tools.render.schema.safeParse({ name: "a.svg", crop: [0, 0, 0, 20] })
      .success,
  );
});
