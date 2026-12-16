// Lightweight browser preflight for the schema subset used by this server.
// The deployment tests also compile every descriptor with a 2020-12 validator.
export function checkTools(tools) {
  const names = new Set();
  for (const tool of tools) {
    const fail = (reason) => {
      throw Error(tool.name + " — " + reason);
    };
    if (
      !/^[a-zA-Z0-9_-]{1,64}$/.test(tool.name) ||
      names.has(tool.name) ||
      !tool.description
    )
      fail("Invalid tool definition");
    names.add(tool.name);
    if (tool.inputSchema?.type !== "object")
      fail("Expected an object input schema");
    function check(schema) {
      if (
        !schema ||
        typeof schema.type !== "string" ||
        schema.oneOf ||
        schema.prefixItems ||
        schema.additionalItems !== undefined
      )
        fail("Unsupported schema shape");
      if (schema.type === "array") check(schema.items);
      if (schema.type === "object") {
        for (const key of schema.required ?? [])
          if (!Object.hasOwn(schema.properties, key))
            fail("Missing property " + key);
        for (const child of Object.values(schema.properties)) check(child);
      }
    }
    check(tool.inputSchema);
  }
  if (!names.has("create_workspace"))
    throw Error("Workspace creation is unavailable");
}
