const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const skillPath = path.resolve(__dirname, '../.github/skills/pragma-figma-audit-overlay/SKILL.md');
const skill = fs.readFileSync(skillPath, 'utf8');
assert.match(skill, /^---\r?\nname: pragma-figma-audit-overlay\r?\n/);
assert.match(skill, /^description: "[^\r\n]+"$/m);
assert.ok(skill.split(/\r?\n/).length < 500, 'Skill must stay below 500 lines');
for (const requirement of [
  '### Preflight', '## Mapping contract', '## Annotation layout',
  '### Acceptance tests', 'source-to-target typography table',
  'source library, component key, variant', 'zero unmapped visible targets',
  'label-to-label intersections', 'unresolved decision',
  'native hyperlinks', 'interaction as untested',
  'Annotations - Toggle visibility', 'source immutability',
  'no Vanilla', '160px gutter', 'readable resolution',
]) {
  assert.ok(skill.includes(requirement), `Missing requirement: ${requirement}`);
}
if (process.argv[2]) {
  assert.equal(fs.readFileSync(path.resolve(process.argv[2]), 'utf8'), skill,
    'Workspace mirror differs from canonical skill');
}

const migratePath = path.resolve(__dirname, '../.github/skills/pragma-migrate/SKILL.md');
const migrate = fs.readFileSync(migratePath, 'utf8');
assert.match(migrate, /^---\r?\nname: pragma-migrate\r?\n/);
assert.match(migrate, /^description: "[^\r\n]+"$/m);
assert.ok(migrate.split(/\r?\n/).length < 500, 'pragma-migrate skill must stay below 500 lines');
for (const requirement of [
  'scripts/agent-script.cjs', 'block_lookup', 'modifier_lookup', 'search_design_system',
  'figma-missing', 'block-missing', '--fingerprint', 'Never substitute a Vanilla',
  'npm run check', 'semantic-typography', 'token_lookup', 'add-catalog.cjs',
]) {
  assert.ok(migrate.includes(requirement), `pragma-migrate missing requirement: ${requirement}`);
}
console.log('Skill contract checks passed' + (process.argv[2] ? '; mirror matches' : ''));