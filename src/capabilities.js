import { z } from "zod";

const number = z.number().min(-1e7).max(1e7),
  positive = number.positive(),
  index = z.int().nonnegative(),
  id = z.string().regex(/^[A-Za-z_][\w.-]{0,79}$/),
  sel = z.string().min(1).max(128),
  point = z.array(number).length(2),
  box = z
    .array(number)
    .length(4)
    .refine((b) => b[2] > 0 && b[3] > 0, "Expected positive dimensions"),
  obj = z.strictObject,
  axis = z.enum(["x", "y"]),
  color = z.string().min(1).max(128),
  paint = obj({
    fill: color.optional(),
    stroke: color.optional(),
    "stroke-width": number.nonnegative().optional(),
    opacity: number.min(0).max(1).optional(),
    "stroke-linejoin": z.enum(["round", "bevel", "miter"]).optional(),
    "stroke-linecap": z.enum(["round", "butt", "square"]).optional(),
    "fill-opacity": number.min(0).max(1).optional(),
    "stroke-opacity": number.min(0).max(1).optional(),
  }),
  source = obj({
    name: z.string().max(100),
    revision: index.positive(),
  }).optional(),
  envelope = z.array(point).length(4),
  effect = z.discriminatedUnion("type", [
    obj({ type: z.literal("mirror"), axis }),
    obj({ type: z.literal("rotate"), degrees: number }),
    obj({ type: z.literal("scale"), x: positive, y: positive }),
    obj({ type: z.literal("warp"), corners: envelope }),
    obj({ type: z.literal("smooth"), factor: number.min(0).max(1) }),
    obj({ type: z.literal("simplify"), tolerance: positive }),
  ]);
export const stack = z.array(effect).max(12);
export const rules = z
  .array(
    obj({
      type: z.enum([
        "center_on_axis",
        "concentric",
        "equal_width",
        "equal_height",
        "equal_size",
        "gap",
        "mirror",
        "parallel",
        "perpendicular",
        "shared_endpoint",
        "tangent",
        "contain",
        "distance",
        "midpoint",
      ]),
      target: sel,
      reference: sel,
      other: sel.optional(),
      axis: axis.optional(),
      offset: number.optional(),
      angle: number.optional(),
      end: z.enum(["start", "end"]).optional(),
      referenceEnd: z.enum(["start", "end"]).optional(),
    }),
  )
  .max(16);

export const checks = z
  .array(
    obj({
      selector: sel.optional(),
      minimumVisibility: number.min(0).max(1).optional(),
      centeredOn: sel.optional(),
      axis: axis.optional(),
      containedWithin: sel.optional(),
      tolerance: number.nonnegative().optional(),
      preserve: z
        .enum([
          "element",
          "viewBox",
          "palette",
          "silhouette",
          "outside",
          "pixels",
        ])
        .optional(),
      region: box.optional(),
      maxChanged: index.optional(),
    }),
  )
  .min(1)
  .max(10);
