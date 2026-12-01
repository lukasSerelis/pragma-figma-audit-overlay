const test = require('node:test');
const assert = require('node:assert/strict');
const PragmaMigrate = require('../plugin/src/engine.js');
const fx = require('./fixtures.cjs');
const mapping = require('../mapping/vanilla-to-pragma.json');
const {
  figma, makeInstance, makeText, frame, typographyCollection,
  vanillaButton, vanillaChip, vanillaInputLabel, vanillaRule, pragmaTag, unknownRemote, legacyUnmapped, localWizard,
  vanillaTab, pragmaTab, vanillaTabs, pragmaTabs, unknownSearch,
  vanillaParagraph, vanillaH1, vanillaLink, pragmaPrimary, pragmaHeading1, strangerStyle, pragmaHeading3,
} = require('./fixtures.cjs');

const testMapping = PragmaMigrate.mergeMapping(mapping, {
  components: { 'legacy-unmapped': { library: 'vanilla-core', name: 'Old thing', type: 'component' } },
});

function engine(map = testMapping) {
  return PragmaMigrate.createEngine({ figma, mapping: map });
}

// ------------------------------------------------------------------ tests

test('classifies every coverage status', async () => {
  const e = engine();
  const cases = [
    [makeInstance(pragmaTag), 'pragma'],
    [makeInstance(vanillaButton), 'ready'],
    [makeInstance(vanillaInputLabel), 'review'],
    [makeInstance(vanillaRule), 'contribution'],
    [makeInstance(legacyUnmapped), 'unmapped'],
    [makeInstance(unknownRemote), 'unknown'],
    [makeInstance(localWizard), 'local'],
  ];
  for (const [instance, status] of cases) {
    assert.equal((await e.classify(instance)).status, status, instance.name);
  }
});

test('variant conditions pick Tag for read-only chips and Chip otherwise', async () => {
  const e = engine();
  const readOnly = await e.classify(makeInstance(vanillaChip, { variant: { Variant: 'Read-only', Color: 'Green', Size: 'Dense' } }));
  const actionable = await e.classify(makeInstance(vanillaChip, { variant: { Variant: 'Default', Color: 'Gray', Size: 'Default' } }));
  assert.equal(readOnly.target.name, 'Tag');
  assert.equal(actionable.target.name, 'Chip');
});

test('swap maps split variant axes, carries text, and revert restores the source', async () => {
  const e = engine();
  const button = makeInstance(vanillaButton, {
    variant: { Type: 'Negative', State: 'Disabled', Size: 'Small' },
    props: { 'Text#77:10': 'Delete model', 'Show icon left#98:20': true },
    name: 'Delete action',
  });
  const result = await e.swap(button);
  assert.equal(result.status, 'ready');
  assert.deepEqual(button._main.variantProperties, { State: 'Disabled', Hierarchy: 'Primary', Semantic: 'Destructive', Size: 'Dense' });
  assert.equal(button.children[0].characters, 'Delete model');
  assert.equal(button.componentProperties['Show icon#2260:0'].value, true);
  assert.equal((await e.classify(button)).status, 'pragma');
  assert.ok(e.readOrigin(button));

  assert.deepEqual(await e.swap(button), { id: button.id, skipped: 'already-migrated' });

  await e.toggle(button);
  assert.deepEqual(button._main.variantProperties, { Type: 'Negative', State: 'Disabled', Size: 'Small' });
  assert.equal(button.componentProperties['Text#77:10'].value, 'Delete model');
  assert.equal(button.children[0].characters, 'Delete model');
  assert.equal(button.name, 'Delete action');
  assert.equal(e.readOrigin(button), null);
});

test('chip swap maps colour and density and keeps key/value text by layer name', async () => {
  const e = engine();
  const chip = makeInstance(vanillaChip, { variant: { Variant: 'Read-only', Color: 'Green', Size: 'Default' }, texts: { Key: 'Cloud', Value: 'aws' } });
  await e.swap(chip);
  assert.equal(chip._main.parent.name, 'Tag');
  assert.deepEqual(chip._main.variantProperties, { Semantic: 'Success', Dense: 'False' });
  assert.deepEqual(chip.children.map((c) => c.characters), ['Cloud', 'aws']);
});

