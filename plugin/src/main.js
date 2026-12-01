/* global figma, PragmaMigrate, BUNDLED_MAPPING, __html__ */
// Plugin main thread. The build prepends engine.js and BUNDLED_MAPPING.

var NS = PragmaMigrate.NAMESPACE;
var OVERLAY_NAME = 'Pragma coverage - Toggle visibility';
var BUCKET_COLORS = {
  done: '#0E8420',
  swap: '#2860C6',
  review: '#7B3FBF',
  contribute: '#F99B11',
  triage: '#C7162B',
};

var lastScan = null;
var lastScope = 'page';
var scanSeq = 0;
var programmaticSelectionKey = null;

function selectionKey(nodes) {
  return (nodes || []).map(function (n) { return n.id; }).sort().join(',');
}

function setSelectionSilently(nodes) {
  var filtered = (nodes || []).filter(function (node) { return 'visible' in node; });
  programmaticSelectionKey = selectionKey(filtered);
  figma.currentPage.selection = filtered;
}

// ------------------------------------------------------------ mapping state

function readOverlay() {
  var raw = figma.root.getSharedPluginData(NS, 'mapping');
  if (!raw) return { libraries: {}, components: {}, mappings: [] };
  try { return JSON.parse(raw); } catch (e) { return { libraries: {}, components: {}, mappings: [] }; }
}

function writeOverlay(overlay) {
  figma.root.setSharedPluginData(NS, 'mapping', JSON.stringify(overlay));
}

function currentMapping() {
  return PragmaMigrate.mergeMapping(BUNDLED_MAPPING, readOverlay());
}

function makeEngine() {
  return PragmaMigrate.createEngine({ figma: figma, mapping: currentMapping() });
}

// Typography mode (semantic-typography apps/sites) chosen for this file.
function typographyMode() {
  var saved = figma.root.getSharedPluginData(NS, 'typography_mode_setting');
  var collection = (BUNDLED_MAPPING.typography || {}).collection || {};
  return saved || collection.default || 'apps';
}

function swapOptions() {
  return { mode: typographyMode() };
}

function upsertOverlayEntry(entry, extra) {
  var overlay = readOverlay();
  overlay.mappings = (overlay.mappings || []).filter(function (m) { return m.id !== entry.id; }).concat([entry]);
  if (extra && extra.libraries) overlay.libraries = Object.assign({}, overlay.libraries, extra.libraries);
  if (extra && extra.components) overlay.components = Object.assign({}, overlay.components, extra.components);
  writeOverlay(overlay);
}

// ----------------------------------------------------------------- scoping

function isOverlay(node) {
  return node.name === OVERLAY_NAME && node.getSharedPluginData(NS, 'overlay') === '1';
}

function rootsFor(scope) {
  var selection = figma.currentPage.selection.filter(function (node) { return !isOverlay(node); });
  if (scope === 'selection') return selection;
  return figma.currentPage.children.filter(function (node) { return !isOverlay(node); });
}

async function nodesById(ids) {
  var nodes = [];
  for (var i = 0; i < ids.length; i++) {
    var node = await figma.getNodeByIdAsync(ids[i]);
    if (node) nodes.push(node);
  }
  return nodes;
}

// ---------------------------------------------------------------- overlay

function findOverlay() {
  return figma.currentPage.children.filter(isOverlay)[0] || null;
}

