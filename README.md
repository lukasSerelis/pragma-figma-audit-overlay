# Pragma Figma Audit Overlay

Move legacy (Vanilla) Figma designs to Pragma components: see how much can be
swapped right now, flip Vanilla ⇄ Pragma in one click, and get a clear list of
what still needs a Pragma contribution.

| Piece | For | What it does |
| --- | --- | --- |
| [Pragma Migrate plugin](plugin/) | Designers in Figma | Coverage dashboard, one-click swap/revert, highlight overlay, teach mappings, gap report |
| [`pragma-migrate` skill](.github/skills/pragma-migrate/SKILL.md) | Agents | Same engine through `use_figma`; triages unmapped components with Pragma MCP |
| [`pragma-figma-audit-overlay` skill](.github/skills/pragma-figma-audit-overlay/SKILL.md) | Agents | Linked Pragma inventory and annotated migration map |

All three share [`mapping/vanilla-to-pragma.json`](mapping/vanilla-to-pragma.json).
See [how it works](docs/how-it-works.md) for the step-by-step diagram and
where Pragma MCP is used.

## Pragma Migrate plugin

1. Run `npm run build` (only needed after editing `plugin/src` or the mapping;
   `plugin/dist` is committed).
2. In Figma desktop: **Plugins → Development → Import plugin from manifest…**
   and choose [`plugin/manifest.json`](plugin/manifest.json).
3. Run **Pragma Migrate → Coverage dashboard**.

| Command | Result |
| --- | --- |
| Coverage dashboard | Buckets for the selection or page (components and typography): already Pragma, ready to swap, needs review, needs contribution, needs triage |
| Toggle selection Vanilla ⇄ Pragma | Swaps ready instances and text styles, or reverts if they were migrated. Assign it a shortcut via quick actions |
| Swap / Revert selection | Explicit one-way versions of the toggle |
| Toggle coverage highlight | Colour-coded overlay layer on the page; run again to remove it |

**Text sizes: Apps | Sites** in the dashboard picks the `semantic-typography`
mode for frames with Pragma content (apps: heading 1 is 24px and body 14px;
sites: 42px and 16px). Pragma components and styles render at sites sizes until
their frame has the apps mode, so the dashboard flags frames that are not on the
chosen mode with an **Apply** button. Swaps set it too, and revert restores the
frame's previous mode.

In the dashboard, select one instance or text layer to see its Pragma target
and guidance, or select a legacy and a Pragma instance to **teach** a mapping.
Icons and logos are matched by name to the catalogued Pragma Assets and Logos
libraries (icons are one-click swaps; logos need review because of their
variants). When another unclassified component shares its name with a
catalogued Pragma component, **Map to Pragma …** records it for review. Taught mappings are
stored in the file as `review` and exported with **Mapping overrides** for an
agent to validate with Pragma before merging.

## Audit overlay

<img src="assets/inventory.svg" alt="Pragma component inventory example" width="720">

<img src="assets/overlay.svg" alt="Annotated Figma migration map example" width="720">

## Try it

Copy [`.github/skills`](.github/skills) into the same path in your repository,
then ask your agent:

```text
/pragma-migrate <Figma frame URL>
/pragma-figma-audit-overlay <Figma frame URL>
```

## Live Examples

Three completed Juju runs: [source frames, inventories, and overlay maps](examples/README.md).

## Prerequisites

- A [skills-compatible agent](https://code.visualstudio.com/docs/copilot/customization/agent-skills).
- The [Figma remote MCP server](https://developers.figma.com/docs/figma-mcp-server/remote-server-installation/) connected with write access to the file.
- Access to your Pragma and application Figma libraries.

### Install Pragma MCP

Recommended ([install Bun](https://bun.sh/)):

```bash
bun i -g @canonical/pragma-cli
pragma setup
```

Or use [npm](https://www.npmjs.com/package/@canonical/pragma-cli):

```bash
npm i -g @canonical/pragma-cli
pragma setup
```

`pragma setup` detects supported agent harnesses. Open a new agent chat, then
ask: `Using Pragma, how many components are in the graph?`

See [Canonical Pragma](https://github.com/canonical/pragma) for supported
harnesses and setup details. VS Code and VSCodium support is experimental.

The skill uses Pragma tools for the migration decisions and Figma MCP for canvas
writes. It preserves the source frame, inventories linked replacements, and adds
one toggleable annotation layer only for visible front-layer elements.

Every overlay label carries a stable ID (for example `F02`) that matches its
inventory entry and links to it. Inventory specimens show the source's real
content and states, and open design decisions are flagged rather than hidden.

Before it writes, the skill checks Pragma access, Figma MCP read/write workflow
availability, source-frame access, and the required linked libraries.

## Development

```bash
npm install     # once, for the esbuild minifier used by the build
npm test        # engine and plugin tests (mock Figma API)
npm run build   # bundle plugin/dist from plugin/src and the mapping
npm run check   # skill contract, mapping validation, build freshness
```

Extend the mapping with the `pragma-migrate` skill's triage steps, never by
name matching alone; `scripts/check-mapping.cjs` rejects malformed entries and
`scripts/add-catalog.cjs` adds exact-key library components from saved
`search_design_system` results.

## License

[MIT](LICENSE)