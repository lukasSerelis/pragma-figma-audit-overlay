// Prints a self-contained use_figma script that runs the Pragma Migrate
// engine, so agents use the same classification and swaps as the plugin.
//
//   node scripts/agent-script.cjs keys   --nodes 1:2,3:4
//   node scripts/agent-script.cjs scan   --nodes 1:2,3:4 [--keys keys.json] [--items] [--ids 40]
//   node scripts/agent-script.cjs swap   --nodes 1:2 [--include-review] [--only button,chip] [--fingerprint] [--mode apps|sites]
//   node scripts/agent-script.cjs revert --nodes 1:2 [--fingerprint]
//   node scripts/agent-script.cjs report --nodes 1:2
//
// "keys" prints a tiny script returning the component keys and names under the
// nodes; save its result as JSON and pass --keys so only the relevant catalog
// entries (exact keys plus same-name Pragma targets) are sent. The full
// catalog is sent when it fits the use_figma size limit.
//
// Options: --overlay <json> merges extra mapping entries; --no-typography
// skips text styles; --out <file> writes the script to a file instead of
// stdout. --mode sets the semantic-typography mode on swapped frames
// (defaults to the mapping's typography default). File-level overrides taught
// in the plugin are always merged inside Figma.
const fs = require('node:fs');
const path = require('node:path');

const MAX_CHARS = 49000;
const root = path.resolve(__dirname, '..');
const [action, ...rest] = process.argv.slice(2);
const args = {};
for (let i = 0; i < rest.length; i++) {
  if (!rest[i].startsWith('--')) continue;
  const name = rest[i].slice(2);
  args[name] = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : true;
}

if (!['keys', 'scan', 'swap', 'revert', 'report'].includes(action) || typeof args.nodes !== 'string') {
  console.error('Usage: node scripts/agent-script.cjs <keys|scan|swap|revert|report> --nodes <id,id> [options]');
  process.exit(2);
}
const nodeIds = args.nodes.split(',').map((id) => id.trim().replace('-', ':')).filter(Boolean);

if (action === 'keys') {
  const keysScript = `
const seen = {};
for (const id of ${JSON.stringify(nodeIds)}) {
  const root = await figma.getNodeByIdAsync(id);
  if (!root) return { error: 'Node not found: ' + id };
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    if (node.type === 'INSTANCE') {
      const main = await node.getMainComponentAsync();
      const set = main && main.parent && main.parent.type === 'COMPONENT_SET' ? main.parent : null;
      if (main) seen[set ? set.key : main.key] = set ? set.name : main.name;
    }
    if ('children' in node) stack.push(...node.children);
  }
}
return seen;`;
  if (args.out) fs.writeFileSync(path.resolve(args.out), keysScript);
  else process.stdout.write(keysScript);
  process.exit(0);
}

const PragmaMigrate = require('../plugin/src/engine.js');
let mapping = JSON.parse(fs.readFileSync(path.join(root, 'mapping/vanilla-to-pragma.json'), 'utf8'));
if (args.overlay) mapping = PragmaMigrate.mergeMapping(mapping, JSON.parse(fs.readFileSync(path.resolve(args.overlay), 'utf8')));
// Library keys are only needed for design-system searches, not inside Figma.
for (const lib of Object.values(mapping.libraries)) delete lib.libraryKey;
for (const entry of mapping.mappings) {
  delete entry.guidance;
  for (const target of entry.targets) delete target.examples;
}
for (const entry of (mapping.typography && mapping.typography.styles) || []) delete entry.guidance;
// Catalog travels as library id -> [key] or [key, name]; names are kept only
// for Pragma entries, which name rules and suggestions match against.
const usedKeys = args.keys ? JSON.parse(fs.readFileSync(path.resolve(args.keys), 'utf8')) : null;
const usedNames = usedKeys ? new Set(Object.values(usedKeys).map(PragmaMigrate.nameKey)) : null;
const catalog = {};
for (const [key, info] of Object.entries(mapping.components)) {
  const pragma = (mapping.libraries[info.library] || {}).kind === 'pragma';
  if (usedKeys && !(key in usedKeys) && !(pragma && usedNames.has(PragmaMigrate.nameKey(info.name || '')))) continue;
  (catalog[info.library] = catalog[info.library] || []).push(pragma ? [key, info.name, info.type] : [key]);
}
delete mapping.components;

const enginePath = path.join(root, 'plugin/dist/engine.min.js');
if (!fs.existsSync(enginePath)) {
  console.error('plugin/dist/engine.min.js is missing. Run npm run build.');
  process.exit(1);
}
const engine = fs.readFileSync(enginePath, 'utf8');
const options = {
  action,
  nodes: nodeIds,
  includeReview: !!args['include-review'],
  only: typeof args.only === 'string' ? args.only.split(',') : null,
  items: !!args.items,
  fingerprint: !!args.fingerprint,
  mode: typeof args.mode === 'string' ? args.mode : ((mapping.typography && mapping.typography.collection) || {}).default || null,
  typography: !args['no-typography'],
  ids: Number(args.ids || 40),
};

