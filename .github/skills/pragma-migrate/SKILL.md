---
name: pragma-migrate
description: "Use when measuring how much of a legacy (Vanilla) Figma design can become Pragma, swapping Vanilla instances to linked Pragma components or reverting them, or triaging unmapped components into the shared mapping with Pragma MCP evidence. Produces coverage totals, a contribution list, and reviewed mapping entries."
argument-hint: "Figma frame URL(s); optional mode: coverage (default), swap, revert, triage"
---

# Pragma Migrate

One engine, two front ends. Designers use the **Pragma Migrate** Figma plugin;
agents run the same engine through `use_figma` with `scripts/agent-script.cjs`.
Both read `mapping/vanilla-to-pragma.json`, so a decision made once applies
everywhere. Pragma MCP knowledge is captured in that mapping; scans and swaps
are deterministic and do not query Pragma at run time.

## Preconditions

- Figma MCP with `use_figma`. Load `figma-use` before every `use_figma` call;
  also load `figma-generate-design` before any call that changes the canvas.
- Pragma MCP (`block_lookup`, `block_list`, `modifier_lookup`) for every
  mapping decision. If Pragma does not respond, stop triage and say so; scans
  and swaps of existing entries may continue.
- Never substitute a Vanilla component for a missing Pragma component. A
  product-specific Pragma library (Launchpad, Anbox) is not equivalent for
  another product merely because it is linked.

## Running the engine

Generate the script from the repository root and pass the output **unchanged**
as the `code` of one `use_figma` call:

```bash
node scripts/agent-script.cjs scan   --nodes <id,id>
node scripts/agent-script.cjs report --nodes <id>
node scripts/agent-script.cjs swap   --nodes <id> --fingerprint [--include-review] [--only button,chip]
node scripts/agent-script.cjs revert --nodes <id> --fingerprint
```

The script merges file-level overrides taught in the plugin and fails if it
would exceed the `use_figma` size limit. Never hand-edit the engine inline.
When the full catalog is too large, run `keys` first (a tiny script returning
the component keys and names under the nodes), save its result as JSON, and
pass `--keys <file>` to the other actions.

## Catalog: icons, logos and other libraries

The plugin recognises components only by exact key from the mapping catalog;
the Plugin API cannot browse libraries, and Pragma MCP holds blocks and
tokens, not individual icons or logos. To catalog a whole library, list its
source file with one read-only `use_figma` call per page:

```js
const page = await figma.getNodeByIdAsync(PAGE_ID);
await page.loadAsync();
return page.findAllWithCriteria({ types: ['COMPONENT', 'COMPONENT_SET'] })
  .filter((n) => !(n.type === 'COMPONENT' && n.parent.type === 'COMPONENT_SET') && !/^[._]/.test(n.name))
  .map((n) => n.key + (n.type === 'COMPONENT_SET' ? 's' : 'c') + n.name).join('\n');
```

Save the lines and run `node scripts/add-catalog.cjs --library <id> <file>`.
`nameRules` then map same-name components: icon-sized, square, text-free
instances to Pragma Assets icons (`ready`), and logos to the Pragma Logos
library (`review`, since logo sets have lockup and colour variants).

## Coverage (default)

1. Run `scan` for the supplied frames. Report the five buckets (already
   Pragma, ready to swap, needs review, needs contribution, needs triage) and
   the `pragmaNow` / `pragmaAfterSwap` percentages, overall and split into
   components and typography (`totals.byKind`).
2. List contribution and triage groups with instance counts, reason and next
   action (`report` returns this as Markdown). Groups with a `suggestion` have
   a same-name Pragma component in the catalog; treat it as a lead, not a
   decision.
3. Offer triage for `unknown`, `unmapped`, `local` and `unstyled` groups;
   offer swaps only for `ready` groups.

Scans look inside components that cannot be swapped as a whole (unknown,
unmapped, local, contribution), so legacy parts nested in them are counted
and can be swapped as instance overrides.

## Typography