async function drawOverlay(result, includeDone, onlyIds) {
  var existing = findOverlay();
  if (existing) existing.remove();
  var filterIds = null;
  if (onlyIds && onlyIds.length) {
    filterIds = {};
    for (var f = 0; f < onlyIds.length; f++) filterIds[onlyIds[f]] = true;
  }
  var boxes = [];
  for (var i = 0; i < result.items.length; i++) {
    var item = result.items[i];
    if (filterIds && !filterIds[item.id]) continue;
    var bucket = PragmaMigrate.STATUS_META[item.status].bucket;
    if (!filterIds && bucket === 'done' && !includeDone) continue;
    var node = await figma.getNodeByIdAsync(item.id);
    var box = node && node.absoluteBoundingBox;
    if (box && box.width > 0 && box.height > 0) boxes.push({ box: box, item: item, bucket: bucket });
  }
  if (!boxes.length) return null;
  var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  boxes.forEach(function (b) {
    minX = Math.min(minX, b.box.x); minY = Math.min(minY, b.box.y);
    maxX = Math.max(maxX, b.box.x + b.box.width); maxY = Math.max(maxY, b.box.y + b.box.height);
  });
  var overlay = figma.createFrame();
  overlay.name = OVERLAY_NAME;
  overlay.setSharedPluginData(NS, 'overlay', '1');
  overlay.fills = [];
  overlay.clipsContent = false;
  overlay.x = minX;
  overlay.y = minY;
  overlay.resize(Math.max(1, maxX - minX), Math.max(1, maxY - minY));
  boxes.forEach(function (b) {
    var rect = figma.createRectangle();
    rect.name = b.item.family + ' - ' + PragmaMigrate.STATUS_META[b.item.status].label;
    rect.x = b.box.x - minX;
    rect.y = b.box.y - minY;
    rect.resize(Math.max(1, b.box.width), Math.max(1, b.box.height));
    var paint = figma.util.solidPaint(BUCKET_COLORS[b.bucket]);
    rect.fills = [Object.assign({}, paint, { opacity: 0.12 })];
    rect.strokes = [paint];
    rect.strokeWeight = 2;
    rect.strokeAlign = 'OUTSIDE';
    overlay.appendChild(rect);
  });
  overlay.locked = true;
  figma.currentPage.appendChild(overlay);
  return overlay;
}

// ------------------------------------------------------------------ scans

function publicResult(result) {
  return {
    totals: result.totals,
    groups: result.groups.map(function (group) {
      return Object.assign({}, group, { label: PragmaMigrate.STATUS_META[group.status].label });
    }),
  };
}

async function summarizeFrames(result, roots) {
  if (!roots || roots.length < 2) return [];
  var rootById = {};
  for (var r = 0; r < roots.length; r++) {
    rootById[roots[r].id] = {
      id: roots[r].id,
      name: roots[r].name || 'Untitled frame',
      kinds: {},
      doneKinds: {},
      readyKinds: {},
      blockers: {},
      totalInstances: 0,
    };
  }
  for (var i = 0; i < result.items.length; i++) {
    var item = result.items[i];
    var node = await figma.getNodeByIdAsync(item.id);
    var cur = node;
    var owner = null;
    while (cur) {
      if (rootById[cur.id]) { owner = rootById[cur.id]; break; }
      cur = cur.parent;
    }
    if (!owner) continue;
    var bucket = PragmaMigrate.STATUS_META[item.status].bucket;
    var kindKey = item.kind + ':' + item.family;
    owner.kinds[kindKey] = true;
    owner.totalInstances += 1;
    if (bucket === 'done') {
      owner.doneKinds[kindKey] = true;
      owner.readyKinds[kindKey] = true;
    } else if (bucket === 'swap') {
      owner.readyKinds[kindKey] = true;
    } else if (bucket === 'contribute' || bucket === 'triage') {
      owner.blockers[item.family] = true;
    }
  }
  var frames = [];
  for (var j = 0; j < roots.length; j++) {
    var f = rootById[roots[j].id];
    var totalKinds = Object.keys(f.kinds).length;
    if (!totalKinds) continue;
    var doneKinds = Object.keys(f.doneKinds).length;
    var readyKinds = Object.keys(f.readyKinds).length;
    frames.push({
      id: f.id,
      name: f.name,
      totalKinds: totalKinds,
      doneKinds: doneKinds,
      donePct: Math.round((doneKinds / totalKinds) * 100),
      readyKinds: readyKinds,
      readyPct: Math.round((readyKinds / totalKinds) * 100),
      totalInstances: f.totalInstances,
      blockers: Object.keys(f.blockers).sort(),
    });
  }
  frames.sort(function (a, b) {
    return b.donePct - a.donePct || b.readyPct - a.readyPct || a.blockers.length - b.blockers.length || a.name.localeCompare(b.name);
  });
  return frames;
}

