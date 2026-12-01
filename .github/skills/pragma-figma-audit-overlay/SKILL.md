---
name: pragma-figma-audit-overlay
description: "Use when auditing a legacy Figma screen for a Pragma migration, creating a linked Pragma component and typography inventory with specimens, or duplicating and annotating a source frame with an overlay migration map. Preserves the source frame and never substitutes Vanilla components."
argument-hint: "Figma file key, original frame node ID, and optional reconstructed frame node ID"
---

# Pragma Figma Audit and Overlay

Create a migration-ready Figma artifact: a preserved annotated source copy plus
a linked Pragma component, typography, and implementation inventory.

## Preconditions

- The user provides a Figma `fileKey` and original frame `nodeId`.
- Treat the original as immutable.
- Use the official Figma MCP; load `figma-use` before every `use_figma` call.
- Use the Pragma MCP or CLI tools to resolve blocks, tokens, implementations,
   and application-level patterns before writing to Figma.
- Use actual linked Pragma, Pragma Apps, or Launchpad Pragma instances. Never
  substitute Vanilla for a missing Pragma component.
- Load `figma-generate-design` for inventory and overlay construction. Prefer
   the applicable global/Apps pattern before a product-specific library. Record
   the source library, component key, variant, and suitability of each specimen;
   another application's component is not equivalent merely because it is linked.

## Mapping contract

- Seed the ledger from the shared engine: run the `pragma-migrate` coverage scan
   (`node scripts/agent-script.cjs scan --nodes <id> --items`) and reuse its
   groups, statuses and contribution reasons. Resolve its `unknown`, `unmapped`
   and `local` groups with that skill's triage steps; record new decisions in
   `mapping/vanilla-to-pragma.json` so the plugin and later audits agree.
- Maintain a mapping ledger with stable mapping ID, source node IDs, visible
   bounds/state, target block/tier, library/component key, specimen node ID,
   inventory entry ID, and resolution status (linked, proposed, unresolved).
   Each distinct visible state needs an entry; repeated identical states can share
   one. Check both directions: every visible target is mapped and every entry has
   a source. Hidden/occluded nodes remain inventoried but receive no overlay tag.
- Use the same mapping ID in the overlay label and inventory entry. Link label
   text to the actual inventory entry's Figma node URL using native hyperlinks.
   These are same-file navigation links, not invented component documentation.
   Verify the destination exists and the stored hyperlink matches. Test an actual
   jump if the client permits it; otherwise report interaction as untested.
   Do not promise click-to-highlight or selection behavior in the editor.
   If hyperlinks are unsupported, matching IDs plus a legend remain mandatory.
- Optional `Open Figma component` links require verified source file and node
   IDs from metadata or Code Connect. Keep graph URIs and keys in the ledger,
   not visible prose. Consolidate any link limitations into one compact note.
- Customize specimen labels, values, hierarchy, density and enabled/disabled,
   selected, expanded, helper and validation states to the source workflow.
   Do not use unrelated inherited placeholders such as Edit for a Cancel action.
   Do not relabel an input-only component as a complete field. Inspect exposed
   properties and allowed variants before applying overrides; retain library links.
- A gap needs a compact proposed composition with state behavior and acceptance
   criteria, or an explicit unresolved decision with evidence and next action.
   Never leave an empty specimen placeholder or call an unverified mapping final.
- Provide a source-to-target typography table: role, source size/weight/line
   height, target style/token, resolved size/weight/line height, and evidence.
   Use 14px body as the requested application baseline, subject to verified role
   and component styles; a primitive token's existence is not a semantic mapping.
   Record conflicts instead of silently changing a library's typography. The
   mapping's `typography` section and the `semantic-typography` apps mode supply
   the verified targets; take resolved sizes from that mode, not the sites default.

## Annotation layout

- Put labels, markers and connectors in one `Annotations - Toggle visibility`
   layer. After parenting, explicitly set absolute position to (0, 0) and verify
   it; child insertion can displace the overlay even if creation supplied x/y.
- Place labels from measured bounds of visible source leaves (text, icons,
   vectors, dividers), not container frames. If a descriptive label does not
   fit the free space beside its target, fall back to the ID alone; the linked
   inventory entry carries the description.
- Keep labels out of source text, input values and action hit areas. Prefer
   unused space or compact ID markers with leader lines to visible target bounds.
   Do not move source content to make room. When internal space is insufficient,
   use an external callout gutter inside the same toggle layer and measure its
   full render bounds during canvas collision checks.
- Use readable annotation type (at least 12px at 1x), fixed/fill-width text,
   `textAutoResize: 'HEIGHT'`, and vertically hugging tag containers. Measure
   after wrapping, resolve all label-to-label intersections with at least 8px
   separation, and ensure callouts/leader lines identify the intended target.
   Clipping disabled is not a substitute for fixing overlap or parent clipping.

## Workflow

### Execution efficiency

- Reuse successful preflight reads as audit evidence. Keep a run-local ledger
   of source IDs, page bounds, component mappings, variants, tokens, created IDs,
   and completed checks. Invalidate affected entries after edits, library/data
   changes, or a resumed session; never reuse stale geometry for placement.
- Parallelize independent read-only work (source screenshots/metadata and
   Pragma reads). Serialize canvas writes per file. Resolve shared component
   families once across multiple frames, but audit each frame's states and
   occlusion separately. Deduplication must not reduce inventory coverage.
- Batch `block_lookup` names for the relevant tier; use `tier: all` only for
   unresolved cross-tier discovery. Cache by block identity and tier, not just
   display name. Read detailed guidance where needed before choosing a mapping;
   do not treat a short or empty summary as evidence of a library gap.
