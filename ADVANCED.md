# Drawing and checking artwork with Fairway SVG

The MCP catalog still has 77 tools. Use the existing workspace key on each call. Examples omit the key. Keep it out of recipes, artwork and notes.

## Discover operations

Call `workspace` with `{"capabilities":true}` for the catalog. Use `{"search":"brush"}` to filter it or `{"operation":"apply_brush"}` for the schema, route and example. Read `via` to find the MCP tool. Workflow examples show the additional fields to supply alongside the file name and revision. Edit examples are entries in `operations`.

New drawing actions use `action`, `selector` and a strict `params` object. Omit the selector for constraints and recipes. Existing actions keep their original fields. Use drawing actions in `transaction`, `edit`, `preview_edit` or `batch_edit`. Use `transaction` for checked commits, recipe creation and variant generation. It defaults to a private dry run.

## Inspect and protect a revision

1. Call `inspect` with `name` and a selector. Filter by `paint`, `inside` or a local `region` array of x, y, width and height. Results include child IDs, references and local bounds for paths and primitives.
2. Call `render` with `view: "node_map"` for numbered anchors. Multiple shapes use shape.node labels. Read `labels` for the element ID and subpath. Use the same revision for edits.
3. Preview the transaction. Inspect the PNG and the report. Use `dryRun: false` with the same base revision to save. A failing check blocks the commit and the creation of a shared draft. A private dry run returns the failing report.

```json
{
  "name": "mascot.svg",
  "revision": 4,
  "operations": [
    {
      "action": "edit_curve_nodes",
      "selector": "#hand",
      "params": { "nodes": [{ "index": 3, "type": "auto" }] }
    }
  ],
  "proofSize": 512,
  "checks": [
    { "selector": "#eye", "minimumVisibility": 0.9 },
    { "selector": "#pupil", "containedWithin": "#eye", "maxChanged": 2 },
    { "selector": "#hat", "centeredOn": "#face", "axis": "x", "tolerance": 1 },
    { "preserve": "element", "selector": "#face" },
    { "preserve": "outside", "region": [30, 45, 20, 28] }
  ]
}
```

| Capability | How to use it |
| --- | --- |
| Inspection rendering | Choose a render view from `wireframe`, `element_ids`, `node_map`, `handles`, `bounding_boxes`, `overlap`, `curvature`, `negative_space`, `contrast`, `selection` and `regions`. The contrast view shows luminance on white. Curvature flags abrupt changes at joins. Use a narrow selector on dense art. |
| Visibility | Use `inspect` with `analysis: "visibility"` and a selector matching up to eight objects. For one object, the report names overlapping elements among the first eight later siblings across its ancestor chain. The aggregate visibility estimate includes all later layers. |
| Preservation | Use `preserve` with `element`, `palette`, `viewBox`, `pixels`, `silhouette` or `outside`. Supply `beforeRevision` when calling `inspect`. Transactions compare to their base. Element checks compare serialized markup and parent ID. Palette checks compare explicit colors. |
| Appearance | Pass up to ten checks to `inspect` or `transaction`. Visibility uses 0–1, centering uses document units, pixel comparisons use per-channel tolerance and `maxChanged` counts pixels. Containment tests painted coverage. |
| Contact sheets | Use `render` with `view: "contact_sheet"`, `sizes: [16,32,64,256]` and `backgrounds: ["#ffffff","#172033"]`. Columns follow sizes and rows follow backgrounds. Proofs larger than 512 pixels are scaled into the cell. |

Visibility, centering, containment, symmetry and pixel checks sample the rendered canvas. Set `proofSize` from 64 to 768 pixels on the long side. The default is 384. Small features can disappear between samples. Visibility compares isolated alpha with and without masks, clips and opacity, then accounts for artwork above the target. Nested compositing and stylesheet overrides can affect estimates. Use `compare` or a full-resolution proof for final review.

## Construct geometry