async function runScan(scope) {
  lastScope = scope || lastScope;
  var seq = ++scanSeq;
  var roots = rootsFor(lastScope);
  var engine = makeEngine();
  var scanned = await engine.scan(roots);
  if (seq !== scanSeq) return scanned;
  lastScan = scanned;
  var modeInfo = await engine.modeStatus(await engine.contextsFor(lastScan.items), typographyMode());
  if (seq !== scanSeq) return lastScan;
  var frames = await summarizeFrames(lastScan, roots);
  if (seq !== scanSeq) return lastScan;
  figma.ui.postMessage({
    type: 'scan-result',
    scope: lastScope,
    empty: !roots.length,
    result: publicResult(lastScan),
    frames: frames,
    overlay: !!findOverlay(),
    typographyMode: typographyMode(),
    modeInfo: modeInfo,
  });
  return lastScan;
}

async function describeSelection() {
  var selection = figma.currentPage.selection;
  var engine = makeEngine();
  var candidates = selection.filter(function (node) { return node.type === 'INSTANCE' || node.type === 'TEXT'; }).slice(0, 2);
  var described = [];
  for (var i = 0; i < candidates.length; i++) {
    var isText = candidates[i].type === 'TEXT';
    var item = isText ? await engine.classifyText(candidates[i]) : await engine.classify(candidates[i]);
    var entry = null;
    if (item.mappingId) {
      entry = isText ? engine.index.styleByKey[item.key] : engine.index.byKey[item.key];
    }
    described.push({
      id: item.id,
      kind: item.kind,
      family: item.family,
      variant: item.variant,
      status: item.status,
      label: PragmaMigrate.STATUS_META[item.status].label,
      target: item.target || null,
      migrated: item.migrated,
      guidance: entry ? entry.guidance || null : null,
      contribution: item.contribution || (entry && entry.contribution) || null,
    });
  }
  figma.ui.postMessage({ type: 'selection', count: selection.length, instances: described });
}

// ---------------------------------------------------------------- actions

function summarizeResults(results) {
  var done = results.filter(function (r) { return !r.skipped && !r.error; }).length;
  var errors = results.filter(function (r) { return r.error; });
  var text = done + ' changed';
  if (results.mode && results.mode.mode) text += ', text sizes: ' + results.mode.mode;
  if (results.mode && results.mode.error) text += ' (' + results.mode.error + ')';
  if (errors.length) text += ', ' + errors.length + ' failed (' + errors[0].error + ')';
  return text;
}

async function toggleNodes(nodes) {
  var engine = makeEngine();
  var leaves = nodes.filter(function (node) { return node.type === 'INSTANCE' || node.type === 'TEXT'; });
  if (leaves.length === nodes.length) {
    var migrated = leaves.filter(function (node) { return engine.readOrigin(node); });
    var fresh = leaves.filter(function (node) { return !engine.readOrigin(node); });
    var results = [];
    if (migrated.length) results = results.concat(await engine.applyAll(migrated, 'revert'));
    if (fresh.length) {
      var swapped = await engine.applyAll(fresh, 'swap', null, swapOptions());
      results = results.concat(swapped);
      results.mode = swapped.mode;
    }
    return results;
  }
  // Containers: revert if anything inside was migrated, otherwise swap ready items.
  var anyMigrated = false;
  var stack = nodes.slice();
  while (stack.length && !anyMigrated) {
    var node = stack.pop();
    if ((node.type === 'INSTANCE' || node.type === 'TEXT') && engine.readOrigin(node)) anyMigrated = true;
    else if (node.children && node.type !== 'INSTANCE') stack = stack.concat(node.children);
  }
  return anyMigrated
    ? engine.applyAll(nodes, 'revert')
    : engine.applyAll(nodes, 'swap', function (item) { return item.status === 'ready'; }, swapOptions());
}