export const views = [
  "wireframe",
  "element_ids",
  "node_map",
  "handles",
  "bounding_boxes",
  "overlap",
  "curvature",
  "negative_space",
  "contrast",
  "selection",
  "contact_sheet",
  "regions",
];
export const queryFields = {
  selector: sel.optional(),
  paint: color.optional(),
  inside: sel.optional(),
  region: box.optional(),
  analysis: z.enum(["visibility", "symmetry", "regions", "library"]).optional(),
  checks: checks.optional(),
  beforeRevision: index.positive().optional(),
  proofSize: index.min(64).max(768).optional(),
};
export const renderFields = {
  view: z.enum(views).optional(),
  selector: sel.optional(),
  sizes: z.array(index.min(16).max(1024)).min(1).max(6).optional(),
  backgrounds: z
    .array(z.string().regex(/^#[0-9a-fA-F]{6}$/))
    .min(1)
    .max(3)
    .optional(),
};
const bindings = z.record(
  z.string().max(128),
  z.union([number, z.boolean(), z.string().max(512)]),
);
export const variantFields = {
  saveRecipe: id.optional(),
  variants: z
    .array(
      obj({
        name: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9 _.-]{0,95}\.svg$/i),
        bindings,
      }),
    )
    .min(1)
    .max(12)
    .optional(),
};
const registry = new Map();
export const extraActions = [];
function operation(action, description, fields, example, selector = true) {
  const schema = obj({
    action: z.literal(action),
    ...(selector ? { selector: sel } : {}),
    params: obj(fields),
  });
  extraActions.push(schema);
  registry.set(action, {
    description,
    example: {
      action,
      ...(selector ? { selector: "#part" } : {}),
      params: example,
    },
    schema,
  });
}
operation(
  "apply_constraints",
  "Solve ordered sibling constraints. Persist to reapply on future edits. An empty list clears persistent constraints.",
  { constraints: rules, persist: z.boolean().optional() },
  {
    constraints: [
      {
        target: "#flame",
        reference: "#body",
        type: "center_on_axis",
        axis: "x",
      },
    ],
    persist: true,
  },
  false,
);
operation(
  "edit_curve_nodes",
  "Edit local handles and node types. Indices start at zero.",
  {
    subpath: index.optional(),
    nodes: z
      .array(
        obj({
          index,
          type: z.enum(["cusp", "smooth", "symmetric", "auto"]),
          point: point.optional(),
          handleIn: point.optional(),
          handleOut: point.optional(),
        }),
      )
      .min(1)
      .max(256),
  },
  { nodes: [{ index: 1, type: "auto" }] },
);
operation(
  "shape_builder",
  "Partition 2–8 closed siblings. Use render view regions first. Select numbered regions to merge or paint.",
  {
    keep: z.array(index).min(1).max(64),
    merge: z.boolean().optional(),
    preserveSources: z.boolean().optional(),
    fill: color.optional(),
    id: id.optional(),
  },
  { keep: [0, 1], merge: true },
);
operation(
  "refine_region",
  "Smooth or fit nodes to nearby reference edges inside a local rectangle. Pin chosen nodes.",
  {
    region: box,
    subpath: index.optional(),
    locked: z.array(index).max(256).optional(),
    strength: number.min(0).max(1).optional(),
    sourceRadius: index.min(1).max(16).optional(),
  },
  { region: [10, 10, 20, 20], strength: 0.5 },
);
operation(
  "variable_width_stroke",
  "Expand an open centerline into a filled path using ordered [fraction,width] samples including both ends.",
  {
    profile: z.array(point).min(2).max(64),
    interpolation: z.enum(["linear", "smooth"]).optional(),
    fill: color.optional(),
    samples: index.min(8).max(512).optional(),
  },
  {
    profile: [
      [0, 0],
      [0.5, 6],
      [1, 0],
    ],
  },
);
operation(
  "apply_brush",
  "Ink an open path with a variable-width brush.",
  {
    brush: z.enum(["ink", "calligraphy", "taper", "wave"]),
    width: positive,
    angle: number.optional(),
    fill: color.optional(),
    samples: index.min(8).max(512).optional(),
  },
  { brush: "calligraphy", width: 5, angle: 30 },
);
operation(
  "warp_geometry",
  "Bilinear envelope in local coordinates. Corners are TL, TR, BR, BL.",
  { corners: envelope },
  {
    corners: [
      [0, 0],
      [100, 10],
      [90, 80],
      [10, 100],
    ],
  },
);
operation(
  "apply_live_effect",
  "Add, update, remove, reorder or expand an editable path effect. Indices start at zero.",
  {
    mode: z.enum(["add", "update", "remove", "reorder", "expand"]),
    index: index.optional(),
    to: index.optional(),
    effect: effect.optional(),
  },
  { mode: "add", effect: { type: "mirror", axis: "x" } },
);
operation(
  "manage_appearance",
  "Layer paints back to front. Supply layers to replace a stack or restore the source.",
  {
    layers: z
      .array(obj({ paint, dx: number.optional(), dy: number.optional() }))
      .min(1)
      .max(10)
      .optional(),
    restore: z.boolean().optional(),
  },
  {
    layers: [
      { paint: { stroke: "#111", "stroke-width": 6 } },
      { paint: { fill: "#fff" } },
    ],
  },
);
operation(
  "manage_symbols",
  "Define a linked master, place an instance under a parent, or detach a use. Import masters from pinned revisions.",
  {
    mode: z.enum(["define", "place", "detach"]),
    id: id.optional(),
    instance: id.optional(),
    transform: z.string().max(256).optional(),
    paint: paint.optional(),
    fromFile: source,
  },
  { mode: "define", id: "hand" },
);
operation(
  "manage_styles",
  "Define, update, apply or detach named paint styles. Import from a pinned revision.",
  {
    mode: z.enum(["define", "apply", "detach"]),
    id,
    paint: paint.optional(),
    fromFile: source,
  },
  {
    mode: "define",
    id: "outline",
    paint: { stroke: "#282226", "stroke-width": 4 },
  },
);
operation(
  "apply_recipe",
  "Expand an immutable workspace recipe with exact scalar substitutions before execution.",
  { id, bindings: bindings.optional() },
  { id: "logo", bindings: { "#abc": "#def" } },
  false,
);
export const discovery = {
  capabilities: z.boolean().optional(),
  operation: z.string().max(100).optional(),
  search: z.string().max(80).optional(),
  recipe: id.optional(),
};
// Read and workflow capabilities are routes through existing tools.
const routes = [
  [
    "render_inspection",
    "render",
    "Label geometry, handles and regions or isolate a selection.",
    { view: "handles", selector: "#hand" },
  ],
  [
    "render_contact_sheet",
    "render",
    "Compare multiple raster sizes and backgrounds.",
    { view: "contact_sheet", sizes: [16, 32, 64, 256] },
  ],
  [
    "analyze_visibility",
    "inspect",
    "Estimate visibility and occlusion at a proof resolution.",
    { analysis: "visibility", selector: "#eye", proofSize: 512 },
  ],
  [
    "detect_symmetry",
    "inspect",
    "Compare reflected and rotated alpha silhouettes.",
    { analysis: "symmetry", selector: "#body" },
  ],
  [
    "validate_appearance",
    "inspect",
    "Test visibility, centering and containment. Supply the same checks to transaction to block failed saves.",
    { checks: [{ selector: "#eye", minimumVisibility: 0.9 }] },
  ],
  [
    "validate_preservation",
    "inspect",
    "Check a previous revision or gate a transaction against the base.",
    {
      beforeRevision: 1,
      checks: [{ preserve: "outside", region: [0, 0, 50, 40] }],
    },
  ],
  [
    "query_elements",
    "inspect",
    "Find elements by selector, parent, paint and local region.",
    { inside: "#icon", paint: "#ffffff" },
  ],
  [
    "inspect_element",
    "inspect",
    "Inspect one object and its relationships.",
    { selector: "#hand" },
  ],
  [
    "run_checks",
    "inspect",
    "Evaluate all checks together.",
    { checks: [{ selector: "#eye", containedWithin: "#face" }] },
  ],
  [
    "generate_variants",
    "transaction",
    "Create new files without modifying the template.",
    {
      operations: [
        { action: "set", selector: "#body", attributes: { fill: "red" } },
      ],
      variants: [{ name: "blue.svg", bindings: { red: "blue" } }],
    },
  ],
  [
    "save_recipe",
    "transaction",
    "Save an immutable workspace recipe with a successful commit.",
    {
      saveRecipe: "ink",
      operations: [
        { action: "set", selector: "#body", attributes: { stroke: "#222" } },
      ],
    },
  ],
  [
    "list_capabilities",
    "workspace",
    "Search the operation catalog.",
    { search: "paint" },
  ],
  [
    "describe_operation",
    "workspace",
    "Read parameters and a usage example.",
    { operation: "apply_brush" },
  ],
];
export function describe(actions, tools, { operation, search }) {
  const items = actions.options.map((schema) => {
    const name = schema.shape.action.value;
    return {
      name,
      via: "transaction",
      schema,
      description: tools[name]?.definition.description,
      ...registry.get(name),
    };
  });
  for (const [name, t] of Object.entries(tools))
    if (!items.some((i) => i.name === name))
      items.push({
        name,
        via: name,
        schema: t.schema,
        description: t.definition.description,
      });
  for (const [name, via, description, example] of routes)
    items.push({ name, via, description, example });
  if (operation) {
    const entry = items.find((i) => i.name === operation);
    if (!entry) throw Error("Unknown operation " + operation);
    const { schema, ...data } = entry;
    return {
      ...data,
      input:
        !schema || data.via === operation
          ? tools[data.via].definition.inputSchema
          : z.toJSONSchema(schema, { io: "input" }),
    };
  }
  return items
    .filter(
      (i) =>
        !search ||
        [i.name, i.description]
          .join(" ")
          .toLowerCase()
          .includes(search.toLowerCase()),
    )
    .map(({ name, via, description }) => ({ name, via, description }));
}
export { paint as paintSchema };
