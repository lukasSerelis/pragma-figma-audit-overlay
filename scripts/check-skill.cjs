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
console.log('Skill contract checks passed' + (process.argv[2] ? '; mirror matches' : ''));