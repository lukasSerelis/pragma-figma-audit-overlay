// Adds components to the mapping catalog by exact key, so the plugin can tell
// legacy from Pragma. Two input formats:
//
//   node scripts/add-catalog.cjs <search-result.json> [more.json ...]
//     Saved Figma MCP search_design_system results; only libraries already
//     declared in the mapping are ingested.
//   node scripts/add-catalog.cjs --library <id> <listing.txt>
//     A library file listing, one "<40-char key><s|c><name>" per line, as
//     produced by the listing script in the pragma-migrate skill.
const fs = require('node:fs');
const path = require('node:path');

const file = path.join(__dirname, '../mapping/vanilla-to-pragma.json');
const mapping = JSON.parse(fs.readFileSync(file, 'utf8'));
const libraryIds = {};
for (const [id, lib] of Object.entries(mapping.libraries)) libraryIds[lib.name] = id;

const known = new Set(Object.keys(mapping.components));
for (const entry of mapping.mappings) {
  [entry.source.key, ...(entry.source.aliases || []), ...entry.targets.map((t) => t.key)].forEach((key) => known.add(key));
}

let added = 0;
const skippedLibraries = new Set();
const args = process.argv.slice(2);
const listingLibrary = args[0] === '--library' ? args[1] : null;
if (listingLibrary && !mapping.libraries[listingLibrary]) {
  console.error(`Unknown library id ${listingLibrary}; declare it in mapping.libraries first.`);
  process.exit(1);
}
for (const input of listingLibrary ? args.slice(2) : args) {
  const raw = fs.readFileSync(path.resolve(input), 'utf8');
  if (listingLibrary) {
    for (const line of raw.split(/\r?\n/)) {
      const match = /^([0-9a-f]{40})([sc])(.+)$/.exec(line.trim());
      if (!match || known.has(match[1])) continue;
      mapping.components[match[1]] = { library: listingLibrary, name: match[3].trim(), type: match[2] === 's' ? 'set' : 'component' };
      known.add(match[1]);
      added++;
    }
    continue;
  }
  const data = JSON.parse(raw);
  for (const result of data.results || []) {
    for (const component of result.components || []) {
      const key = component.componentSetKey || component.componentKey;
      const library = libraryIds[component.libraryName];
      if (!library) {
        skippedLibraries.add(component.libraryName);
        continue;
      }
      if (!key || known.has(key)) continue;
      mapping.components[key] = { library, name: component.name.trim(), type: component.componentSetKey ? 'set' : 'component' };
      known.add(key);
      added++;
    }
  }
}

mapping.components = Object.fromEntries(Object.entries(mapping.components).sort((a, b) => a[1].library.localeCompare(b[1].library) || a[1].name.localeCompare(b[1].name)));
fs.writeFileSync(file, JSON.stringify(mapping, null, 2) + '\n');
console.log(`Added ${added} catalog components. Ignored libraries not in the mapping: ${[...skippedLibraries].length}`);
