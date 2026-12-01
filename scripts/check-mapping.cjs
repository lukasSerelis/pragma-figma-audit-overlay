// Validates mapping/vanilla-to-pragma.json (or a mapping/overlay passed as an argument).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const file = path.resolve(process.argv[2] || path.join(__dirname, '../mapping/vanilla-to-pragma.json'));
const mapping = JSON.parse(fs.readFileSync(file, 'utf8'));
const KINDS = ['legacy', 'pragma', 'contribution'];
const STATUSES = ['ready', 'review', 'contribution'];
const TYPES = ['set', 'component'];
const KEY = /^[0-9a-f]{40}$/;
const errors = [];
const check = (condition, message) => { if (!condition) errors.push(message); };

assert.equal(mapping.version, 1, 'mapping.version must be 1');
for (const [id, lib] of Object.entries(mapping.libraries || {})) {
  check(lib.name, `library ${id}: missing name`);
  check(KINDS.includes(lib.kind), `library ${id}: kind must be one of ${KINDS}`);
}
const libraryKind = (id) => (mapping.libraries[id] || {}).kind;
for (const [key, info] of Object.entries(mapping.components || {})) {
  check(KEY.test(key), `component ${key}: key must be a 40-char Figma key`);
  check(libraryKind(info.library), `component ${key}: unknown library ${info.library}`);
}

const ids = new Set();
const sourceKeys = new Map();
for (const entry of mapping.mappings || []) {
  const at = `mapping ${entry.id}`;
  check(/^[a-z0-9-]+$/.test(entry.id || ''), `${at}: id must be kebab-case`);
  check(!ids.has(entry.id), `${at}: duplicate id`);
  ids.add(entry.id);
  check(STATUSES.includes(entry.status), `${at}: status must be one of ${STATUSES}`);
  const source = entry.source || {};
  for (const key of [source.key, ...(source.aliases || [])]) {
    check(KEY.test(key || ''), `${at}: source key ${key} must be a 40-char Figma key`);
    check(!sourceKeys.has(key), `${at}: source key ${key} already mapped by ${sourceKeys.get(key)}`);
    sourceKeys.set(key, entry.id);
  }
  check(TYPES.includes(source.type), `${at}: source.type must be set or component`);
  check(source.name, `${at}: source.name missing`);
  check(['legacy', 'contribution'].includes(libraryKind(source.library)), `${at}: source library must be legacy or contribution`);
  const targets = entry.targets || [];
  if (entry.status === 'contribution') {
    check(entry.contribution && entry.contribution.reason && entry.contribution.next, `${at}: contribution needs reason and next`);
    check(targets.length === 0, `${at}: contribution entries have no targets`);
    continue;
  }
  check(targets.length > 0, `${at}: ready/review entries need a target`);
  targets.forEach((target, i) => {
    const t = `${at} target ${i}`;
    check(KEY.test(target.key || ''), `${t}: key must be a 40-char Figma key`);
    check(TYPES.includes(target.type), `${t}: type must be set or component`);
    check(target.name, `${t}: name missing`);
    check(libraryKind(target.library) === 'pragma', `${t}: library must be a pragma library`);
    if (i === targets.length - 1 && targets.length > 1) check(!target.when, `${t}: last target must be an unconditional fallback`);
    for (const [prop, spec] of Object.entries(target.variants || {})) {
      check(spec.value !== undefined || spec.from, `${t}: variant ${prop} needs from or value`);
    }
  });
}

const RULE_STATUSES = ['ready', 'review'];
for (const rule of mapping.nameRules || []) {
  const at = `name rule ${rule.id}`;
  check(/^[a-z0-9-]+$/.test(rule.id || ''), `${at}: id must be kebab-case`);
  check(libraryKind(rule.targetLibrary) === 'pragma', `${at}: targetLibrary must be a pragma library`);
  check(RULE_STATUSES.includes(rule.status), `${at}: status must be ready or review`);
}

const typography = mapping.typography;
if (typography) {
  const collection = typography.collection || {};
  check(KEY.test(collection.key || ''), 'typography.collection.key must be a 40-char Figma key');
  check(Array.isArray(collection.modes) && collection.modes.includes(collection.default), 'typography.collection.default must be one of its modes');
  const styleIds = new Set();
  const styleKeys = new Map();
  for (const entry of typography.styles || []) {
    const at = `text style ${entry.id}`;
    check(/^[a-z0-9-]+$/.test(entry.id || ''), `${at}: id must be kebab-case`);
    check(!styleIds.has(entry.id), `${at}: duplicate id`);
    styleIds.add(entry.id);
    check(STATUSES.includes(entry.status), `${at}: status must be one of ${STATUSES}`);
    const source = entry.source || {};
    for (const key of [source.key, ...(source.aliases || [])]) {
      check(KEY.test(key || ''), `${at}: source key ${key} must be a 40-char Figma key`);
      check(!styleKeys.has(key), `${at}: source key ${key} already mapped by ${styleKeys.get(key)}`);
      styleKeys.set(key, entry.id);
    }
    check(libraryKind(source.library) === 'legacy', `${at}: source library must be legacy`);
    if (entry.status === 'contribution') {
      check(entry.contribution && entry.contribution.reason && entry.contribution.next, `${at}: contribution needs reason and next`);
      continue;
    }
    const target = entry.target || {};
    check(KEY.test(target.key || ''), `${at}: target key must be a 40-char Figma key`);
    check(libraryKind(target.library) === 'pragma', `${at}: target library must be a pragma library`);
    check(/^typography\./.test(entry.token || ''), `${at}: token must name the Pragma typography token it was decided from`);
  }
}

if (errors.length) {
  console.error(`${errors.length} mapping error(s) in ${path.relative(process.cwd(), file)}:\n- ${errors.join('\n- ')}`);
  process.exit(1);
}
const counts = STATUSES.map((s) => `${(mapping.mappings || []).filter((m) => m.status === s).length} ${s}`).join(', ');
const styles = (mapping.typography && mapping.typography.styles) || [];
console.log(`Mapping checks passed: ${(mapping.mappings || []).length} component entries (${counts}), ${styles.length} text styles`);