test('scan treats remote instances as leaves, descends local ones, skips hidden, flags detached', async () => {
  const e = engine();
  const nestedButton = makeInstance(vanillaButton);
  const wizard = makeInstance(localWizard);
  wizard.children = [nestedButton];
  nestedButton.parent = wizard;
  const hidden = makeInstance(vanillaButton, { visible: false });
  const detached = frame('Chip', []);
  const root = frame('Screen', [makeInstance(pragmaTag), makeInstance(vanillaButton), wizard, hidden, detached, makeInstance(vanillaRule)]);

  const result = await e.scan([root]);
  assert.equal(result.totals.all, 6);
  assert.deepEqual(result.totals.buckets, { done: 1, swap: 2, review: 0, contribute: 1, triage: 2 });
  assert.equal(result.totals.percent.pragmaAfterSwap, 50);
  const ready = result.groups.find((g) => g.status === 'ready');
  assert.equal(ready.count, 2);
  assert.equal(ready.nested, 1);
  assert.ok(result.groups.some((g) => g.status === 'detached' && g.family === 'Chip'));
  assert.ok(!result.groups.some((g) => g.status === 'detached' && g.family === 'Rule'));
});

test('applyAll swaps only items passing the filter and reverts everything migrated', async () => {
  const e = engine();
  const root = frame('Screen', [makeInstance(vanillaButton), makeInstance(vanillaInputLabel), makeInstance(vanillaRule)]);
  const swapped = await e.applyAll([root], 'swap', (item) => item.status === 'ready');
  assert.equal(swapped.length, 1);
  assert.equal((await e.scan([root])).totals.buckets.done, 1);
  const reverted = await e.applyAll([root], 'revert');
  assert.equal(reverted.length, 1);
  assert.equal((await e.scan([root])).totals.buckets.done, 0);
});

test('learned mappings derive cross-name variant tables from examples', () => {
  let entry = PragmaMigrate.learnEntry(null, {
    source: { key: 'src', type: 'set', name: 'Fancy Button', variants: { Type: 'Primary', State: 'Default' } },
    target: { key: 'tgt', type: 'set', name: 'Button', variants: { Hierarchy: 'Primary', Semantic: 'Constructive', State: 'Default' } },
  });
  assert.equal(entry.id, 'fancy-button');
  assert.equal(entry.status, 'review');
  assert.deepEqual(entry.targets[0].variants, { Hierarchy: { value: 'Primary' }, Semantic: { value: 'Constructive' } });

  entry = PragmaMigrate.learnEntry(entry, {
    source: { key: 'src', type: 'set', name: 'Fancy Button', variants: { Type: 'Negative', State: 'Hover' } },
    target: { key: 'tgt', type: 'set', name: 'Button', variants: { Hierarchy: 'Primary', Semantic: 'Destructive', State: 'Hover' } },
  });
  assert.deepEqual(entry.targets[0].variants, {
    Hierarchy: { from: 'Type', values: { Primary: 'Primary', Negative: 'Primary' } },
    Semantic: { from: 'Type', values: { Primary: 'Constructive', Negative: 'Destructive' } },
  });
  assert.equal(entry.targets[0].examples.length, 2);
});

test('text bound inside nested instances is carried by position', async () => {
  const e = engine();
  const field = makeInstance(vanillaInputLabel, { props: { 'Label#2367:55': 'Model name', '↳ Description#2367:56': 'Lowercase only' } });
  await e.swap(field);
  assert.equal(field._main.parent.name, 'Text field');
  assert.deepEqual(field.children.map((c) => c.characters), ['Model name', 'Text', 'Lowercase only']);
  await e.revert(field);
  assert.equal(field.componentProperties['Label#2367:55'].value, 'Model name');
});

test('markdown report lists contribution gaps with next actions', async () => {
  const e = engine();
  const root = frame('Screen', [makeInstance(vanillaRule), makeInstance(unknownRemote), makeInstance(vanillaButton)]);
  const md = PragmaMigrate.reportMarkdown(await e.scan([root]), 'Test');
  assert.match(md, /\| Rule \| 1 \| Needs contribution \| - \| block-missing \| Use a semantic border token/);
  assert.match(md, /\| Mystery \| 1 \| Unclassified library \|/);
  assert.match(md, /After one-click swaps: 33%/);
});

