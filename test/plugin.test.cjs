// Smoke-tests the built plugin (plugin/dist/code.js) against a mock Figma host:
// dashboard messages and headless menu commands must run without errors.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const fx = require('./fixtures.cjs');

const code = fs.readFileSync(path.join(__dirname, '../plugin/dist/code.js'), 'utf8');
const settle = async () => { for (let i = 0; i < 50; i++) await new Promise((resolve) => setImmediate(resolve)); };

function findNode(node, id) {
  if (node.id === id) return node;
  for (const child of node.children || []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

function host({ command, children, selection = [] }) {
  const page = { type: 'PAGE', id: 'p1', name: 'Page 1', children: [], selection };
  page.appendChild = (node) => { page.children = page.children.filter((n) => n !== node).concat(node); node.parent = page; };
  children.forEach((child) => page.appendChild(child));
  const rootData = {};
  const listeners = {};
  const out = { posted: [], notices: [], closed: null, page, rootData };
  const shell = (type) => {
    const data = {};
    const node = {
      type, id: `n${Math.random()}`, name: '', children: [], visible: true,
      getSharedPluginData: (ns, key) => data[`${ns}:${key}`] || '',
      setSharedPluginData: (ns, key, value) => { data[`${ns}:${key}`] = value; },
      resize(width, height) { node.width = width; node.height = height; },
      appendChild(child) { node.children.push(child); child.parent = node; },
      remove() { page.children = page.children.filter((n) => n !== node); },
    };
    return node;
  };
  out.figma = Object.assign({}, fx.figma, {
    command,
    root: {
      name: 'Test file',
      getSharedPluginData: (ns, key) => rootData[`${ns}:${key}`] || '',
      setSharedPluginData: (ns, key, value) => { rootData[`${ns}:${key}`] = value; },
    },
    currentPage: page,
    showUI() {},
    ui: { postMessage: (message) => out.posted.push(message), resize() {} },
    on(event, fn) { (listeners[event] = listeners[event] || []).push(fn); },
    notify: (text) => out.notices.push(text),
    closePlugin: (text) => { out.closed = text; },
    viewport: { scrollAndZoomIntoView() {} },
    util: { solidPaint: (color) => ({ type: 'SOLID', color }) },
    getNodeByIdAsync: async (id) => findNode(page, id),
    createFrame: () => shell('FRAME'),
    createRectangle: () => shell('RECTANGLE'),
  });
  out.emit = async (event) => { (listeners[event] || []).forEach((fn) => fn()); await settle(); };
  out.send = async (message) => { out.figma.ui.onmessage(message); await settle(); };
  out.last = (type) => out.posted.filter((m) => m.type === type).pop();
  vm.runInNewContext(code, { figma: out.figma, __html__: '<html></html>', console, setImmediate });
  return out;
}

test('dashboard scans, swaps, highlights, reports, teaches and reverts', async () => {
  const button = fx.makeInstance(fx.vanillaButton, { variant: { Type: 'Primary', State: 'Default', Size: 'Default' }, props: { 'Text#77:10': 'Add model' } });
  const legacy = fx.makeInstance(fx.legacyUnmapped);
  const tag = fx.makeInstance(fx.pragmaTag);
  const screen = fx.frame('Screen', [button, legacy, fx.makeInstance(fx.vanillaRule)]);
  const plugin = host({ command: 'open', children: [screen, tag] });
  await settle();

  assert.equal(plugin.last('scan-result').result.totals.buckets.swap, 1);

  await plugin.send({ type: 'swap-all' });
  assert.match(plugin.notices.pop(), /^1 changed/);
  assert.equal(button.children[0].characters, 'Add model');
  assert.equal(plugin.last('scan-result').result.totals.buckets.done, 2);

  await plugin.send({ type: 'highlight', on: true });
  assert.equal(plugin.page.children.filter((n) => n.name === 'Pragma coverage - Toggle visibility').length, 1);
  await plugin.send({ type: 'scan', scope: 'page' });
  assert.equal(plugin.last('scan-result').result.totals.all, 4, 'overlay layer is not scanned');

  await plugin.send({ type: 'report' });
  assert.match(plugin.last('export').text, /\| Rule \| 1 \| Needs contribution/);

  await plugin.send({ type: 'learn', sourceId: legacy.id, targetId: tag.id });
  const reviewGroup = plugin.last('scan-result').result.groups.find((g) => g.family === 'Old thing');
  assert.equal(reviewGroup.status, 'review');
  await plugin.send({ type: 'set-status', mappingId: reviewGroup.mappingId, status: 'ready' });
  assert.equal(plugin.last('scan-result').result.groups.find((g) => g.family === 'Old thing').status, 'ready');
  await plugin.send({ type: 'export-mapping' });
  assert.match(plugin.last('export').text, /"old-thing"/);

  await plugin.send({ type: 'revert-all' });
  assert.equal(button._main.parent, fx.vanillaButton);
  assert.equal(plugin.notices.filter((n) => n.startsWith('Error')).length, 0);
});

test('headless toggle swaps the selection, then reverts it', async () => {
  const button = fx.makeInstance(fx.vanillaButton, { props: { 'Text#77:10': 'Cancel' } });
  const screen = fx.frame('Screen', [button]);
  let plugin = host({ command: 'toggle', children: [screen], selection: [button] });
  await settle();
  assert.equal(plugin.closed, '1 changed, text sizes: apps');
  assert.equal(button._main.parent.name, 'Button');
  assert.notEqual(button._main.parent, fx.vanillaButton);

  plugin = host({ command: 'toggle', children: [screen], selection: [button] });
  await settle();
  assert.equal(plugin.closed, '1 changed');
  assert.equal(button._main.parent, fx.vanillaButton);
  assert.equal(button.children[0].characters, 'Cancel');
});

test('dashboard maps a same-name suggestion and switches text sizes', async () => {
  const search = fx.makeInstance(fx.unknownSearch);
  const body = fx.makeText(fx.vanillaParagraph, 'Body copy');
  const screen = fx.frame('Screen', [search, body]);
  const plugin = host({ command: 'open', children: [screen] });
  await settle();
  const group = plugin.last('scan-result').result.groups.find((g) => g.family === 'Search');
  assert.equal(group.status, 'unknown');
  assert.equal(group.suggestion.name, 'Search');
  assert.equal(plugin.last('scan-result').typographyMode, 'apps');

  await plugin.send({ type: 'map-suggestion', key: group.componentKey, family: group.family, componentType: group.componentType, target: group.suggestion });
  const mapped = plugin.last('scan-result').result.groups.find((g) => g.family === 'Search');
  assert.equal(mapped.status, 'review');
  assert.equal(mapped.mappingId, 'search', 'no clash with the bundled search-box id');

  await plugin.send({ type: 'swap-all' });
  assert.equal(screen.explicitVariableModes[fx.typographyCollection.id], '1:3');
  await plugin.send({ type: 'set-mode', mode: 'sites' });
  assert.equal(screen.explicitVariableModes[fx.typographyCollection.id], '1:2');
  assert.equal(plugin.last('scan-result').typographyMode, 'sites');
  assert.equal(plugin.notices.filter((n) => n.startsWith('Error')).length, 0);
});

test('Apply sets the text size mode on frames that already hold Pragma content', async () => {
  const screen = fx.frame('Screen', [fx.makeText(fx.pragmaHeading3, 'Compute')]);
  const plugin = host({ command: 'open', children: [screen] });
  await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(plugin.last('scan-result').modeInfo)), { contexts: 1, matching: 0, mode: 'apps' });
  await plugin.send({ type: 'apply-mode' });
  assert.equal(screen.explicitVariableModes[fx.typographyCollection.id], '1:3');
  assert.deepEqual(JSON.parse(JSON.stringify(plugin.last('scan-result').modeInfo)), { contexts: 1, matching: 1, mode: 'apps' });
});