const runner = `
const OPTIONS = ${JSON.stringify(options)};
let MAPPING = ${JSON.stringify(mapping)};
const CATALOG = ${JSON.stringify(catalog)};
MAPPING.components = {};
for (const library of Object.keys(CATALOG)) for (const [key, name, type] of CATALOG[library]) MAPPING.components[key] = { library, name, type: type === 'set' ? 'set' : 'component' };
const fileOverrides = figma.root.getSharedPluginData(PragmaMigrate.NAMESPACE, 'mapping');
if (fileOverrides) MAPPING = PragmaMigrate.mergeMapping(MAPPING, JSON.parse(fileOverrides));
const roots = [];
for (const id of OPTIONS.nodes) {
  const node = await figma.getNodeByIdAsync(id);
  if (!node) return { error: 'Node not found: ' + id };
  roots.push(node);
}
const engine = PragmaMigrate.createEngine({ figma, mapping: MAPPING });
const SCAN = { typography: OPTIONS.typography };
const compact = (result) => ({
  totals: result.totals,
  groups: result.groups.map((g) => ({
    kind: g.kind, family: g.family, count: g.count, status: g.status, bucket: g.bucket, library: g.library,
    componentKey: g.componentKey, mappingId: g.mappingId, block: g.block, migrated: g.migrated, nested: g.nested,
    targets: g.targets.map((t) => t.name), contribution: g.contribution, suggestion: g.suggestion,
    variants: g.variants, ids: g.ids.slice(0, OPTIONS.ids), truncated: g.ids.length > OPTIONS.ids,
  })),
  items: OPTIONS.items ? result.items.map((i) => ({ id: i.id, kind: i.kind, family: i.family, variant: i.variant, status: i.status, mappingId: i.mappingId || null, nested: i.nested })) : undefined,
});
if (OPTIONS.action === 'scan') return compact(await engine.scan(roots, SCAN));
if (OPTIONS.action === 'report') return { markdown: PragmaMigrate.reportMarkdown(await engine.scan(roots, SCAN), roots.map((r) => r.name).join(', ')) };
// Component or text style plus visible text per scanned item, for before/after comparison.
const fingerprint = async () => {
  if (!OPTIONS.fingerprint) return undefined;
  const out = [];
  for (const item of (await engine.scan(roots, SCAN)).items) {
    const node = await figma.getNodeByIdAsync(item.id);
    if (!node) continue;
    if (node.type === 'TEXT') {
      const style = node.textStyleId && node.textStyleId !== figma.mixed ? await figma.getStyleByIdAsync(node.textStyleId) : null;
      out.push([item.id, 'text style ' + (style ? style.name : 'none'), node.characters]);
      continue;
    }
    if (node.type !== 'INSTANCE') continue;
    const main = await node.getMainComponentAsync();
    const texts = node.findAllWithCriteria({ types: ['TEXT'] }).filter((t) => t.visible).map((t) => t.characters);
    out.push([item.id, (main && main.parent && main.parent.type === 'COMPONENT_SET' ? main.parent.name + ' / ' : '') + (main ? main.name : '?'), texts.join(' | ')]);
  }
  return out;
};
const before = { totals: (await engine.scan(roots, SCAN)).totals, fingerprint: await fingerprint() };
const allowed = OPTIONS.includeReview ? ['ready', 'review'] : ['ready'];
const results = OPTIONS.action === 'swap'
  ? await engine.applyAll(roots, 'swap', (item) => allowed.includes(item.status) && (!OPTIONS.only || OPTIONS.only.includes(item.mappingId)), { mode: OPTIONS.mode, typography: OPTIONS.typography })
  : await engine.applyAll(roots, 'revert');
const after = { totals: (await engine.scan(roots, SCAN)).totals, fingerprint: await fingerprint() };
return { changed: results.filter((r) => !r.skipped && !r.error).length, errors: results.filter((r) => r.error), results: results.slice(0, 60), mode: results.mode, before, after };
`;

const script = `${engine}\n${runner}`;
if (script.length > MAX_CHARS) {
  console.error(`Script is ${script.length} chars, above the use_figma limit.${usedKeys ? '' : ' Run the keys action first and pass --keys <file>.'}`);
  process.exit(1);
}
if (args.out) {
  fs.writeFileSync(path.resolve(args.out), script);
  console.error(`Wrote ${script.length} chars to ${args.out}`);
} else {
  process.stdout.write(script);
}