async function learnPair(sourceId, targetId) {
  var nodes = await nodesById([sourceId, targetId]);
  if (nodes.length !== 2) throw new Error('Select one legacy instance and one Pragma instance.');
  var engine = makeEngine();
  var source = await engine.mainOf(nodes[0]);
  var target = await engine.mainOf(nodes[1]);
  if (!source || !target) throw new Error('Both layers must be component instances.');
  if (source.key === target.key) {
    throw new Error('Both layers are the same component ("' + source.name + '"). Select one legacy instance and one Pragma instance.');
  }
  var sourceItem = await engine.classify(nodes[0]);
  var targetItem = await engine.classify(nodes[1]);
  var existing = engine.index.byKey[source.key] || null;
  var extra = { libraries: {}, components: {} };
  var sourceLibrary = sourceItem.library;
  var targetLibrary = targetItem.library;
  if (targetLibrary && engine.index.libraryKind(targetLibrary) === 'legacy') {
    throw new Error('"' + target.name + '" is a known legacy component (' + targetLibrary + '). Flip the pair or pick a Pragma component as target.');
  }
  if (!sourceLibrary) {
    sourceLibrary = 'learned-legacy';
    extra.libraries[sourceLibrary] = { name: 'Taught in Figma (verify library)', kind: 'legacy' };
  }
  if (!targetLibrary || engine.index.libraryKind(targetLibrary) !== 'pragma') {
    targetLibrary = 'learned-pragma';
    extra.libraries[targetLibrary] = { name: 'Taught in Figma (verify Pragma library)', kind: 'pragma' };
  }
  extra.components[target.key] = { library: targetLibrary, name: target.name, type: target.type };
  var entry = PragmaMigrate.learnEntry(existing, {
    source: { key: source.key, type: source.type, name: source.name, library: sourceLibrary, variants: sourceItem.variants },
    target: { key: target.key, type: target.type, name: target.name, library: targetLibrary, variants: targetItem.variants },
  });
  entry.learnedAt = new Date().toISOString();
  upsertOverlayEntry(entry, extra);
  return entry;
}

function setEntryStatus(mappingId, status, note) {
  var merged = currentMapping();
  var entry = (merged.mappings || []).filter(function (m) { return m.id === mappingId; })[0];
  // Name-rule entries (icons, logos) are synthetic until a designer decides.
  if (!entry && lastScan) {
    var group = lastScan.groups.filter(function (g) { return g.mappingId === mappingId && g.ruleEntry; })[0];
    entry = group ? group.ruleEntry : null;
  }
  if (!entry) throw new Error('Unknown mapping ' + mappingId);
  var copy = JSON.parse(JSON.stringify(entry));
  copy.status = status;
  if (status === 'contribution') {
    copy.contribution = { reason: 'designer-decision', note: note || 'Marked in Figma', next: note || 'Propose a Pragma contribution' };
  }
  upsertOverlayEntry(copy);
}

// Same-name suggestion accepted: record a review mapping in the file.
function mapSuggestion(message) {
  var merged = PragmaMigrate.indexMapping(currentMapping());
  var known = merged.catalog[message.key];
  var extra = { libraries: {}, components: {} };
  var library = known ? known.library : 'learned-legacy';
  if (!known) extra.libraries[library] = { name: 'Taught in Figma (verify library)', kind: 'legacy' };
  var id = PragmaMigrate.slug(message.family);
  var clash = (currentMapping().mappings || []).some(function (m) { return m.id === id && m.source.key !== message.key; });
  if (clash) id += '-' + message.key.slice(0, 6);
  upsertOverlayEntry({
    id: id,
    source: { key: message.key, type: message.componentType || 'component', name: message.family, library: library },
    status: 'review',
    block: null,
    guidance: 'Mapped by name in Figma; verify with the pragma-migrate skill before approving.',
    targets: [{ key: message.target.key, type: message.target.type, name: message.target.name, library: message.target.library }],
  }, extra);
}

// Apply the chosen typography mode to every frame holding Pragma content.
async function applyModeToPragmaFrames(roots, mode) {
  var engine = makeEngine();
  var contexts = await engine.contextsFor((await engine.scan(roots)).items);
  return contexts.length ? engine.setTypographyMode(contexts, mode) : null;
}

function classifyUnknown(key, family, kind) {
  var bundledIndex = PragmaMigrate.indexMapping(BUNDLED_MAPPING);
  var bundled = bundledIndex.catalog[key];
  var bundledKind = bundled ? bundledIndex.libraryKind(bundled.library) : null;
  if (kind === 'pragma' && (bundledKind === 'legacy' || bundledKind === 'contribution')) {
    throw new Error('"' + family + '" is a known ' + bundledKind + ' component (' + bundled.library + ') and cannot be marked as Pragma.');
  }
  var overlay = readOverlay();
  var libraryId = kind === 'pragma' ? 'learned-pragma' : 'learned-legacy';
  overlay.libraries = overlay.libraries || {};
  overlay.libraries[libraryId] = { name: kind === 'pragma' ? 'Taught in Figma (verify Pragma library)' : 'Taught in Figma (verify library)', kind: kind };
  overlay.components = overlay.components || {};
  overlay.components[key] = { library: libraryId, name: family, type: 'component' };
  writeOverlay(overlay);
}