test('spotlight highlights only the targeted component group on canvas', async () => {
  const button = fx.makeInstance(fx.vanillaButton);
  const rule = fx.makeInstance(fx.vanillaRule);
  const screen = fx.frame('Screen', [button, rule]);
  const plugin = host({ command: 'open', children: [screen] });
  await settle();

  await plugin.send({ type: 'spotlight', ids: [rule.id], family: 'Rule' });
  const overlay = plugin.page.children.find((n) => n.name === 'Pragma coverage - Toggle visibility');
  assert.ok(overlay, 'overlay created');
  assert.equal(overlay.children.length, 1, 'only spotlighted node gets a box');
  assert.equal(plugin.page.selection.length, 1);
  assert.equal(plugin.page.selection[0].id, rule.id);
  assert.equal(plugin.last('spotlight-state').family, 'Rule');
});

test('multi-frame scan separates strict Pragma compliance (donePct) from post-swap projection (readyPct)', async () => {
  const pragmaTagInst = fx.makeInstance(fx.pragmaTag);
  const swapOnlyFrame = fx.frame('Swap only screen', [fx.makeInstance(fx.vanillaButton)]);
  const pragmaFrame = fx.frame('Already Pragma screen', [pragmaTagInst, fx.makeInstance(fx.vanillaRule)]);
  const plugin = host({ command: 'open', children: [swapOnlyFrame, pragmaFrame] });
  await settle();

  const frames = plugin.last('scan-result').frames;
  assert.equal(frames.length, 2);
  // Strict compliance ranks Already Pragma (50% done) above Swap only (0% done, 100% after swaps)
  assert.equal(frames[0].name, 'Already Pragma screen');
  assert.equal(frames[0].donePct, 50);
  assert.equal(frames[0].readyPct, 50);
  assert.deepEqual(JSON.parse(JSON.stringify(frames[0].blockers)), ['Rule']);
  assert.equal(frames[1].name, 'Swap only screen');
  assert.equal(frames[1].donePct, 0);
  assert.equal(frames[1].readyPct, 100);

  await plugin.send({ type: 'scan-frame', id: pragmaFrame.id });
  assert.equal(plugin.last('scan-result').scope, 'selection');
  assert.equal(plugin.last('scan-result').result.totals.all, 2);
});