test('mapping overlays replace entries by id', () => {
  const merged = PragmaMigrate.mergeMapping(mapping, { mappings: [{ id: 'rule', source: { key: 'x' }, status: 'ready', targets: [] }] });
  assert.equal(merged.mappings.length, mapping.mappings.length);
  assert.equal(merged.mappings.find((m) => m.id === 'rule').status, 'ready');
});

test('text styles are classified, swapped to Pragma with the apps mode, and reverted', async () => {
  const e = engine();
  const body = makeText(vanillaParagraph, 'Model names may only contain lowercase letters');
  const title = makeText(vanillaH1, 'Bootstrap controller');
  const link = makeText(vanillaLink, 'Learn more');
  const odd = makeText(strangerStyle, 'Odd');
  const bare = makeText(null, 'No style');
  const done = makeText(pragmaPrimary, 'Already Pragma');
  const screen = frame('Screen', [body, title, link, odd, bare, done]);

  const before = await e.scan([screen]);
  const statuses = Object.fromEntries(before.items.map((i) => [i.name, i.status]));
  assert.deepEqual(statuses, {
    'Model names may only contain lowercase letters': 'ready', 'Bootstrap controller': 'ready',
    'Learn more': 'contribution', Odd: 'unknown', 'No style': 'unstyled', 'Already Pragma': 'pragma',
  });
  assert.equal(before.totals.byKind.text.all, 6);

  const results = await e.applyAll([screen], 'swap', null, { mode: 'apps' });
  assert.equal(results.filter((r) => !r.skipped).length, 2);
  assert.equal(body.textStyleId, pragmaPrimary.id);
  assert.equal(title.textStyleId, pragmaHeading1.id);
  assert.deepEqual(results.mode, { collection: 'semantic-typography', mode: 'apps', contexts: 1, changed: 1 });
  assert.equal(screen.explicitVariableModes[typographyCollection.id], '1:3');
  assert.equal(await e.modeOf(body), 'apps');

  await e.applyAll([screen], 'revert');
  assert.equal(body.textStyleId, vanillaParagraph.id);
  assert.equal(title.textStyleId, vanillaH1.id);
  assert.deepEqual(screen.explicitVariableModes, {}, 'mode removed because the frame had none before');
});

test('revert restores a frame mode that was set before the swap', async () => {
  const e = engine();
  const screen = frame('Marketing', [makeText(vanillaParagraph, 'Hello')]);
  screen.setExplicitVariableModeForCollection(typographyCollection, '1:2');
  await e.applyAll([screen], 'swap', null, { mode: 'apps' });
  assert.equal(screen.explicitVariableModes[typographyCollection.id], '1:3');
  await e.applyAll([screen], 'revert');
  assert.equal(screen.explicitVariableModes[typographyCollection.id], '1:2');
});

test('Tabs swaps the wrapper and the Tab items in its slot, then reverts both', async () => {
  const e = engine();
  const items = ['Constraints', 'Bootstrap constraints'].map((label, i) =>
    makeInstance(vanillaTab, { variant: { State: i === 1 ? 'Active' : 'Default' }, props: { 'Text#1001:2': label } }));
  const tabs = makeInstance(vanillaTabs, { children: items });
  const screen = frame('Screen', [tabs]);

  assert.equal((await e.classify(tabs)).status, 'ready');
  const [result] = await e.applyAll([screen], 'swap');
  assert.equal(result.nested, 2);
  assert.equal(tabs._main, pragmaTabs);
  assert.deepEqual(items.map((t) => [t._main.parent === pragmaTab, t._main.variantProperties.State, t.children[0].characters]),
    [[true, 'Default', 'Constraints'], [true, 'Active', 'Bootstrap constraints']]);

  await e.applyAll([screen], 'revert');
  assert.equal(tabs._main, vanillaTabs);
  assert.ok(items.every((t) => t._main.parent === vanillaTab));
  assert.equal(items[1].componentProperties['Text#1001:2'].value, 'Bootstrap constraints');
});