function unclassifyUnknown(key) {
  var overlay = readOverlay();
  if (overlay.components && overlay.components[key]) {
    delete overlay.components[key];
  }
  overlay.mappings = (overlay.mappings || []).filter(function (m) {
    var srcKey = m && m.source && m.source.key;
    var targets = (m && m.targets) || [];
    if (srcKey === key && targets.every(function (t) { return t && t.key === key; })) return false;
    return true;
  });
  writeOverlay(overlay);
}

// ---------------------------------------------------------------- headless

async function headless(command) {
  var selection = figma.currentPage.selection;
  if (command === 'highlight') {
    var existing = findOverlay();
    if (existing) {
      existing.remove();
      figma.closePlugin('Coverage highlight removed');
      return;
    }
    var result = await makeEngine().scan(rootsFor(selection.length ? 'selection' : 'page'));
    await drawOverlay(result, true);
    figma.closePlugin('Coverage: ' + result.totals.percent.pragmaNow + '% Pragma now, ' + result.totals.percent.pragmaAfterSwap + '% after swaps');
    return;
  }
  if (!selection.length) {
    figma.closePlugin('Select layers first');
    return;
  }
  var engine = makeEngine();
  var results;
  if (command === 'toggle') results = await toggleNodes(selection);
  else if (command === 'swap') results = await engine.applyAll(selection, 'swap', function (item) { return item.status === 'ready' || item.status === 'review'; }, swapOptions());
  else results = await engine.applyAll(selection, 'revert');
  figma.closePlugin(results.length ? summarizeResults(results) : 'Nothing to change in the selection');
}

// --------------------------------------------------------------- messages