| Action or analysis | Behavior |
| --- | --- |
| `apply_constraints` | Supply up to 16 `constraints` with `target`, `reference` and `type`. Use untransformed sibling shapes. Choose center_on_axis, concentric, equal_width, equal_height, equal_size, gap, distance, midpoint, mirror, parallel, perpendicular, shared_endpoint, tangent or contain. Containment uses bounds. Midpoint uses a second reference named `other`. |
| `edit_curve_nodes` | Supply a subpath and a list of zero-based nodes. Set the type to `auto`, `smooth`, `symmetric` or `cusp`. Handles are relative to the anchor. A cusp without explicit handles clears both. |
| `shape_builder` | Select 2–8 untransformed closed simple siblings. Preview with `render` view `regions` or `inspect` analysis `regions`. Set `keep` to the region numbers. The default merges retained regions and replaces the sources. Use `merge: false` for separate paths and `preserveSources: true` to hide the originals. |
| Symmetry detection | Set `analysis: "symmetry"` on `inspect`. Scores compare the alpha silhouette around its painted bounds across horizontal, vertical and 180-degree transformations. A score of 1 indicates a match at this resolution. |
| `refine_region` | Smooth nodes in a local rectangle. Use `locked` for pinned indices. On an untransformed trace, `sourceRadius` searches nearby edges on the stored source sampled at up to 1024 pixels. Adjacent curves can extend outside the rectangle. Use an outside check to enforce pixel preservation. |

A persistent constraint set replaces the previous set. It runs in dependency order after structured edits. Use stable IDs. Cycles fail. Clear the set with `{"action":"apply_constraints","params":{"persist":true,"constraints":[]}}`. Targets become paths. Supply an angle in degrees to align centers along an arbitrary line through a reference. Mirror uses `other` as the axis object for persistent copies.

```json
{
  "action": "apply_constraints",
  "params": {
    "persist": true,
    "constraints": [
      { "type": "center_on_axis", "target": "#exhaust", "reference": "#rocket", "axis": "x" }
    ]
  }
}
```

## Render linework and effects

| Action | Behavior |
| --- | --- |
| `variable_width_stroke` | Supply a profile such as `[[0,0],[0.4,6],[1,0]]`. Each pair gives the arc fraction and full width. Use smooth or linear interpolation. |
| `apply_live_effect` | Add, update, reorder, remove or expand a stack of up to 12 mirror, scale, rotate, smooth, simplify or warp effects. Indices start at zero. Expand before editing the evaluated path directly. |
| `warp_geometry` | Supply four envelope corners in clockwise order from top left. The bilinear map moves the anchors and Bézier control points. |
| `apply_brush` | Choose ink, calligraphy, taper or wave and a width. Set the calligraphy angle in degrees. Brushes and width profiles sample one open centerline and emit a closed filled path. Inspect sharp corners before cutting. |
| `manage_appearance` | Set ordered `layers` with paint and optional dx and dy offsets. Supply replacement layers to revise the stack or `restore: true` to recover the original shape. |

Regular SVGs keep the editable source and parameters. The evaluated geometry renders independently. The optimized SVG export removes Fairway editing attributes.

## Reuse components and generate variations

- **Symbols.** Use `manage_symbols` in define mode with an unused master ID. The original becomes a linked use. Place another instance under a group or the root. Edit the master geometry through its child IDs. Instance paint follows SVG inheritance. Detach an instance for independent editing.
- **Styles.** Use `manage_styles` in define mode with an ID and paint. Apply the named style to more elements. Redefining it updates linked elements. Detach to keep the current paint. Use `inspect` with `analysis: "library"` for styles, masters and constraints.
- **Cross-file reuse.** Supply `fromFile: {"name":"library.svg","revision":2}` when placing a self-contained symbol or applying a style. This imports a snapshot. Links update within the destination file. Later changes to the source file require an explicit update.
- **Variants.** Supply up to 12 new filenames with bindings. The server previews them in a grid and checks each output before saving any. The template stays unchanged. Variants and recipes use private previews.
- **Operation discovery.** Use `workspace` to find the route, schema and example for a capability. The catalog also lists saved recipe IDs.
- **Recipes.** Add `saveRecipe` to a committed transaction to store its validated operations under an unused ID. Read the steps with `workspace` and `recipe`. Each workspace supports 200 immutable recipes of up to 32 KB each. Expansion runs before quota calculation and revalidates every step. The expanded limit is 60 steps. Checks belong to the calling transaction.

For example, save a recipe named `badge` whose first step assigns the fill `#112233`. Use the following transaction to generate two color variants. Bindings replace whole scalar values, including matching selectors. They cannot change action names or interpolate text.

```json
{
  "name": "template.svg",
  "revision": 3,
  "operations": [{ "action": "apply_recipe", "params": { "id": "badge" } }],
  "variants": [
    { "name": "green.svg", "bindings": { "#112233": "#15803d" } },
    { "name": "blue.svg", "bindings": { "#112233": "#1d4ed8" } }
  ]
}
```