test('learnPair rejects self-mapping and legacy targets so Vanilla components cannot become Pragma', async () => {
  const b1 = fx.makeInstance(fx.vanillaButton);
  const b2 = fx.makeInstance(fx.vanillaButton);
  const rule = fx.makeInstance(fx.vanillaRule);
  const screen = fx.frame('Screen', [b1, b2, rule]);
  const plugin = host({ command: 'open', children: [screen] });
  await settle();

  await plugin.send({ type: 'learn', sourceId: b1.id, targetId: b2.id });
  assert.match(plugin.notices[plugin.notices.length - 1], /same component/i);

  await plugin.send({ type: 'learn', sourceId: b1.id, targetId: rule.id });
  assert.match(plugin.notices[plugin.notices.length - 1], /known legacy component/i);

  const ruleGroup = plugin.last('scan-result').result.groups.find((g) => g.family === 'Rule');
  assert.notEqual(ruleGroup.status, 'pragma', 'Vanilla Rule must never be reclassified as Pragma');
});

test('mergeMapping blocks learned-pragma overrides over bundled legacy keys and unclassify removes manual overrides', async () => {
  const wizardDef = fx.makeComponent({ name: 'Wizard step', key: 'wizard-step-key', remote: true });
  const wizard = fx.makeInstance(wizardDef);
  const rule = fx.makeInstance(fx.vanillaRule);
  const screen = fx.frame('Screen', [wizard, rule]);
  const plugin = host({ command: 'open', children: [screen] });
  await settle();

  // Simulate a poisoned file overlay where both Vanilla Rule and unknown Wizard step were marked learned-pragma
  plugin.figma.root.setSharedPluginData('pragma_migrate', 'mapping', JSON.stringify({
    libraries: { 'learned-pragma': { name: 'Taught in Figma', kind: 'pragma' } },
    components: {
      [fx.vanillaRule.key]: { library: 'learned-pragma', name: 'Rule', type: 'component' },
      'wizard-step-key': { library: 'learned-pragma', name: 'Wizard step', type: 'component' },
    },
    mappings: [],
  }));

  await plugin.send({ type: 'scan', scope: 'page' });
  const afterPoison = plugin.last('scan-result').result.groups;
  assert.notEqual(afterPoison.find((g) => g.family === 'Rule').status, 'pragma', 'bundled legacy Rule stays non-Pragma');
  assert.equal(afterPoison.find((g) => g.family === 'Wizard step').status, 'pragma', 'unknown Wizard step honors file override until unmarked');

  // Unmarking Wizard step restores it to unknown without wiping other overrides
  await plugin.send({ type: 'unclassify-library', key: 'wizard-step-key', family: 'Wizard step' });
  const afterUnmark = plugin.last('scan-result').result.groups;
  assert.equal(afterUnmark.find((g) => g.family === 'Wizard step').status, 'unknown');
});