async function handle(message) {
  var engine;
  switch (message.type) {
    case 'scan':
      await runScan(message.scope);
      return;
    case 'select': {
      var nodes = await nodesById(message.ids);
      setSelectionSilently(nodes);
      if (nodes.length) figma.viewport.scrollAndZoomIntoView(nodes);
      return;
    }
    case 'spotlight': {
      var spotNodes = await nodesById(message.ids || []);
      setSelectionSilently(spotNodes);
      if (spotNodes.length) figma.viewport.scrollAndZoomIntoView(spotNodes);
      var spotScan = lastScan || (await runScan(lastScope));
      await drawOverlay(spotScan, true, message.ids || []);
      figma.ui.postMessage({ type: 'spotlight-state', overlay: !!findOverlay(), family: message.family || '' });
      return;
    }
    case 'scan-frame': {
      var frameNodes = await nodesById([message.id]);
      if (frameNodes.length) {
        setSelectionSilently(frameNodes);
        figma.viewport.scrollAndZoomIntoView(frameNodes);
        await runScan('selection');
        await describeSelection();
      }
      return;
    }
    case 'swap-ids':
    case 'revert-ids': {
      engine = makeEngine();
      var targets = await nodesById(message.ids);
      var results = message.type === 'swap-ids'
        ? await engine.applyAll(targets, 'swap', null, swapOptions())
        : await engine.applyAll(targets, 'revert');
      notify(summarizeResults(results));
      break;
    }
    case 'toggle-selection':
      notify(summarizeResults(await toggleNodes(figma.currentPage.selection)));
      break;
    case 'swap-all': {
      engine = makeEngine();
      var allowed = message.includeReview ? ['ready', 'review'] : ['ready'];
      var swapped = await engine.applyAll(rootsFor(lastScope), 'swap', function (item) { return allowed.indexOf(item.status) !== -1; }, swapOptions());
      await applyModeToPragmaFrames(rootsFor(lastScope), typographyMode());
      notify(summarizeResults(swapped));
      break;
    }
    case 'revert-all':
      notify(summarizeResults(await makeEngine().applyAll(rootsFor(lastScope), 'revert')));
      break;
    case 'highlight': {
      var overlay = findOverlay();
      if (overlay) overlay.remove();
      if (message.on) {
        var scanned = lastScan || (await runScan(lastScope));
        await drawOverlay(scanned, message.includeDone !== false);
      }
      break;
    }
    case 'learn': {
      var entry = await learnPair(message.sourceId, message.targetId);
      notify('Mapping "' + entry.id + '" saved for review (' + entry.targets[0].examples.length + ' example(s))');
      break;
    }
    case 'set-status':
      setEntryStatus(message.mappingId, message.status, message.note);
      notify('Mapping "' + message.mappingId + '" set to ' + message.status);
      break;
    case 'classify-library':
      classifyUnknown(message.key, message.family, message.kind);
      notify(message.family + ' recorded as ' + message.kind);
      break;
    case 'unclassify-library':
      unclassifyUnknown(message.key);
      notify(message.family + ' file override removed');
      break;
    case 'map-suggestion':
      mapSuggestion(message);
      notify(message.family + ' mapped to Pragma ' + message.target.name + ' for review');
      break;
    case 'set-mode':
    case 'apply-mode': {
      if (message.mode) figma.root.setSharedPluginData(NS, 'typography_mode_setting', message.mode);
      var modeResult = await applyModeToPragmaFrames(rootsFor(lastScope), typographyMode());
      notify('Text sizes: ' + typographyMode() + (modeResult && modeResult.changed ? ' (' + modeResult.changed + ' frame(s) updated)' : ''));
      break;
    }
    case 'report':
      if (!lastScan) await runScan(lastScope);
      figma.ui.postMessage({ type: 'export', title: 'Gap report (Markdown)', text: PragmaMigrate.reportMarkdown(lastScan, figma.root.name + ' / ' + figma.currentPage.name) });
      return;
    case 'export-mapping':
      figma.ui.postMessage({ type: 'export', title: 'File mapping overrides (JSON) - merge into mapping/vanilla-to-pragma.json', text: JSON.stringify(readOverlay(), null, 2) });
      return;
    case 'export-scan':
      if (!lastScan) await runScan(lastScope);
      figma.ui.postMessage({ type: 'export', title: 'Scan (JSON) for agents', text: JSON.stringify({ file: figma.root.name, page: figma.currentPage.name, scope: lastScope, totals: lastScan.totals, groups: lastScan.groups }, null, 2) });
      return;
    case 'reset-overrides':
      writeOverlay({ libraries: {}, components: {}, mappings: [] });
      notify('File mapping overrides cleared');
      break;
    case 'resize':
      figma.ui.resize(message.width, message.height);
      return;
    default:
      return;
  }
  await runScan(lastScope);
  await describeSelection();
}

function notify(text) {
  figma.notify(text, { timeout: 2500 });
  figma.ui.postMessage({ type: 'notice', text: text });
}

// ------------------------------------------------------------------ start

if (figma.command && figma.command !== 'open') {
  headless(figma.command).catch(function (error) {
    figma.closePlugin('Pragma Migrate: ' + (error.message || error));
  });
} else {
  figma.showUI(__html__, { width: 400, height: 680, themeColors: true });
  figma.ui.onmessage = function (message) {
    handle(message).catch(function (error) {
      notify('Error: ' + (error.message || error));
    });
  };
  figma.on('selectionchange', function () {
    var sel = figma.currentPage.selection.filter(function (node) { return !isOverlay(node); });
    var key = selectionKey(sel);
    if (programmaticSelectionKey !== null && key === programmaticSelectionKey) {
      programmaticSelectionKey = null;
      describeSelection().catch(function () {});
      return;
    }
    programmaticSelectionKey = null;
    var clickedContainer = sel.length > 0 && sel.every(function (node) {
      return node.type === 'FRAME' || node.type === 'SECTION' || node.type === 'COMPONENT' || node.type === 'COMPONENT_SET';
    });
    if (lastScope === 'selection' || clickedContainer) {
      var hadOverlay = !!findOverlay();
      runScan('selection')
        .then(function (scanned) {
          if (hadOverlay) return drawOverlay(scanned, true);
        })
        .then(describeSelection)
        .catch(function () {});
    } else {
      describeSelection().catch(function () {});
    }
  });
  figma.on('currentpagechange', function () {
    lastScan = null;
    runScan(lastScope).catch(function () {});
  });
  runScan(figma.currentPage.selection.length ? 'selection' : 'page')
    .then(describeSelection)
    .catch(function (error) { notify('Error: ' + (error.message || error)); });
}