test('legacy parts inside components that cannot be swapped are counted and swapped', async () => {
  const e = engine();
  const tab = makeInstance(vanillaTab, { props: { 'Text#1001:2': 'Overview' } });
  const wrapper = makeInstance(unknownRemote);
  wrapper.children = [tab];
  tab.parent = wrapper;
  const screen = frame('Screen', [wrapper]);
  const result = await e.scan([screen]);
  const nested = result.groups.find((g) => g.mappingId === 'tab');
  assert.equal(nested.nested, 1);
  await e.applyAll([screen], 'swap');
  assert.equal(tab._main.parent, pragmaTab);
  assert.equal(wrapper._main, unknownRemote);
});

test('unclassified components get a same-name Pragma suggestion', async () => {
  const e = engine();
  const item = await e.classify(makeInstance(unknownSearch));
  assert.equal(item.status, 'unknown');
  assert.deepEqual(item.suggestion && [item.suggestion.name, item.suggestion.key, item.suggestion.library],
    ['Search', '84c58c4b2a90aca29a1daeedd6ae90c088180756', 'pragma-global']);
  const md = PragmaMigrate.reportMarkdown(await e.scan([frame('S', [makeInstance(unknownSearch)])]));
  assert.match(md, /Pragma has "Search" \(pragma-global\); map it after review/);
});

test('any style bound to semantic-typography counts as Pragma, even if unmapped', async () => {
  const e = engine();
  const item = await e.classifyText(makeText(pragmaHeading3, 'Networking & Proxy'));
  assert.equal(item.status, 'pragma');
  assert.equal(item.family, 'heading/3/root');
});

test('Vanilla text-style overrides inside Pragma components are counted, fixed and reverted', async () => {
  const e = engine();
  const tag = makeInstance(pragmaTag);
  await tag.children[1].setTextStyleIdAsync(vanillaParagraph.id);
  const screen = frame('Screen', [tag]);

  const result = await e.scan([screen]);
  const inner = result.groups.find((g) => g.kind === 'text');
  assert.deepEqual([inner.family, inner.status, inner.nested], ['p/default', 'ready', 1]);

  await e.applyAll([screen], 'swap', null, { mode: 'apps' });
  assert.equal(tag.children[1].textStyleId, pragmaPrimary.id);
  assert.equal(screen.explicitVariableModes[typographyCollection.id], '1:3');
  const after = (await e.scan([screen])).groups.find((g) => g.kind === 'text');
  assert.deepEqual([after.status, after.migrated], ['pragma', 1]);

  await e.applyAll([screen], 'revert');
  assert.equal(tag.children[1].textStyleId, vanillaParagraph.id);
  assert.deepEqual(screen.explicitVariableModes, {});
});

test('component swaps replace Vanilla text styles that Figma carries over', async () => {
  const e = engine();
  const button = makeInstance(vanillaButton, { props: { 'Text#77:10': 'Next' } });
  await button.children[0].setTextStyleIdAsync(vanillaParagraph.id);
  const result = await e.swap(button);
  assert.equal(result.textStyles, 1);
  assert.equal(button.children[0].textStyleId, pragmaPrimary.id);
  await e.revert(button);
  assert.equal(button._main.parent, vanillaButton);
  assert.equal(button.children[0].textStyleId, vanillaParagraph.id);
});

test('name rules map same-name Vanilla icons (ready) and logos (review) to Pragma', async () => {
  const e = engine();
  const icon = await e.classify(fx.makeInstance(fx.vanillaUnitsIcon, { width: 16, height: 16 }));
  assert.deepEqual([icon.status, icon.target.name, icon.target.key, icon.block], ['ready', 'units', 'a0a473a4d38c4c0be2dd38ec7a96bfd345334b8d', 'global.component.icon']);
  const logo = await e.classify(fx.makeInstance(fx.brandJujuLogo, { width: 120, height: 32 }));
  assert.deepEqual([logo.status, logo.target.library], ['review', 'pragma-logos']);
  const table = await e.classify(fx.makeInstance(fx.tableWithText, { width: 16, height: 16 }));
  assert.notEqual(table.status, 'ready', 'components with text are not treated as icons');

  const instance = fx.makeInstance(fx.vanillaUnitsIcon, { width: 16, height: 16 });
  await e.swap(instance);
  assert.equal(instance._main, fx.pragmaUnits);
  await e.revert(instance);
  assert.equal(instance._main, fx.vanillaUnitsIcon);
});