- Discover tools once per session. Reuse already loaded tool definitions, but
   still load the required Figma guidance before every `use_figma` call.
   Respect advertised batch limits; when a response is clamped, request only
   omitted items instead of repeating the completed searches.
- Prefer bounded, source-scoped reads returning unique component keys, relevant
   properties, typography and bounds. Avoid whole-document dumps and repeated
   library-owned descendants; request extra detail only for unresolved mappings.
- Keep writes incremental by section. Where supported, return created IDs,
   measured bounds and a section screenshot from the same build call. Inspect
   that screenshot instead of fetching it again; combine related corrections
   only after the current section passes its focused check.
- Keep raw Plugin API reads and writes out of planned `$fig` batches: run them
   before the plan or after `await $fig.done()`. Mixed batches can fail without
   applying anything. Set nested instance text through the owning component's
   exposed properties, and swap nested icons with `swapComponent` after import.
- On an unknown write outcome, inspect recorded IDs or a narrowly scoped name
   once before retrying. Reuse anything that materialized; do not duplicate it.
   If the clone path is confirmed broken, use the permitted fallback rather than
   repeatedly retrying the same clone. Never bypass a server restriction.
- Final checks remain mandatory: compare the source with its baseline; inspect
   the completed inventory and overlay at readable resolution; check wrapping,
   specimen overflow, front-layer coverage, overlay position and final canvas
   bounds after all content grows. Move only new artifacts if they collide.
   A screenshot URL or matching export dimensions alone is not visual validation.

### Preflight

Before writing, verify all of the following:

1. Pragma responds to a needed block/token read; reuse it in the mapping.
   Use `pragma info` only for troubleshooting, not as proof of graph access.
2. Figma MCP can read the supplied frame and exposes `figma-use` and
   `figma-generate-design` for the write workflow.
3. The Figma frame resolves to a readable frame with a recorded name and size.
4. Pragma Core/Apps and required application libraries are reachable through
   linked libraries or a targeted design-system search.
5. Inspect top-level canvas bounds and reserve non-overlapping positions for the
   inventory and annotated copy. Use a 160px gutter after the rightmost or
   lowest occupied bounds; do not place a new top-level frame over an existing
   frame, section, or group.

If any check fails, stop before canvas mutation and direct the user to the
repository setup guidance.

### Audit and overlay

1. Reuse preflight metadata and screenshots unless the source changed. Fetch
   only missing evidence. Inventory visible regions,
   typography, geometry, components, assets, and overlapping layers. The engine
   scan supplies the component inventory; inspect only what it cannot classify.
2. Resolve each component through `block_lookup` first. Record its canonical
   block name, usage guidance, and relevant anatomy/modifiers. Use this to make
   the mapping decision, but do not expose or invent component documentation
   URLs. Then use implementation lookups, Code Connect, existing linked screens,
   and design-system search. Record true gaps as foundation-based compositions
   rather than importing Vanilla.
3. Build `Pragma migration inventory - <screen>` at its reserved clear canvas
   position, then verify its bounds do not intersect an unrelated top-level
   artifact. Add live linked specimens,
   variant guidance, the source-to-target typography table,
   wrap-safe specification copy, and a compact `Pragma guidance` section with
   each mapped block's short usage note.
4. Duplicate the source and name it `<screen> - Migration map (annotated
   reference)` at its reserved clear canvas position. Verify its bounds do not
   intersect an unrelated top-level artifact. If `$fig.clone()` does not
   materialize, use one narrow fallback that clones only the source node. Never
   modify the original.
5. Add one absolute layer named `Annotations - Toggle visibility`. Put every
   label inside it, set `clipsContent: false`, and use fixed/fill label widths
   with `textAutoResize: 'HEIGHT'` so labels wrap rather than crop.
6. Perform an occlusion pass. Keep all source components in the inventory, but
   tag only visible front-layer components in the overlay. For partly covered
   components, label only the exposed portion.
7. Validate source immutability, duplicate dimensions, linked specimens,
   wrapped labels, collision-free top-level placement, and no Vanilla
   substitution.

### Acceptance tests

Before reporting success, return measured results (not just a screenshot URL):

- Baseline comparison: original source and duplicate content tree are unchanged
   apart from the new annotation layer. Capture the baseline before writes.
- Coverage: zero unmapped visible targets, orphan labels or missing entry IDs.
   Check states and component families, not only total instance count.
- Geometry: zero label-to-label intersections, text overflow or unintended
   source-content occlusion; overlay at (0, 0); full rendered artifact bounds
   have at least the planned gutter from unrelated canvas artifacts.
- Specimens: actual component provenance and intended states match the ledger;
   no unintended placeholders, detached substitutes or unmarked proposals.
- Navigation: every label URL resolves to an existing inventory entry in this
   file; record whether editor click-through was exercised or only structurally
   checked. Matching IDs work even without hyperlink interaction.
- Visual review: inspect inventory and annotated frame at readable resolution,
   including crowded navigation and action rows. Fix failed checks, then rerun
   the affected checks; never report an untested gate as passed.

## Maintenance

The repository's skill file is authoritative. Update workspace mirrors by copying
   the reviewed canonical file, not by independently maintaining a shorter version.
Run `node scripts/check-skill.cjs` from the repository; optionally pass a mirror
path to verify byte-for-byte synchronization. This checks the instruction
contract only; a live Figma run is still required for behavioral validation.

## Report

Return the original, inventory, and annotated-copy IDs; mapped components with
their usage notes; known gaps; and the validation result.