# SVG MCP

An agent edits vector artwork over MCP. A reviewer watches progress, checks revisions and downloads files in a browser.

- [Open the reviewer](https://svg.fairway3games.com)
- Streamable HTTP endpoint `https://svg.fairway3games.com/mcp`
- [Browse tool descriptions](https://svg.fairway3games.com/tools.json)
- [Discover advanced operations and check a proposed edit](ADVANCED.md)

## Connect through ChatGPT

1. Open [ChatGPT Plugins](https://chatgpt.com/plugins) and choose **Add custom MCP server**.
2. Enter **Fairway SVG MCP** and `https://svg.fairway3games.com/mcp`. Select **OAuth**. Sign in with your Fairway SVG passkey and approve the ChatGPT connection. Review the prompt, create the plugin and install it.
3. Try “Use Fairway SVG MCP to create a private workspace, draw a two-color badge and give me a review link.”
4. Open the link to follow edits or download artwork. Choose **Connect agent** to open the owner dashboard.

Only the owner can approve a ChatGPT connection. Existing no-auth connections must be replaced. The agent calls `create_workspace` once per project. Its response contains a random 256-bit `workspaceKey`. The agent must pass it as a top-level argument on each project tool call. The server rejects missing and unknown keys. Keep the key private, including in tool transcripts. Never paste it into a URL, artwork, progress message or third-party tool.

When the host supplies OpenAI subject or session metadata, the workspace also requires the same values. These hints alone never authorize access. Pair a browser before changing chats. Clients without metadata must protect the key like a password. A review link and an authenticated owner session are both required to view a project.

## Resume a workspace in another chat

Pair your browser while the original chat still has access. You can use an existing workspace. Keep the complete review link.

1. Open the review link. Choose **Connect agent** and expand **Resume in another chat**.
2. Copy the browser fingerprint. Give it to the original agent and ask it to call `pair_browser` with that fingerprint. The browser stores a separate non-exportable signing key for each workspace in IndexedDB. Share only the public fingerprint.
3. Give the new agent the review link and ask it to call `resume_workspace` with the `view_…` portion as `workspaceId`.
4. Paste the approval code from the new chat into the same paired browser within 10 minutes. Choose **Approve editing**. Approve only requests you initiated.
5. Tell the new agent to continue. It calls `workspace` with its new private session key. Access lasts 24 hours from the request and covers the whole workspace.

Sign in with your owner passkey before viewing a review link. A new chat never needs the original editing key. A returned session key cannot enroll a browser. Pairing a new fingerprint invalidates the previous one and all resumed sessions. To revoke access without pairing another browser, have the original agent call `pair_browser` without a fingerprint. Up to 16 active approvals are retained.

The browser signs the workspace ID and approval code. Existing pairings upgrade on the next successful approval. The browser sends the previous secret once with the signed approval and removes the local copy after the server replaces the old fingerprint. Reload older review tabs before approving a request.

Clearing site data removes the signing key. If you have neither the original editing session nor a paired browser, download the SVGs through the review link and import them into a new project. The previous revision history stays with the old project. The usual 30-day inactivity limit still applies.

## Owner access and limits

Open [the owner dashboard](https://svg.fairway3games.com/admin) in a trusted browser. For the first enrollment, copy the fingerprint displayed in that browser into the **svg-mcp** Worker runtime variable `OWNER_BROWSER_SHA256`. Never accept a fingerprint from another party. Deploy and reload in that same browser within 24 hours. Register and back up the passkey. Changing the variable after enrollment cannot replace the owner. Losing the passkey requires administrative recovery through a reviewed Worker migration. Never reset the workspace namespace.

- OAuth accepts ChatGPT callbacks only. Authorization requires explicit consent. Codes expire in 60 seconds. S256 PKCE binds each exchange. Access tokens expire in an hour. Each refresh token lasts up to 30 days and rotates on use. Reusing a spent refresh token revokes that family. Browser sessions last eight hours. **Revoke all connections** invalidates all browser sessions, authorization codes and OAuth tokens.
- The Worker checks MCP source addresses against [OpenAI connector ranges](https://openai.com/chatgpt-connectors.json). It refreshes on first use and daily at 04:17 UTC. If OpenAI is unavailable from Cloudflare, the Worker accepts a recent, validated snapshot published by the repository’s daily GitHub Actions job on the data-only `svg-connector-data` branch. A bundled snapshot covers first deployment. It retains the last valid list for up to seven days from verification. Failed initial loads and expired lists block access. Discovery is available from connector ranges. All 77 calls require OAuth. Browser login, review and OAuth discovery remain independent of the connector IP filter.
- The **svg-mcp** Worker limits each IP to 120 requests per minute per traffic category and 30 requests per 10 seconds on MCP and login routes. The private control object enforces persistent limits across locations. See [limits.js](src/limits.js) for per-minute, hourly and daily quotas. New workspaces are capped at 3, 10 and 25 respectively. Workspaces receive 2,000 processing credits per UTC day within a 25,000-credit global allowance. Polling has a separate request limit.
- `SVG_MONTHLY_USD` sets a monthly processing estimate cutoff, default $5. The dashboard and Worker logs warn at 80%. The model reserves $11 per million admitted calls plus $2.16 per million credits. This is a planning estimate. It excludes storage, denied traffic, background tasks, idle time, account allowances and billing rounding. It cannot cap the Cloudflare invoice. **Pause service** blocks new processing and review API requests while retaining dashboard access.
- Recent committed writes are checked for identical tool, input and request ID for two minutes. Each workspace caches up to three results of at most 3 MB each. Keys include the resolved revision of every input. Progress notes, private previews and unrelated saves preserve cached renders.
- Quota errors include a JSON object in the MCP text result. Wait the stated number of seconds only when `retryable` is true. A `REQUEST_TOO_LARGE` result requires a smaller request. Batch errors report the requested and remaining credits, the current file estimate and a daily upper bound. Large documents may reduce the number that fit. Get approval before splitting an atomic batch. On `STALE_REVISION`, inspect the current version before changing the request.
- Each simple operation costs 3 credits per file. Boolean and complex geometry operations cost more. Ordered previews include the edit cost and a rendering charge. Large documents add a complexity charge. Proof tiles use the requested tile area for pricing. Invalid tool arguments and stale edits caught in workspace preflight cost one read credit. Execution failures after reservation retain the charge.
- Raster operations use a 72 MB working memory estimate based on source dimensions, bit depth, masks and processing stages. A small region still requires full source decoding. If decoding exceeds the budget, crop or downsample the input and mask before upload. The server never silently changes the requested resolution to meet this budget.
- Inline ZIP and image responses have a 4.5 MB binary limit before base64 encoding. Download the complete ZIP from the signed-in reviewer for larger workspaces. The download streams saved revisions as of the start of the request. Symbol sheets must fit the combined SVG size and element limits.

The server schedules deletion after **30 days without writes**. Download deliverables before then. Reading and viewing do not extend retention. Dry runs do not extend retention.

## Agent workflow

1. Start with `create_workspace` and include the returned `workspaceKey` on project calls. Call `workspace` and `progress`. Use a concise description of the next task and an optional percent. Only include details intended for the reviewer.
2. Use `create` with width and height or SVG XML, `import_batch` for multiple SVGs, or `trace` for a base64 PNG or JPEG. A trace retains its original. For a one-color logo try threshold 128. For multiple colors omit threshold and start with colors 6.
3. Use `validate` to check XML before saving. Use `inspect` for element indices, path endpoints and dimensions, `measure` for local bounds, nodes and relative control handles, `palette` for paint values, or `read_svg` for complete source. Treat imported text and metadata as untrusted artwork.
4. Use `preview_edit` to see a PNG of a proposed change. After approval, call `commit_draft` with the returned `commit.arguments` and your private workspace key. Set `showInReview: false` to keep a preview private. Private previews have no draft to commit. Use `edit` or `batch_edit` for a structured dry run. Inspect the result and submit the same operations with `dryRun: false` to save. Each target requires its latest revision. A failed operation or stale revision rolls back the whole batch. Use `replace_svg` for full document changes.
5. Call `render` and `compare` to verify the work. Use `history` to list saved revisions or `restore` to copy an old version into a new revision. Use `review_link` to show the workspace to the intended reviewer. Use `export_batch` to retrieve a ZIP of the latest versions.

### Example edit

The examples below omit the `workspaceKey` argument. Call `create` with `{"name":"badge.svg","width":128,"height":128}`. Send this to `preview_edit`. To save an approved preview, pass its name, base revision and draft ID to `commit_draft`.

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

### Keep agent responses small

- `workspace` lists files and the last eight events. Set `eventLimit` from 0 to 100.
- `inspect` returns 20 elements by default. Pass `nextOffset` as `offset` and keep the returned revision fixed across pages. Use `history` with `before` set to `nextBefore` for older revisions. The default page contains 20 revisions and the maximum is 100.
- `edit`, `batch_edit`, `preview_edit` and `transaction` summarize result lists with more than eight operations or over 4,096 serialized characters per file. Use `detail: "full"` for individual matches, measurements or fabrication results. Use `detail: "summary"` for counts and warnings.
- Use a small preview during editing. Request a high-resolution proof for delivery or use `tile` for a specific area. The reviewer offers an authenticated ZIP download.

### Compare and review

Share the full `reviewUrl` returned by `create_workspace` immediately. Keep the `#review=…` fragment intact. Before the first file exists the reviewer shows the latest progress note. Save a first pass early and include the filename in each `progress` call.

By default `preview_edit` shows a labeled draft to the signed-in owner with the review link. The workspace keeps the latest 12 shared drafts across all files. Drafts do not advance the saved revision or change ZIP exports. Use `showInReview: false` for a private preview.

Select an activity step to see its artwork and the versions of that file available at the time. The canvas stays on that step while new activity arrives. Choose **Back to live** to follow new previews and saves. Steps before the first artwork and expired drafts have no preview.

Use `compare` with `mode` set to `split`, `overlay` or `diff`. Set `beforeRevision` or `beforeName` to choose a baseline, or `source:true` for the original raster. A diff colors removed opacity pink and additions or color changes teal. The default threshold is 8 on a 0–255 scale. Use `crop:[x,y,width,height]` for an SVG region and `size` for the longest side in pixels. The comparison fits each image independently unless you specify a common crop. Check physical dimensions and element order separately. A pixel comparison cannot detect every structural edit.

The browser loads 15 saved revisions at a time. Choose **Show earlier versions** for older revisions. Visible tabs share a polling loop when Web Locks and BroadcastChannel are available. The interval increases from 3 to 30 seconds while idle. Hidden tabs stop polling. In **Compare**, drag the divider to inspect changes. The **PNG** button downloads a side-by-side comparison.

### Workspace storage

Unchanged saves return the current revision with `changed: false`. Use `checkpoint` to label a milestone. Identical new SVGs share one immutable copy per workspace. Branches reference the original upload. Repeating the same shared preview with the same base, bytes and note reuses the latest draft for that file. An approved draft can be saved only while its base revision remains current.

Existing inline revisions and drafts remain readable. New rows reference workspace-local data by SHA-256. After a workspace receives new writes, any rollback build must retain the reference reader and current-file index updates.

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

## Local clients

Legacy bearer and anonymous scripts target older deployments. The production Worker accepts only OAuth-authorized ChatGPT tool requests. Download artwork from the signed-in reviewer.

## Drafts, checkpoints and alternatives

- Use `preview_svg` to render complete XML privately. Use `publish_draft` with the current revision or revision 0 for a new document. It returns a draft ID. Use `commit_draft` with the same name, revision and draft ID to save that exact proposal. Newer saves invalidate the old base.
- Use `transaction` to run ordered `operations` in memory. The default response includes a PNG. Use `showInReview: true` to share the preview or `dryRun: false` to save one revision. All geometry and illustration edits below are also available individually. File edits require name and current revision.
- `checkpoint` labels a revision. `branch` copies a revision to an independent filename specified by `as`. `history` lists the origin. `diff_elements` compares the requested revision with `from`, optionally in `beforeName`. `restore_element` takes a selector, current revision and earlier `from` revision. Preview before saving.
- Saves assign IDs to unnamed editable elements. Preserve those IDs when replacing XML. Use `#id` selectors for durable references. Anonymous nodes in older files receive IDs on read. Earlier revisions without IDs cannot reliably track reordering retroactively.

## Physical outlines and gaps

Call `create_offset_path` with these arguments plus your private workspace key. Select only the artwork. Choose an unused output layer name.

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

## Quality tools in 2.1

Use `render_high_resolution` for PNGs up to 8,192 pixels on the longest edge. `size` is required. Optional `crop` uses SVG coordinates. Optional `tile` uses integer output pixels in the order x, y, width, height. The response includes the canvas dimensions. Large images render in strips. Request smaller tiles if the compressed output exceeds 4.4 MB. PNG in `export_artwork` accepts the same larger sizes. Other export formats and ordinary previews stay at 1,280 pixels or less.

### Trace a selection

1. Pass a PNG or JPEG as `base64`. Use `region` for an integer rectangle in original pixels. The server crops before sampling, filters with alpha-weighted box averaging and maps paths to the original canvas. The returned `report.sampled` records the actual tracing resolution. Preview dimensions can differ.
2. Use `preprocess_image` to inspect the input. Choose `auto`, `contrast`, `denoise`, `sharpen` or `none`. Auto estimates contrast and noise and chooses a threshold for ink. Pass the same preprocessing settings to the trace.
3. For guided extraction, pass `foregroundSeeds` such as `[[80,45],[105,60]]` to `segment_subject`. Optional `backgroundSeeds` replace the default border seeds. Each pixel joins the side with the lowest accumulated edge cost. Inspect the mask and adjust seeds. Pass them to `trace_subject` or `trace_region` to vectorize. Alternatively use `maskBase64` with a grayscale PNG matching the original. White selects and black excludes.
4. Choose a trace method below. Preview first, then repeat with `dryRun: false` and a new filename. The original raster stays in the workspace and is visible to reviewers. Existing `trace` calls still save immediately.

| Tool | Use |
| --- | --- |
| `trace_adaptive` | Automatic preprocessing and color tracing by default. Set `engine` to `color`, `outline` or `centerline`. |
| `trace_outline` | Trace thresholded pixel boundaries exactly, including holes. Diagonal edges retain pixel steps. |
| `trace_centerline` | Thin ink into open and closed strokes. Branches split at junctions. Set `strokeWidth` in original pixels. |

Region traces keep native pixels within the processing budget. Use smaller regions for fine detail. The input limit is four megapixels and 1.2 MB. The sampling limit is 4,096 pixels on the long side. Color tracing also limits the processed area to one megapixel and the product of pixels and requested colors to 10 million. The actual palette including alpha has an 18 million pixel-color budget. Guided segmentation accepts 1.5 million processed pixels. Thick ink and highly fragmented shapes can exceed the thinning or contour budgets.

### Optional local subject model

Run U²-Net locally for automatic foreground extraction. Install Python 3 with NumPy, Pillow and ONNX Runtime. Set `U2NETP_PATH` to the [u2netp.onnx model](https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2netp.onnx). The helper checks SHA-256 before loading. Model weights are not distributed with this repository. Use the bearer client described above.

```sh
npm run files -- subject photo.jpg subject.svg preview.png '{"colors":6}'
npm run files -- subject photo.jpg subject.svg saved.png '{"colors":6,"dryRun":false}'
npm run files -- render_high_resolution subject.svg large.png '{"size":4096}'
```

The helper runs inference on the local CPU. It sends both the original and the generated mask to the configured Fairway endpoint for tracing. For a local-only mask, run `python3 scripts/subject.py "$U2NETP_PATH" < photo.jpg > mask.png`. The hosted Worker handles masks and guided selection without downloading a model.

### Refine a saved revision

Use these editing operations individually with a filename and revision or include them in a `transaction`. Changes default to a preview. Review the preview before committing.

| Tools | Behavior |
| --- | --- |
| `detect_primitives`, `reconstruct_shapes` | Check closed paths and polygons for axis-aligned rectangles, circles and ellipses. Review candidates and local fit errors before replacing geometry. |
| `reconstruct_gradient` | Sample a raster rectangle. Compare linear and radial fits, or choose a mode and normalized radial center. Add an unused `id` and target `selector` to the returned gradient operation. High RMSE indicates a poor fit. |
| `map_palette` | Match explicit RGB and hex paints, inline styles and gradient stops by OKLab distance. Supply up to 256 hex colors. Use `protect` to retain selected colors and `lightnessWeight` to prioritize brightness. |
| `list_fonts`, `set_font`, `outline_text` | Audit declared faces, select Inter, Lora or Roboto Mono and turn plain text into paths. Use weight 400 or 700 and optional italic. Verify glyphs before saving. Resolve stylesheets, nested spans and text paths separately. |
| `expand_stroke`, `expand_appearance` | Convert solid strokes into filled contours. Appearance also converts primitives to paths. Resolve dashed strokes, markers, non-scaling strokes, CSS and gradient strokes first. Text, masks and clips remain separate. |
| `optimize_to_tolerance` | Simplify untransformed paths. Test both directions in user units and include the arc sampling interval in the error bound. Retain candidates only when they reduce nodes and pass. Inspect the report for skipped work. |
| `detect_artifacts`, `repair_artifacts` | Review duplicates, specks below `minArea` and endpoints within `maxGap`. Explicitly enable `removeDuplicates`, `removeSpecks` or `closeGaps`. Referenced objects are preserved. Keep gap repair off on cut layers with nicks. |

### Check quality

- Run `evaluate_trace` against the saved original. Use the same `region` for a partial trace. The comparison includes any background in that region. Deliberate segmentation, recoloring and simplification may score poorly.
- Choose **Compare browser and server rendering** in the reviewer on a saved revision. The browser rasterizes the SVG locally and compares it with the Worker PNG. Pink pixels mark differences. Browser font substitution can affect this comparison.
- For another renderer, call `validate_rendering` with its name in `renderer`, a raw base64 PNG in `referenceBase64` and a matching `size` (default 768). Keep the reference under 3 MB. Both tools report 8×8 block luminance SSIM on white, pixel changes, premultiplied RGBA error, alpha error and exact-position edge F1. The default pass criteria are SSIM of at least 0.98 and at most 1% of pixels differing by more than 8 levels. Tune `minSSIM`, `maxPercentChanged` and `threshold` for the job. Inspect physical dimensions and cut geometry separately.

## Export

`export_artwork` returns a filename, MIME type, warnings and base64 data. Use `svg`, `optimized_svg`, `png`, `webp`, `pdf`, `eps`, `dxf`, `symbol` or `layers_zip`. Raster size is the longest edge in pixels. Symbols accept `additionalNames` and use separate ID prefixes. Layer archives include top-level objects and shared definitions. Keep reusable assets in defs.

PDF and EPS preserve supported solid vector shapes. PDF also supports isolated opacity groups. Complex effects and unsupported styling flatten onto white with a warning. Set `vectorOnly: true` to require vectors. DXF writes flattened polylines with physical units and positive Y up. Choose the cut layer with `selector`. Inspect exported artwork at final scale before production.

## Limits and deployment

- The SVG subset includes primitives, paths, groups, simple CSS, text, gradients, masks, patterns, clipping, symbols and local references. Scripts, remote resources, arbitrary CSS, embedded images, animation and filters are unsupported. Validation rejects unsupported markup. Keep source files separately. XML serialization can change formatting.
- The server uses resvg with Inter, Lora and Roboto Mono. Browser fonts and text layout may differ. Trace results are approximations. Compare them against the source before approval.
- Each workspace accepts 100 files and roughly 48 MB including revisions. Each request accepts 6 MB, each batch up to 60 files, each SVG 800 KB and 6,000 elements. Trace inputs are limited to 1.2 MB and 4 megapixels. See the quality tools section for per-engine sampling limits. Split large jobs into smaller requests.
- Run `npm ci`, `npm test` and `npx wrangler deploy --dry-run` with Node 24. The Worker pins the production origin. Use a separate test environment with its own origin, passkey, control object and connector fixture for integration tests.
- Cloudflare Workers Builds runs the tests and deploys main with `npx wrangler deploy`. Static assets, a rate limiter, the custom domain and SQLite-backed Durable Objects are configured in `wrangler.jsonc`. Change the domain and rate-limit namespace before deploying a fork.

The vector engine uses Clipper, Paper.js, svgpath and svg-path-properties. ImageTracerJS provides tracing. resvg renders PNG previews. jSquash encodes WebP. Inter, Lora and Roboto Mono are distributed under the SIL Open Font License. See the pinned dependencies for license notices.
