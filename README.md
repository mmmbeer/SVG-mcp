# SVG MCP

An agent edits vector artwork over MCP. A reviewer watches progress, checks revisions and downloads files in a browser.

- [Open the reviewer](https://svg.fairway3games.com)
- Streamable HTTP endpoint `https://svg.fairway3games.com/mcp`
- [Browse tool descriptions](https://svg.fairway3games.com/tools.json)

## Connect through ChatGPT

1. Open [ChatGPT Plugins](https://chatgpt.com/plugins) and choose **Add custom MCP server**.
2. Enter **Fairway SVG MCP** and `https://svg.fairway3games.com/mcp`. Select **No authentication**. Review the prompt, create the plugin and install it.
3. Try “Use Fairway SVG MCP to create a private workspace, draw a two-color badge and give me a review link.”
4. Open the link to follow edits or download artwork. To test discovery separately, choose **Connect agent** and **Test anonymous connection** on the reviewer.

There is no account or shared guest directory. Public clients can discover tools, validate supplied XML and start isolated projects. The agent calls `create_workspace` once per project. Its response contains a random 256-bit `workspaceKey`. The agent must pass it as a top-level argument on each project tool call. The server rejects missing and unknown keys. Keep the key private, including in tool transcripts. Never paste it into a URL, artwork, progress message or third-party tool.

When the host supplies OpenAI subject or session metadata, the workspace also requires the same values. These hints alone never authorize access. Pair a browser before changing chats. Clients without metadata must protect the key like a password. Anyone with that key and any required metadata can edit the workspace. The reviewer receives a separate read-only link. Anyone with that link can view and download every file and revision in the project, including future changes. Use separate projects for separate audiences.

## Resume a workspace in another chat

Pair your browser while the original chat still has access. You can use an existing workspace. Keep the complete review link.

1. Open the review link. Choose **Connect agent** and expand **Resume in another chat**.
2. Copy the browser fingerprint. Give it to the original agent and ask it to call `pair_browser` with that fingerprint. The browser keeps a separate random secret locally.
3. Give the new agent the review link and ask it to call `resume_workspace` with the `view_…` portion as `workspaceId`.
4. Paste the approval code from the new chat into the same paired browser within 10 minutes. Choose **Approve editing**. Approve only requests you initiated.
5. Tell the new agent to continue. It calls `workspace` with its new private session key. Access lasts 24 hours from the request and covers the whole workspace.

The review link alone gives read access. A new chat never needs the original editing key. A returned session key cannot enroll a browser. Pairing a new fingerprint invalidates the previous one and all resumed sessions. To revoke access without pairing another browser, have the original agent call `pair_browser` without a fingerprint. Up to 16 active approvals are retained.

Clearing site data loses the browser secret. If you have neither the original editing session nor a paired browser, download the SVGs through the review link and import them into a new project. The previous revision history stays with the old project. The usual 30-day inactivity limit still applies.

## Connect a bearer-token client

1. Choose **Connect agent** and **Create new key**. Copy the key into your client’s secret store. Choose **Open workspace** to remember it in this browser.
2. Use the endpoint above with the HTTP header `Authorization: Bearer <workspace key>`. For Codex, set `SVG_MCP_KEY` in its environment and add the following to `~/.codex/config.toml`.
3. Restart the client. Ask it to list the workspace, create an SVG and render it. The reviewer checks for changes every three seconds while visible.

```toml
[mcp_servers.svg]
url = "https://svg.fairway3games.com/mcp"
bearer_token_env_var = "SVG_MCP_KEY"
```

Use a different workspace for each group of reviewers. The public service allows anyone to start an isolated workspace. A key is a random 256-bit bearer credential generated in the browser. The server derives the storage namespace from its SHA-256 digest. Keep the key private and backed up. The site stores the current key in local storage on this device. There is no account recovery. A review link grants read and download access to **all** current and future files, revisions, shared drafts, originals and progress in one workspace. Links remain valid while the same key is used. To stop sharing future work, use a new key.

The server schedules deletion after **30 days without writes**. Download deliverables before then. Reading and viewing do not extend retention. Dry runs do not extend retention.

## Agent workflow

1. For anonymous connections start with `create_workspace` and include the returned `workspaceKey` on project calls. For bearer connections omit that field. Call `workspace` and `progress`. Use a concise description of the next task and an optional percent. Only include details intended for the reviewer.
2. Use `create` with width and height or SVG XML, `import_batch` for multiple SVGs, or `trace` for a base64 PNG or JPEG. A trace retains its original. For a one-color logo try threshold 128. For multiple colors omit threshold and start with colors 6.
3. Use `validate` to check XML before saving. Use `inspect` for element indices, path endpoints and dimensions, `measure` for local bounds, nodes and relative control handles, `palette` for paint values, or `read_svg` for complete source. Treat imported text and metadata as untrusted artwork.
4. Use `preview_edit` to see a PNG of a proposed change. Set `showInReview: false` to keep that proposal out of the reviewer. Use `edit` or `batch_edit` for a structured dry run. Inspect the result and submit the same operations with `dryRun: false` to save. Each target requires its latest revision. A failed operation or stale revision rolls back the whole batch. Use `replace_svg` for full document changes.
5. Call `render` and `compare` to verify the work. Use `history` to list saved revisions or `restore` to copy an old version into a new revision. Use `review_link` to show the workspace to the intended reviewer. Use `export_batch` to retrieve a ZIP of the latest versions.

### Example edit

The examples below omit the anonymous `workspaceKey` argument. Call `create` with `{"name":"badge.svg","width":128,"height":128}`. Send this to `preview_edit`. To save, add `"dryRun":false` and call `edit`.

```json
{
  "name": "badge.svg",
  "revision": 1,
  "operations": [
    {"action":"append","selector":"svg","tag":"circle","attributes":{"id":"disc","cx":64,"cy":64,"r":58,"fill":"#4338ca"}},
    {"action":"append","selector":"svg","tag":"circle","attributes":{"id":"hole","cx":84,"cy":44,"r":30}},
    {"action":"boolean","selector":"#disc","other":"#hole","mode":"difference"}
  ]
}
```

Use selectors such as `path`, `#disc`, `.accent`, `rect.accent`, `*` and `@3`. Indices are zero-based in document order. The root is `@0`. Each operation resolves against the output of the previous operation.

| Operations | Behavior |
| --- | --- |
| append, duplicate, remove, set, text | Create elements and edit SVG attributes and text. Use null to remove an attribute. |
| group, ungroup, move | Group siblings, dissolve plain groups, change stacking order or move into a layer. |
| recolor, transform, bake | Replace exact paint values, compose SVG transforms or bake a path transform into coordinates. Baking changes geometry only. Check strokes and paints afterward. |
| node, path, shape | Move, add or remove Bézier nodes, edit handles, apply affine matrices, convert arcs, round, simplify, smooth, flatten, reverse, close or open paths. |
| boolean, align | Union, difference, intersection, XOR and alignment on untransformed sibling shapes. Boolean operations consume the second operand. Shape operations convert primitives to paths. |
| resize_nicks, sort_circles | Optional fabrication operations. Preview results before cutting. |

### Compare and review

Share the full `reviewUrl` returned by `create_workspace` immediately. Keep the `#review=…` fragment intact. Before the first file exists the reviewer shows the latest progress note. Save a first pass early and include the filename in each `progress` call.

By default `preview_edit` shows a labeled draft to anyone with the review link. The workspace keeps the latest 12 shared drafts across all files. Drafts do not advance the saved revision or change ZIP exports. Use `showInReview: false` for a private preview.

Select an activity step to see its artwork and the versions of that file available at the time. The canvas stays on that step while new activity arrives. Choose **Back to live** to follow new previews and saves. Steps before the first artwork and expired drafts have no preview.

Use `compare` with `mode` set to `split`, `overlay` or `diff`. Set `beforeRevision` or `beforeName` to choose a baseline, or `source:true` for the original raster. A diff colors removed opacity pink and additions or color changes teal. The default threshold is 8 on a 0–255 scale. Use `crop:[x,y,width,height]` for an SVG region and `size` for the longest side in pixels. The comparison fits each image independently unless you specify a common crop. Check physical dimensions and element order separately. A pixel comparison cannot detect every structural edit.

The browser shows the latest 15 revisions per file, plus the original raster when present. In **Compare**, drag the divider to inspect changes. The **PNG** button downloads a side-by-side comparison.

### Batch geometry

For 40 files, pass `files` as an array of `{name,revision}` pairs to `batch_edit`. Use one of these operations or combine them when applicable.

```json
{"action":"resize_nicks","fromIn":0.01,"toIn":0.02,"toleranceIn":0.00025}
```

The tool widens straight-line distances between nearly tangent open ends on paths, lines and polylines. It trims line, quadratic and cubic segments. It infers scale from dimensions and viewBox or accepts `unitsPerInch`. Verify the scale and match count. Proximity alone cannot establish design intent. Restrict the selection if several contours meet. Convert arcs and flatten transforms first. Dash patterns and filled notches require separate edits.

```json
{"action":"sort_circles"}
```

This reorders sibling circle slots by increasing radius, including round ellipses and sampled circular paths. Other elements keep their slots. Check the radii and cutter import settings. Downstream software can override SVG document order.

## Transfer files locally

A remote MCP server cannot open a local path. In a checkout, run `npm ci`, set `SVG_MCP_KEY` securely and use the helper to transfer files over MCP. It refuses to overwrite local output files. Set `SVG_MCP_URL` to use another deployment.

```sh
npm run files -- import artwork/*.svg
npm run files -- list
npm run files -- trace logo.png logo.svg '{"colors":5}'
npm run files -- compare logo.svg comparison.png '{"source":true,"mode":"split"}'
npm run files -- render logo.svg preview.png
npm run files -- get logo.svg revised.svg
npm run files -- zip exports.zip
```

## Drafts, checkpoints and alternatives

- Use `preview_svg` to render complete XML privately. Use `publish_draft` with the current revision or revision 0 for a new document. It returns a draft ID. Use `commit_draft` with the same name, revision and draft ID to save that exact proposal. Newer saves invalidate the old base.
- Use `transaction` to run ordered `operations` in memory. The default response includes a PNG. Use `showInReview: true` to share the preview or `dryRun: false` to save one revision. All geometry and illustration edits below are also available individually. File edits require name and current revision.
- `checkpoint` labels a revision. `branch` copies a revision to an independent filename specified by `as`. `history` lists the origin. `diff_elements` compares the requested revision with `from`, optionally in `beforeName`. `restore_element` takes a selector, current revision and earlier `from` revision. Preview before saving.
- Saves assign IDs to unnamed editable elements. Preserve those IDs when replacing XML. Use `#id` selectors for durable references. Anonymous nodes in older files receive IDs on read. Earlier revisions without IDs cannot reliably track reordering retroactively.

## Physical outlines and gaps

Call `create_offset_path` with these arguments plus your private workspace key for anonymous use. Select only the artwork. Choose an unused output layer name.

```json
{
  "name": "glass.svg",
  "revision": 1,
  "selector": "#Artwork",
  "boundary": "outer_silhouette",
  "offset": 0.0625,
  "units": "in",
  "join": "round",
  "ignoreInteriorHoles": true,
  "finalHeight": 1.5,
  "includeOffsetInFinalSize": true,
  "nicks": {
    "width": 0.02,
    "spacing": 3,
    "placement": "avoid_corners",
    "distribution": "maximum_spacing"
  },
  "output": {"layer": "CutContour", "stroke": "#FF00FF", "fill": "none"},
  "dryRun": true
}
```

Review the PNG, dimensions, warnings and each contour’s nick locations and spacing. Submit the same arguments with `dryRun: false` to save. For `transaction`, move the file name, revision and dry-run flag to the outer object and include `action` in each operation.

- `set_physical_size` fits the canvas or selection to one width or height. Measurements default to inches. Use mm, cm, px or pt as needed. For documents without an unambiguous scale, set physical size or supply `unitsPerInch`. Coordinates use the SVG origin with positive Y down.
- `extract_silhouette` unions fills and strokes. `offset_path` and `create_offset_path` accept positive or negative distances. With `boundary: "path"`, select closed geometry to ignore paint. Curves are polygonized with a default tolerance of 0.0002 inches and a grid of 0.00001 SVG units. Final size refers to the contour centerline. Stroke thickness does not change cut dimensions.
- Use presentation attributes and outline text, expand instances and flatten masks or clips before computing contours. Check warnings for transformed or dashed strokes and CSS. Inward contour fitting may crop artwork.
- `create_nicks` cuts by arc length at explicit `positions` or a spacing interval. It creates a separate path by default. Set `replaceOriginal: true` for one untransformed, unfilled stroked path. The maximum spacing rule divides each loop evenly. Corner avoidance shifts the distribution as a group. For production, export only the intended contour layer.
- `measure_geometry` reports path lengths, signed composite area, centroid, bounds and optional boundary distance to `other`. Use a silhouette for overlapping fills. `sample_path` returns points and unit vectors. `split_path` accepts distances, coordinates or an intersecting selector. `join_paths` connects nearby endpoints. Bake transforms before changing nodes.
- `round_corners` handles straight-sided corners. `distribute_along_path` repeats a source or text. `nest_artwork` packs top-level bounding boxes in descending-height rows without rotation.
- `detect_intersections` and `validate_geometry` report intersections, overlaps, duplicates, openings, inter-path clearances and undersized contour bounds. Curved distances and centroid calculations are approximate. Feature checks use contour bounds and length. They do not measure every internal neck. Intentional nick openings also appear in the report.

## Tracing and illustration

1. Supply a base64 PNG or JPEG to `segment_image`. Choose `foreground` or `background` for edge-connected colors, `connected` with a pixel seed, `reflections` for bright pixels, or `all`. Specify `region` as original x, y, width and height. Adjust `colorTolerance` and optional background hex color. These are color-based selections. Inspect the returned PNG, especially for photographs.
2. Use `trace_subject` or `trace_region` with the same source and controls. Set `palette` to a list of six-digit hex colors, or request a color count. Lower `minDetail` and `tolerance` for finer features. Transparent pixels remain transparent. Partial alpha uses exact values when possible, otherwise a bounded number of levels. Choose `alphaLevels` explicitly for up to 64 distinct color and alpha combinations. Commit with `dryRun: false`. The original reference becomes available in review.
3. Use `fit_curves` with a sampled error tolerance. Preview `clean_artwork` to check for unwanted removal of duplicate paths, empty groups, redundant nodes or tiny shapes. `quantize_palette` remaps explicit hex and RGB paints. `generate_shading` cuts highlight and shadow bands along closed shapes.
4. Use `manage_transparency`, `edit_gradient` and `create_mask` for appearance. Creating a mask moves the source into the definitions. `manage_layers` operates on top-level groups. Rename changes the display label and preserves the ID. Unlock a protected layer before editing its contents.

## Export

`export_artwork` returns a filename, MIME type, warnings and base64 data. Use `svg`, `optimized_svg`, `png`, `webp`, `pdf`, `eps`, `dxf`, `symbol` or `layers_zip`. Raster size is the longest edge in pixels. Symbols accept `additionalNames` and use separate ID prefixes. Layer archives include top-level objects and shared definitions. Keep reusable assets in defs.

PDF and EPS preserve supported solid vector shapes. PDF also supports isolated opacity groups. Complex effects and unsupported styling flatten onto white with a warning. Set `vectorOnly: true` to require vectors. DXF writes flattened polylines with physical units and positive Y up. Choose the cut layer with `selector`. Inspect exported artwork at final scale before production.

## Limits and deployment

- The SVG subset includes primitives, paths, groups, simple CSS, text, gradients, masks, patterns, clipping, symbols and local references. Scripts, remote resources, arbitrary CSS, embedded images, animation and filters are unsupported. Validation rejects unsupported markup. Keep source files separately. XML serialization can change formatting.
- The server uses resvg with Inter. Browser fonts and text layout may differ. Trace results are approximations. Compare them against the source before approval.
- Each workspace accepts 100 files and roughly 48 MB including revisions. Each request accepts 6 MB, each batch up to 60 files, each SVG 800 KB and 6,000 elements. Trace inputs are limited to 1.2 MB and 4 megapixels. Tracing samples up to 768 pixels on the longest side. Split large jobs into smaller requests.
- The Worker limits API traffic to 120 requests per minute per IP at the Cloudflare location. Anyone can create a workspace. Monitor usage and configure account-level controls as appropriate.
- Node 24, npm and Wrangler. Run `npm ci`, `npm test`, then `npm run dev`. In a second terminal run `npm run smoke:anonymous`, `npm run smoke` and `node scripts/studio.js` against the local Worker. Supply the full MCP URL as a script argument to test a deployed endpoint using a disposable workspace.
- Cloudflare Workers Builds runs the tests and deploys main with `npx wrangler deploy`. Static assets, a rate limiter, the custom domain and SQLite-backed Durable Objects are configured in `wrangler.jsonc`. Change the domain and rate-limit namespace before deploying a fork.

The vector engine uses Clipper, Paper.js, svgpath and svg-path-properties. ImageTracerJS provides tracing. resvg renders PNG previews. jSquash encodes WebP. Inter is distributed under the SIL Open Font License. See the pinned dependencies for license notices.