- Free text layers are classified by text style key against
  `mapping.typography.styles`; each entry names the Pragma token role it was
  decided from (`typography.text.primary`, `typography.heading.1`). Any style
  bound to the `semantic-typography` collection counts as Pragma even when no
  entry targets it, so manually applied Pragma styles are recognised.
- Figma keeps text style overrides when a component is swapped, so Pragma
  instances often still carry Vanilla styles (for example `p/default` inside a
  Pragma Select field). Scans report these as nested text items; swaps replace
  them, including straight after a component swap, and revert restores them.
- Pragma Foundations styles are bound to the `semantic-typography` variable
  collection with `sites` and `apps` modes (for example heading 1 is 42px in
  sites and 24px in apps; body text is 16px and 14px). Swaps set the chosen
  mode on the top-level frame (`--mode apps|sites`, default from the mapping)
  and revert restores the frame's previous mode.
- To map a new text style: confirm its role with Pragma MCP `token_list` /
  `token_lookup` (search `typography`), find the Foundations style with
  `search_design_system` (`entity: "style"`), and check resolved sizes per
  mode with a read-only `use_figma` call before marking it `ready`.

## Swap and revert

- Swap only when the user asks. Default to `ready`; include `review` only with
  explicit consent. If the original must stay untouched, duplicate the frame
  first and swap the copy.
- Use `--fingerprint`; compare before/after rows and screenshot the frame at
  readable resolution. Labels, values and states must survive; lost text is a
  failed swap: revert it and record the gap.
- Revert uses origin data stored on each instance (`pragma_migrate/origin`
  shared plugin data). A full revert must reproduce the pre-swap fingerprint.

## Triage: extending the mapping with Pragma MCP

For each `unknown` or `unmapped` group, most instances first:

1. **Identify the library by key.** `search_design_system` for the family
   name; accept a library only when `componentKey`/`componentSetKey` equals the
   group's `componentKey`. Name matches alone are not evidence. Save the search
   result JSON and run `node scripts/add-catalog.cjs <file>` so every Vanilla
   and Pragma component it returned joins the catalog by exact key. No match:
   leave `unknown`.
2. **Resolve the Pragma block.** Batch `block_lookup` for candidate names in
   the product's tier (`tier: "all"` only when unresolved). Read usage and
   "when not to use"; they decide conditional targets (for example, read-only
   chips become Tag because Pragma chips are always actionable).
3. **Resolve variant axes.** `modifier_lookup` for the block's modifier
   families (Importance, Anticipation, Criticality) to map legacy variants to
   Pragma axes such as Hierarchy x Semantic.
4. **Find the Figma target.** `search_design_system` with `includeLibraryKeys`
   from the mapping's Pragma libraries. In one read-only `use_figma` call,
   import source and target by key and read `componentPropertyDefinitions`
   and text layer names for both.
5. **Decide the status.**
   - `ready`: every used variant maps and labels carry, verified by swapping a
     duplicate or test frame.
   - `review`: plausible target whose structure differs (for example input +
     label to field); designers approve it in the plugin.
   - `contribution`, `reason: "figma-missing"`: the Pragma block exists but no
     shared Figma component does.
   - `contribution`, `reason: "block-missing"`: no block in the product's tier.
   Always give `next` for contributions.
6. **Write the entry** in `mapping/vanilla-to-pragma.json` with `block`, a
   one-line `guidance` from Pragma usage, `variants` value tables and `props`
   renames. Add other keys of the same legacy component as `source.aliases`.
   For slot-based wrappers (Tabs), set `"nested": "swap"` on the target so the
   legacy items inside the slot are migrated with it. Run `npm run check`,
   `npm test` and `npm run build`.

## Teaching loop

Designers can teach a pair (legacy + Pragma instance) in the plugin. Each pair
is stored as an example; variant tables are derived when examples agree.
Learned entries are always `review`. Export them with **Mapping overrides**,
then validate each with triage steps 2-5 before merging into the mapping.

## Report

Return coverage totals, swapped/reverted counts with the fingerprint result,
mapping entries added or changed with their Pragma evidence (block URI and the
usage rule applied), and the remaining contribution list.