test('clicking a new frame auto-refreshes the scan, while programmatic Select does not collapse scope', async () => {
  const btn = fx.makeInstance(fx.vanillaButton);
  const rule = fx.makeInstance(fx.vanillaRule);
  const frameA = fx.frame('Frame A', [btn, rule]);
  const frameB = fx.frame('Frame B', [fx.makeInstance(fx.pragmaTag)]);
  const plugin = host({ command: 'open', children: [frameA, frameB], selection: [] });
  await settle();

  // Starts in page scope (3 items across both frames)
  assert.equal(plugin.last('scan-result').scope, 'page');
  assert.equal(plugin.last('scan-result').result.totals.all, 3);

  // Clicking Frame A auto-switches to selection scope and scans Frame A (2 items)
  plugin.page.selection = [frameA];
  await plugin.emit('selectionchange');
  assert.equal(plugin.last('scan-result').scope, 'selection');
  assert.equal(plugin.last('scan-result').result.totals.all, 2);

  // Programmatic Select of a child component inside Frame A must NOT collapse the scan to 1 item
  await plugin.send({ type: 'select', ids: [rule.id] });
  await plugin.emit('selectionchange');
  assert.equal(plugin.last('scan-result').result.totals.all, 2);

  // Clicking Frame B auto-refreshes to Frame B (1 Pragma item)
  plugin.page.selection = [frameB];
  await plugin.emit('selectionchange');
  assert.equal(plugin.last('scan-result').result.totals.all, 1);
  assert.equal(plugin.last('scan-result').result.totals.percent.pragmaNow, 100);
});

test('stale file overrides targeting removed libraries (e.g. anbox-pragma) are ignored and pragma-apps wins suggestions', async () => {
  const sideNavDef = fx.makeComponent({ name: 'Side navigation', key: '4db75356ad05b269f0980eeeb3d7a4e1e50c323d', remote: true });
  const sidePanelDef = fx.makeComponent({ name: 'Side panel', key: '1111111111111111111111111111111111111111', remote: true });
  const screen = fx.frame('Screen', [fx.makeInstance(sideNavDef), fx.makeInstance(sidePanelDef)]);
  const plugin = host({ command: 'open', children: [screen] });
  await settle();

  plugin.figma.root.setSharedPluginData('pragma_migrate', 'mapping', JSON.stringify({
    libraries: { 'learned-legacy': { name: 'Taught in Figma', kind: 'legacy' } },
    components: {},
    mappings: [{
      id: 'side-navigation',
      source: { key: sideNavDef.key, type: 'component', name: 'Side navigation', library: 'learned-legacy' },
      status: 'review',
      targets: [{ key: 'cce31fba65ce991bdad532935aa6b901d37ac80c', type: 'set', name: 'Side navigation', library: 'anbox-pragma' }],
    }],
  }));

  await plugin.send({ type: 'scan', scope: 'page' });
  const groups = plugin.last('scan-result').result.groups;
  const navGroup = groups.find((g) => g.family === 'Side navigation');
  assert.equal(navGroup.status, 'unknown', 'stale anbox-pragma mapping dropped');
  assert.equal(navGroup.suggestion.library, 'pragma-apps', 'suggests pragma-apps Side navigation');
  const panelGroup = groups.find((g) => g.family === 'Side panel');
  assert.equal(panelGroup.suggestion.library, 'pragma-apps', 'suggests pragma-apps Side panel over pragma-assets icon');
});




