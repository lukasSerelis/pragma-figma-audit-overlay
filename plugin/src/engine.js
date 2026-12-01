/*
 * Pragma Migrate engine.
 * Runtime-agnostic: used by the Figma plugin, by agents through use_figma,
 * and by Node tests with a mock `figma` object. Avoids optional chaining and
 * nullish coalescing so it runs in every Figma sandbox.
 */
var PragmaMigrate = (function () {
  'use strict';

  var NAMESPACE = 'pragma_migrate';
  var ORIGIN_KEY = 'origin';

  var STATUS = {
    PRAGMA: 'pragma',
    READY: 'ready',
    REVIEW: 'review',
    CONTRIBUTION: 'contribution',
    UNMAPPED: 'unmapped',
    UNKNOWN: 'unknown',
    LOCAL: 'local',
    DETACHED: 'detached',
    UNSTYLED: 'unstyled',
  };

  // Each status rolls up into one coverage bucket.
  var STATUS_META = {
    pragma: { bucket: 'done', label: 'Already Pragma' },
    ready: { bucket: 'swap', label: 'Ready to swap' },
    review: { bucket: 'review', label: 'Swap needs review' },
    contribution: { bucket: 'contribute', label: 'Needs contribution' },
    unmapped: { bucket: 'triage', label: 'Legacy, no decision yet' },
    unknown: { bucket: 'triage', label: 'Unclassified library' },
    local: { bucket: 'triage', label: 'Local component or style' },
    detached: { bucket: 'triage', label: 'Detached copy' },
    unstyled: { bucket: 'triage', label: 'Text without a style' },
  };
  var BUCKETS = ['done', 'swap', 'review', 'contribute', 'triage'];
  var KINDS = ['component', 'text'];
  var MODE_KEY = 'typography_mode';

  // "↳ Show Key #2093:5" -> "show key"
  function norm(name) {
    return String(name || '')
      .replace(/#[^#]*$/, '')
      .replace(/^[\s\u21b3]+/, '')
      .trim()
      .toLowerCase();
  }

  function lower(value) {
    return String(value).trim().toLowerCase();
  }

  function findValue(props, name) {
    var wanted = norm(name);
    var keys = Object.keys(props || {});
    for (var i = 0; i < keys.length; i++) {
      if (norm(keys[i]) === wanted) return props[keys[i]];
    }
    return undefined;
  }

  // ---------------------------------------------------------------- mapping

  function indexMapping(mapping) {
    var libraries = (mapping && mapping.libraries) || {};
    var entries = (mapping && mapping.mappings) || [];
    var byKey = {};
    var catalog = {};
    var detachedNames = {};

    function register(key, info) {
      if (key && !catalog[key]) catalog[key] = info;
    }

    Object.keys((mapping && mapping.components) || {}).forEach(function (key) {
      register(key, mapping.components[key]);
    });
    entries.forEach(function (entry) {
      var source = entry.source || {};
      [source.key].concat(source.aliases || []).forEach(function (key) {
        if (!key) return;
        byKey[key] = entry;
        register(key, { library: source.library, name: source.name, type: source.type });
      });
      (entry.targets || []).forEach(function (target) {
        register(target.key, { library: target.library, name: target.name, type: target.type });
      });
      if (source.name && entry.detached !== false) detachedNames[source.name] = entry;
    });

    var typography = (mapping && mapping.typography) || {};
    var styleByKey = {};
    var pragmaStyles = {};
    (typography.styles || []).forEach(function (entry) {
      var source = entry.source || {};
      [source.key].concat(source.aliases || []).forEach(function (key) {
        if (key) styleByKey[key] = entry;
      });
      if (entry.target && entry.target.key) pragmaStyles[entry.target.key] = entry.target;
    });

    return {
      libraries: libraries,
      byKey: byKey,
      catalog: catalog,
      detachedNames: detachedNames,
      typography: typography,
      styleByKey: styleByKey,
      pragmaStyles: pragmaStyles,
      pragmaByName: pragmaNameIndex(catalog, libraries, (mapping && mapping.nameRules) || []),
      pragmaNamesByLibrary: namesByLibrary(catalog, libraries),
      nameRules: (mapping && mapping.nameRules) || [],
      libraryKind: function (libraryId) {
        var lib = libraries[libraryId];
        return lib ? lib.kind : null;
      },
    };
  }

  function namesByLibrary(catalog, libraries) {
    var out = {};
    Object.keys(catalog).forEach(function (key) {
      var info = catalog[key];
      var lib = libraries[info.library];
      if (!lib || lib.kind !== 'pragma' || !info.name) return;
      var names = out[info.library] || (out[info.library] = {});
      var name = nameKey(info.name);
      if (!names[name]) names[name] = { key: key, name: info.name, type: info.type, library: info.library };
    });
    return out;
  }

  // Pragma components by normalised name, used to suggest a same-name target
  // for unmapped legacy components. Priority: global UI blocks > shared apps
  // UI blocks > product-tier libraries > asset libraries (icons, logos).
  function pragmaNameIndex(catalog, libraries, nameRules) {
    var assetLibraries = {};
    nameRules.forEach(function (rule) { assetLibraries[rule.targetLibrary] = true; });
    var rank = function (candidate) {
      if (assetLibraries[candidate.library]) return 0;
      if (candidate.tier === 'global') return 3;
      if (candidate.tier === 'apps') return 2;
      return 1;
    };
    var out = {};
    Object.keys(catalog).forEach(function (key) {
      var info = catalog[key];
      var lib = libraries[info.library];
      if (!lib || lib.kind !== 'pragma' || !info.name) return;
      var name = nameKey(info.name);
      var candidate = { key: key, name: info.name, type: info.type, library: info.library, tier: lib.tier || null, global: lib.tier === 'global' };
      if (!out[name] || rank(candidate) > rank(out[name])) out[name] = candidate;
    });
    return out;
  }

  // "Side navigation item " -> "sidenavigationitem". Plurals stay distinct
  // because Tab and Tabs are different components.
  function nameKey(name) {
    return String(name).toLowerCase().replace(/[^a-z0-9]/g, '');
  }

  function mergeById(baseList, overlayList) {
    var byId = {};
    var order = [];
    (baseList || []).concat(overlayList || []).forEach(function (entry) {
      if (!byId[entry.id]) order.push(entry.id);
      byId[entry.id] = entry;
    });
    return order.map(function (id) { return byId[id]; });
  }

  // Overlay entries replace base entries with the same id, except a file-level
  // `learned-pragma` override can never overwrite a bundled legacy/contribution
  // component (in base.components or base.mappings sources), and self-referencing
  // mappings (source.key === target.key) are dropped.
  function mergeMapping(base, overlay) {
    if (!overlay) return base;
    var baseLibs = base.libraries || {};
    var baseComps = base.components || {};
    var protectedKeys = {};
    Object.keys(baseComps).forEach(function (key) {
      var info = baseComps[key];
      var kind = info && baseLibs[info.library] ? baseLibs[info.library].kind : null;
      if (kind === 'legacy' || kind === 'contribution') protectedKeys[key] = true;
    });
    (base.mappings || []).forEach(function (entry) {
      var src = entry && entry.source;
      if (!src) return;
      var kind = baseLibs[src.library] ? baseLibs[src.library].kind : null;
      if (kind === 'legacy' || kind === 'contribution') {
        [src.key].concat(src.aliases || []).forEach(function (k) { if (k) protectedKeys[k] = true; });
      }
    });
    var mergedLibs = Object.assign({}, baseLibs, overlay.libraries);
    var safeOverlayComps = {};
    Object.keys(overlay.components || {}).forEach(function (key) {
      var ov = overlay.components[key];
      if (!ov || !mergedLibs[ov.library]) return;
      if (ov.library === 'learned-pragma' && protectedKeys[key]) return;
      safeOverlayComps[key] = ov;
    });
    var safeOverlayMappings = (overlay.mappings || []).filter(function (entry) {
      var srcKey = entry && entry.source && entry.source.key;
      var targets = (entry && entry.targets) || [];
      if (srcKey && targets.length && targets.every(function (t) { return t && t.key === srcKey; })) return false;
      if (targets.length && targets.some(function (t) {
        var lib = t && mergedLibs[t.library];
        return !lib || lib.kind !== 'pragma';
      })) return false;
      return true;
    });
    var baseTypography = base.typography || {};
    var overlayTypography = overlay.typography || {};
    return {
      version: base.version,
      libraries: mergedLibs,
      nameRules: overlay.nameRules || base.nameRules,
      components: Object.assign({}, baseComps, safeOverlayComps),
      mappings: mergeById(base.mappings, safeOverlayMappings),
      typography: {
        collection: overlayTypography.collection || baseTypography.collection,
        styles: mergeById(baseTypography.styles, overlayTypography.styles),
      },
    };
  }

  function matchesWhen(when, variantProps) {
    if (!when) return true;
    return Object.keys(when).every(function (prop) {
      var actual = findValue(variantProps, prop);
      if (actual === undefined) return false;
      var options = Array.isArray(when[prop]) ? when[prop] : [when[prop]];
      return options.some(function (option) { return lower(option) === lower(actual); });
    });
  }

  function pickTarget(entry, variantProps) {
    var targets = (entry && entry.targets) || [];
    for (var i = 0; i < targets.length; i++) {
      if (matchesWhen(targets[i].when, variantProps)) return targets[i];
    }
    return null;
  }

  // Resolve target variant values from the source's current values.
  // options: { targetProp: [allowed values] }. Unmapped props keep defaults.
  function resolveVariantProps(target, sourceProps, options, defaults) {
    var desired = Object.assign({}, defaults || {});
    var explicit = target.variants || {};
    Object.keys(options || {}).forEach(function (targetProp) {
      var spec = findValue(explicit, targetProp);
      var value;
      if (spec && spec.value !== undefined) {
        value = spec.value;
      } else if (spec && spec.from) {
        var sourceValue = findValue(sourceProps, spec.from);
        if (sourceValue !== undefined) {
          var mapped = spec.values ? findValue(spec.values, sourceValue) : undefined;
          value = mapped !== undefined ? mapped : sourceValue;
        }
      } else {
        value = findValue(sourceProps, targetProp);
      }
      if (value === undefined) return;
      var allowed = options[targetProp] || [];
      for (var i = 0; i < allowed.length; i++) {
        if (lower(allowed[i]) === lower(value)) {
          desired[targetProp] = allowed[i];
          return;
        }
      }
    });
    return desired;
  }

  function bestVariant(components, desired) {
    var best = null;
    var bestScore = -1;
    components.forEach(function (component) {
      var vp = component.variantProperties || {};
      var score = 0;
      Object.keys(desired).forEach(function (prop) {
        if (vp[prop] !== undefined && lower(vp[prop]) === lower(desired[prop])) score++;
      });
      if (score > bestScore) {
        best = component;
        bestScore = score;
      }
    });
    return best;
  }

  // ----------------------------------------------------------- node helpers

  function isVisible(node) {
    var current = node;
    while (current && current.type !== 'PAGE' && current.type !== 'DOCUMENT') {
      if (current.visible === false) return false;
      current = current.parent;
    }
    return true;
  }

  function variantValues(instance) {
    var props = instance.componentProperties || {};
    var out = {};
    Object.keys(props).forEach(function (key) {
      if (props[key].type === 'VARIANT') out[key] = props[key].value;
    });
    if (!Object.keys(out).length && instance.variantProperties) {
      return Object.assign({}, instance.variantProperties);
    }
    return out;
  }

  function nonVariantValues(instance) {
    var props = instance.componentProperties || {};
    var out = {};
    Object.keys(props).forEach(function (key) {
      var type = props[key].type;
      if (type === 'TEXT' || type === 'BOOLEAN') out[key] = { type: type, value: props[key].value };
    });
    return out;
  }

  // Visible text layers in document order.
  function textLayers(root) {
    var out = [];
    var stack = [root];
    while (stack.length) {
      var node = stack.pop();
      if (node !== root && node.visible === false) continue;
      if (node.type === 'TEXT') out.push(node);
      if (node.children) {
        for (var i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]);
      }
    }
    return out;
  }

  // True when the text is driven by one of the instance's own TEXT properties.
  // Text bound to a nested instance's property is edited directly instead.
  function boundToOwnProp(instance, text) {
    var refs = text.componentPropertyReferences;
    return !!(refs && refs.characters && (instance.componentProperties || {})[refs.characters]);
  }

  function swappable(item) {
    return item.status === STATUS.PRAGMA || item.status === STATUS.READY || item.status === STATUS.REVIEW;
  }

  function readOrigin(node) {
    if (!node.getSharedPluginData) return null;
    var raw = node.getSharedPluginData(NAMESPACE, ORIGIN_KEY);
    if (!raw) return null;
    try { return JSON.parse(raw); } catch (e) { return null; }
  }

  function writeOrigin(node, value) {
    node.setSharedPluginData(NAMESPACE, ORIGIN_KEY, value ? JSON.stringify(value) : '');
  }

  // ----------------------------------------------------------------- engine

  function createEngine(options) {
    var figma = options.figma;
    var index = indexMapping(options.mapping);
    var mainCache = {};
    var importCache = {};

    async function mainOf(instance) {
      var main = await instance.getMainComponentAsync();
      if (!main) return null;
      if (mainCache[main.id]) return mainCache[main.id];
      var set = main.parent && main.parent.type === 'COMPONENT_SET' ? main.parent : null;
      var info = {
        main: main,
        key: set ? set.key : main.key,
        type: set ? 'set' : 'component',
        name: set ? set.name : main.name,
        remote: !!main.remote,
      };
      mainCache[main.id] = info;
      return info;
    }

    async function classify(instance) {
      var info = await mainOf(instance);
      var variants = variantValues(instance);
      var item = {
        id: instance.id,
        kind: 'component',
        name: instance.name,
        key: info ? info.key : null,
        type: info ? info.type : null,
        family: info ? info.name : instance.name,
        variant: info ? info.main.name : null,
        variants: variants,
        status: STATUS.UNKNOWN,
        library: null,
        migrated: !!readOrigin(instance),
      };
      if (!info) return item;

      var known = index.catalog[info.key];
      if (known) item.library = known.library;
      var kind = known ? index.libraryKind(known.library) : null;
      if (kind === 'pragma') {
        item.status = STATUS.PRAGMA;
        return item;
      }
      if (kind === 'contribution') {
        var lib = index.libraries[known.library] || {};
        item.status = STATUS.CONTRIBUTION;
        item.contribution = { reason: 'contribution-in-progress', note: 'From ' + (lib.name || known.library) };
        return item;
      }

      var entry = index.byKey[info.key] || ruleEntry(instance, info, known);
      if (entry) {
        item.mappingId = entry.id;
        item.block = entry.block || null;
        if (entry.rule) item.ruleEntry = entry;
        if (entry.status === 'contribution') {
          item.status = STATUS.CONTRIBUTION;
          item.contribution = entry.contribution || null;
          return item;
        }
        var target = pickTarget(entry, variants);
        if (!target) {
          item.status = STATUS.CONTRIBUTION;
          item.contribution = { reason: 'variant-unmapped', note: 'No target covers ' + JSON.stringify(variants) };
          return item;
        }
        item.target = { key: target.key, name: target.name, library: target.library, block: target.block || entry.block || null };
        item.status = (target.status || entry.status) === 'ready' ? STATUS.READY : STATUS.REVIEW;
        return item;
      }
      if (kind === 'legacy') item.status = STATUS.UNMAPPED;
      else if (!info.remote) item.status = STATUS.LOCAL;
      var suggestion = index.pragmaByName[nameKey(info.name)];
      if (suggestion && suggestion.key !== info.key) item.suggestion = suggestion;
      return item;
    }

    // Same-name rules (icons, logos): a legacy or unclassified component whose
    // name matches a component in the rule's Pragma library maps to it. The
    // synthetic entry is memoised so swap and revert use it like any entry.
    function ruleEntry(instance, info, known) {
      if (!info.remote && !known) return null;
      for (var i = 0; i < index.nameRules.length; i++) {
        var rule = index.nameRules[i];
        var names = index.pragmaNamesByLibrary[rule.targetLibrary];
        var target = names && names[nameKey(info.name)];
        if (!target || target.key === info.key) continue;
        if (rule.maxSize && (instance.width > rule.maxSize || instance.height > rule.maxSize)) continue;
        if (rule.square && Math.abs(instance.width - instance.height) > Math.max(2, 0.15 * Math.max(instance.width, instance.height))) continue;
        if (rule.noText && textLayers(instance).length) continue;
        var entry = {
          id: rule.id + '-' + slug(info.name) + '-' + info.key.slice(0, 6),
          rule: rule.id,
          source: { key: info.key, type: info.type, name: info.name, library: known ? known.library : null },
          status: rule.status,
          block: rule.block || null,
          guidance: rule.guidance || null,
          targets: [{ key: target.key, type: target.type, name: target.name, library: target.library }],
        };
        index.byKey[info.key] = entry;
        return entry;
      }
      return null;
    }

    var styleCache = {};
    async function styleOf(styleId) {
      if (!(styleId in styleCache)) styleCache[styleId] = await figma.getStyleByIdAsync(styleId);
      return styleCache[styleId];
    }

    // Any style bound to the Pragma typography collection is a Pragma style,
    // even when no mapping targets it (heading/5, bold variants, ...).
    var boundCache = {};
    async function boundToPragmaTypography(style) {
      var collectionKey = (index.typography.collection || {}).key;
      if (!collectionKey) return false;
      if (style.key in boundCache) return boundCache[style.key];
      var result = false;
      var bound = style.boundVariables || {};
      var fields = Object.keys(bound);
      for (var i = 0; i < fields.length && !result; i++) {
        var alias = Array.isArray(bound[fields[i]]) ? bound[fields[i]][0] : bound[fields[i]];
        if (!alias || !alias.id) continue;
        var variable = await figma.variables.getVariableByIdAsync(alias.id);
        if (!variable) continue;
        var collection = await figma.variables.getVariableCollectionByIdAsync(variable.variableCollectionId);
        result = !!(collection && collection.key === collectionKey);
      }
      boundCache[style.key] = result;
      return result;
    }

    // Free text layers are classified by their text style key.
    async function classifyText(node) {
      var item = {
        id: node.id,
        kind: 'text',
        name: node.name,
        key: null,
        family: 'Text without a style',
        variant: null,
        variants: {},
        status: STATUS.UNSTYLED,
        library: null,
        migrated: !!readOrigin(node),
      };
      var styleId = node.textStyleId;
      if (styleId === figma.mixed) {
        item.family = 'Mixed text styles';
        item.status = STATUS.UNKNOWN;
        return item;
      }
      if (!styleId) {
        var size = node.fontSize === figma.mixed ? 'mixed' : node.fontSize;
        var weight = node.fontName === figma.mixed ? 'mixed' : node.fontName.style;
        item.variant = size + 'px ' + weight;
        return item;
      }
      var style = await styleOf(styleId);
      if (!style) {
        item.status = STATUS.UNKNOWN;
        item.family = 'Missing text style';
        return item;
      }
      item.key = style.key;
      item.family = style.name;
      if (index.pragmaStyles[style.key]) {
        item.status = STATUS.PRAGMA;
        item.library = index.pragmaStyles[style.key].library;
        return item;
      }
      var entry = index.styleByKey[style.key];
      if (entry) {
        item.mappingId = entry.id;
        item.library = entry.source.library;
        item.block = entry.token || null;
        if (entry.status === 'contribution') {
          item.status = STATUS.CONTRIBUTION;
          item.contribution = entry.contribution || null;
          return item;
        }
        item.target = { key: entry.target.key, name: entry.target.name, library: entry.target.library, block: entry.token || null };
        item.status = entry.status === 'ready' ? STATUS.READY : STATUS.REVIEW;
        return item;
      }
      if (await boundToPragmaTypography(style)) {
        item.status = STATUS.PRAGMA;
        item.library = 'pragma-foundations';
        return item;
      }
      item.status = style.remote ? STATUS.UNKNOWN : STATUS.LOCAL;
      return item;
    }

    // Classify outermost instances under roots. Remote library instances are
    // leaves (their internals are library-owned); local instances and plain
    // frames are descended so nested legacy instances are still counted.
    async function scan(roots, scanOptions) {
      var opts = scanOptions || {};
      var items = [];
      var stack = [];
      for (var r = roots.length - 1; r >= 0; r--) stack.push({ node: roots[r], nested: false });
      while (stack.length) {
        var frame = stack.pop();
        var node = frame.node;
        if (!opts.includeHidden && !isVisible(node)) continue;
        if (node.type === 'INSTANCE') {
          var item = await classify(node);
          item.nested = frame.nested;
          items.push(item);
          // Look inside anything that cannot be swapped as a whole, so legacy
          // parts nested in unknown, local or gap components still count.
          if (!swappable(item)) pushChildren(stack, node, true);
          else if (item.status === STATUS.PRAGMA && opts.typography !== false) {
            var inner = await legacyTextInside(node);
            for (var t = 0; t < inner.length; t++) {
              inner[t].nested = true;
              items.push(inner[t]);
            }
          }
          continue;
        }
        if (node.type === 'TEXT') {
          if (opts.typography !== false) {
            var text = await classifyText(node);
            text.nested = frame.nested;
            items.push(text);
          }
          continue;
        }
        var entry = (node.type === 'FRAME' || node.type === 'GROUP') ? index.detachedNames[node.name] : null;
        if (entry) {
          items.push({
            id: node.id, name: node.name, family: entry.source.name, key: entry.source.key,
            status: STATUS.DETACHED, library: entry.source.library, mappingId: entry.id,
            block: entry.block || null, nested: frame.nested, variants: {}, migrated: false,
          });
        }
        pushChildren(stack, node, frame.nested);
      }
      return summarize(items);
    }

    function pushChildren(stack, node, nested) {
      if (!node.children) return;
      for (var i = node.children.length - 1; i >= 0; i--) {
        stack.push({ node: node.children[i], nested: nested });
      }
    }

    function textDescendants(root) {
      var out = [];
      var stack = (root.children || []).slice();
      while (stack.length) {
        var node = stack.pop();
        if (node.visible === false) continue;
        if (node.type === 'TEXT') out.push(node);
        else if (node.children) stack.push.apply(stack, node.children);
      }
      return out;
    }

    // Legacy text-style overrides inside a Pragma instance, typically left
    // behind by a swap from Vanilla (Figma keeps text style overrides).
    async function legacyTextInside(instance) {
      var out = [];
      var texts = textDescendants(instance);
      for (var i = 0; i < texts.length; i++) {
        var item = await classifyText(texts[i]);
        if (item.migrated || (item.status !== STATUS.PRAGMA && item.status !== STATUS.UNSTYLED)) out.push(item);
      }
      return out;
    }

    async function fixTextInside(instance, action, filter) {
      var results = [];
      var texts = textDescendants(instance);
      for (var i = 0; i < texts.length; i++) {
        var origin = readOrigin(texts[i]);
        try {
          if (action === 'revert') {
            if (origin && origin.kind === 'text') results.push(await revertText(texts[i], origin));
          } else if (!origin) {
            var item = await classifyText(texts[i]);
            if ((item.status === STATUS.READY || item.status === STATUS.REVIEW) && (filter ? filter(item) : item.status === STATUS.READY)) {
              results.push(await swapText(texts[i]));
            }
          }
        } catch (error) {
          results.push({ id: texts[i].id, error: String(error && error.message ? error.message : error) });
        }
      }
      return results;
    }

    async function importTarget(target) {
      var cacheKey = target.type + ':' + target.key;
      if (!importCache[cacheKey]) {
        importCache[cacheKey] = target.type === 'set'
          ? figma.importComponentSetByKeyAsync(target.key)
          : figma.importComponentByKeyAsync(target.key);
      }
      return importCache[cacheKey];
    }

    async function resolveComponent(target, sourceVariants) {
      var imported = await importTarget(target);
      if (imported.type !== 'COMPONENT_SET') return imported;
      var defs = imported.componentPropertyDefinitions || {};
      var optionsByProp = {};
      Object.keys(defs).forEach(function (prop) {
        if (defs[prop].type === 'VARIANT') optionsByProp[prop] = defs[prop].variantOptions || [];
      });
      var defaults = imported.defaultVariant ? imported.defaultVariant.variantProperties : {};
      var desired = resolveVariantProps(target, sourceVariants, optionsByProp, defaults);
      var components = imported.children.filter(function (child) { return child.type === 'COMPONENT'; });
      return bestVariant(components, desired) || imported.defaultVariant;
    }

    async function loadFonts(node) {
      var fonts = node.fontName === figma.mixed
        ? node.getRangeAllFontNames(0, node.characters.length)
        : [node.fontName];
      for (var i = 0; i < fonts.length; i++) await figma.loadFontAsync(fonts[i]);
    }

    async function setText(node, characters) {
      if (node.characters === characters) return false;
      await loadFonts(node);
      node.characters = characters;
      return true;
    }

    async function applyStyle(node, styleKey) {
      if (!importCache['style:' + styleKey]) importCache['style:' + styleKey] = figma.importStyleByKeyAsync(styleKey);
      var style = await importCache['style:' + styleKey];
      await loadFonts(node);
      await figma.loadFontAsync(style.fontName);
      await node.setTextStyleIdAsync(style.id);
      return style;
    }

    async function swapText(node) {
      var item = await classifyText(node);
      if (item.status !== STATUS.READY && item.status !== STATUS.REVIEW) return { id: node.id, skipped: item.status };
      var entry = index.styleByKey[item.key];
      var style = await applyStyle(node, entry.target.key);
      writeOrigin(node, { v: 1, kind: 'text', mappingId: entry.id, sourceKey: item.key, family: item.family });
      return { id: node.id, kind: 'text', from: item.family, to: style.name, status: item.status };
    }

    async function revertText(node, origin) {
      await applyStyle(node, origin.sourceKey);
      writeOrigin(node, null);
      return { id: node.id, kind: 'text', restored: origin.family };
    }

    // Carry TEXT/BOOLEAN values by property name, then free text layers by
    // layer name, then by position when both sides have equal text counts.
    async function carryContent(instance, before, target) {
      var explicit = (target && target.props) || {};
      var defs = instance.componentProperties || {};
      var update = {};
      Object.keys(defs).forEach(function (key) {
        var type = defs[key].type;
        if (type !== 'TEXT' && type !== 'BOOLEAN') return;
        var spec = findValue(explicit, key);
        var value;
        if (spec && spec.value !== undefined) {
          value = spec.value;
        } else {
          var source = findValue(before.props, spec && spec.from ? spec.from : key);
          if (source && source.type === type) value = source.value;
        }
        if (value !== undefined && value !== defs[key].value) update[key] = value;
      });
      if (Object.keys(update).length) instance.setProperties(update);

      var after = textLayers(instance);
      var used = {};
      var changed = 0;
      for (var i = 0; i < after.length; i++) {
        if (boundToOwnProp(instance, after[i])) continue;
        var match = null;
        for (var j = 0; j < before.texts.length; j++) {
          if (!used[j] && norm(before.texts[j].name) === norm(after[i].name)) { match = j; break; }
        }
        if (match === null && before.texts.length === after.length && !used[i]) match = i;
        if (match === null) continue;
        used[match] = true;
        if (await setText(after[i], before.texts[match].characters)) changed++;
      }
      return { props: Object.keys(update), texts: changed };
    }

    // ------------------------------------------- context-aware SideNavigation

    var PRAGMA_SIDENAV_KEY = '4bd5d3ce2505764fdec4215f6671f1bb1e439d2c';
    var PRAGMA_SIDENAV_PRIMARY_KEY = '53d1ad8daeacae9022236b560b0dcef99fdccffd';
    var PRAGMA_SIDENAV_GROUP_KEY = '5e413dd74341faf5c88283a718e56107cb82edf7';
    var PRAGMA_SIDENAV_ITEM_KEY = '48874d31a7dde2734cf79e82c50b7e11a1f9a0c1';
    var PRAGMA_SIDENAV_CONTEXT_KEY = '9136b387925831fac0aebbfd588617121df3243f';

    function setPropByNorm(inst, wantedName, value) {
      if (!inst || !inst.setProperties) return false;
      var defs = inst.componentProperties || {};
      var wanted = norm(wantedName);
      var keys = Object.keys(defs);
      for (var i = 0; i < keys.length; i++) {
        if (norm(keys[i]) === wanted) {
          var update = {};
          update[keys[i]] = value;
          try { inst.setProperties(update); return true; } catch (e) { return false; }
        }
      }
      return false;
    }

    function findDescendants(root, pred) {
      var out = [];
      var stack = (root && root.children ? root.children.slice().reverse() : []);
      while (stack.length) {
        var n = stack.pop();
        if (!n || n.visible === false) continue;
        if (pred(n)) out.push(n);
        if (n.children) {
          for (var i = n.children.length - 1; i >= 0; i--) stack.push(n.children[i]);
        }
      }
      return out;
    }

    function findFirst(root, pred) {
      var list = findDescendants(root, pred);
      return list.length ? list[0] : null;
    }

    function isBadgeNode(n) {
      return /badge/i.test(n.name || '');
    }

    function isEndWrapper(n) {
      return /end wrapper|trailing/i.test(n.name || '');
    }

    function isChevronNode(n) {
      return /chevron/i.test(n.name || '');
    }

    function isIconWrapper(n) {
      return /icon wrapper|leading icon/i.test(n.name || '');
    }

    // Extract the semantic icon name & optional pragma-assets key from an icon wrapper.
    async function extractLeafIcon(container) {
      if (!container) return null;
      var leaf = null;
      var stack = [container];
      while (stack.length) {
        var n = stack.pop();
        if (!n || n.visible === false) continue;
        if (n.type === 'INSTANCE') {
          var info = await mainOf(n);
          var fam = info ? info.name : n.name;
          var key = info ? info.key : null;
          var known = key && index.catalog[key];
          if (known && known.library === 'pragma-assets') {
            return { name: known.name || fam, key: key };
          }
          // Skip wrapper shells like "Icon" or ". Notifications + indicator" to reach the actual glyph
          if (!/^(\.|icon\b)/i.test(fam) && !/indicator|wrapper/i.test(fam)) {
            leaf = { name: fam, key: key };
          }
        }
        if (n.children) {
          for (var i = n.children.length - 1; i >= 0; i--) stack.push(n.children[i]);
        }
      }
      return leaf;
    }

    async function extractNavItem(node) {
      var info = node.type === 'INSTANCE' ? await mainOf(node) : null;
      var vProps = node.type === 'INSTANCE' ? variantValues(node) : {};
      // If this is an expandable wrapper holding an inner "Side navigation item", also inspect inner variant state
      var innerItem = findFirst(node, function (c) {
        return c !== node && c.type === 'INSTANCE' && /side navigation item$/i.test(c.name || '');
      });
      var innerProps = innerItem ? variantValues(innerItem) : {};
      var stateVal = lower(findValue(vProps, 'state') || findValue(innerProps, 'state') || '');
      var selectedVal = lower(findValue(vProps, 'selected') || findValue(innerProps, 'selected') || '');
      var activeVal = lower(findValue(vProps, 'active') || findValue(innerProps, 'active') || '');
      var active = stateVal === 'active' || stateVal === 'selected' || selectedVal === 'true' || activeVal === 'true';

      // Extract label text (skip text inside badge / trailing end wrappers)
      var label = '';
      var badgeText = '';
      var hasChevron = false;
      var stack = (node.children || []).slice().reverse();
      while (stack.length) {
        var cur = stack.pop();
        if (!cur || cur.visible === false) continue;
        if (isBadgeNode(cur)) {
          var bTexts = textLayers(cur);
          if (bTexts.length && !badgeText) badgeText = bTexts[0].characters.trim();
          continue;
        }
        if (isChevronNode(cur)) {
          hasChevron = true;
          continue;
        }
        if (isEndWrapper(cur)) {
          var endBadge = findFirst(cur, isBadgeNode);
          if (endBadge) {
            var ebTexts = textLayers(endBadge);
            if (ebTexts.length) badgeText = ebTexts[0].characters.trim();
          }
          if (findFirst(cur, isChevronNode)) hasChevron = true;
          continue;
        }
        if (cur.type === 'TEXT' && cur.characters.trim()) {
          if (!label) label = cur.characters.trim();
          continue;
        }
        if (cur.children) {
          for (var i = cur.children.length - 1; i >= 0; i--) stack.push(cur.children[i]);
        }
      }

      var iconWrap = findFirst(node, isIconWrapper);
      var icon = await extractLeafIcon(iconWrap || node);
      var trailing = badgeText
        ? { type: 'Badge', text: badgeText }
        : (hasChevron ? { type: 'Icon', iconName: 'chevron-right' } : null);
      if (!label && !icon) return null;
      return {
        label: label || (icon ? icon.name : 'Item'),
        active: active,
        icon: icon,
        trailing: trailing,
      };
    }

    function isNavItemNode(n) {
      if (n.type !== 'INSTANCE') return false;
      var nm = lower(n.name || '');
      return nm === 'side navigation item' || nm === 'side navigation item expandable' || nm === 'item';
    }

    // Collect top-level nav items inside a container without double-counting an
    // inner "Side navigation item" wrapped inside "Side navigation item expandable".
    async function extractItemsFrom(container) {
      var out = [];
      if (!container) return out;
      var stack = (container.children || []).slice().reverse();
      while (stack.length) {
        var n = stack.pop();
        if (!n || n.visible === false) continue;
        if (isNavItemNode(n)) {
          var extracted = await extractNavItem(n);
          if (extracted) out.push(extracted);
          continue;
        }
        if (n.children) {
          for (var i = n.children.length - 1; i >= 0; i--) stack.push(n.children[i]);
        }
      }
      return out;
    }

    async function extractGroupsFrom(container) {
      if (!container) return [];
      var groupNodes = findDescendants(container, function (n) {
        var nm = lower(n.name || '');
        return /group/i.test(nm) && !/heading/i.test(nm) && !/slot/i.test(nm);
      });
      // Filter out nested groups inside already-captured groups
      var topGroups = groupNodes.filter(function (g) {
        var p = g.parent;
        while (p && p !== container) {
          if (groupNodes.indexOf(p) !== -1) return false;
          p = p.parent;
        }
        return true;
      });
      var groups = [];
      if (topGroups.length) {
        for (var i = 0; i < topGroups.length; i++) {
          var g = topGroups[i];
          var headingNode = findFirst(g, function (c) { return /heading|title/i.test(c.name || '') && !isNavItemNode(c); });
          var heading = headingNode ? (textLayers(headingNode)[0] ? textLayers(headingNode)[0].characters.trim() : '') : '';
          var hasDivider = !!findFirst(g, function (c) { return /divider|rule/i.test(c.name || ''); });
          var items = await extractItemsFrom(g);
          if (items.length || heading) groups.push({ heading: heading || null, hasDivider: hasDivider, items: items });
        }
      } else {
        var items = await extractItemsFrom(container);
        if (items.length) groups.push({ heading: null, hasDivider: false, items: items });
      }
      return groups;
    }

    async function extractServiceName(header) {
      if (!header) return null;
      // 1. Check logo instance name first ("Canonical Juju logo" -> "Juju")
      var logoNode = findFirst(header, function (n) {
        return n.type === 'INSTANCE' && /logo/i.test(n.name || '');
      });
      if (logoNode) {
        var texts = textLayers(logoNode);
        for (var t = 0; t < texts.length; t++) {
          var txt = texts[t].characters.trim();
          if (txt && lower(txt) !== 'canonical') return txt;
        }
        var info = await mainOf(logoNode);
        var raw = (info ? info.name : logoNode.name) || '';
        var cleaned = raw
          .replace(/^canonical\s+/i, '')
          .replace(/\s+(logo|wordmark|symbol|mark)$/i, '')
          .trim();
        if (cleaned) return cleaned;
      }
      // 2. Fallback: first visible text inside header outside collapse button
      var collapse = findFirst(header, function (n) { return /collapse|toggle/i.test(n.name || ''); });
      var headerTexts = textLayers(header);
      for (var i = 0; i < headerTexts.length; i++) {
        var insideCollapse = false;
        var p = headerTexts[i].parent;
        while (p && p !== header) {
          if (p === collapse) { insideCollapse = true; break; }
          p = p.parent;
        }
        if (!insideCollapse && headerTexts[i].characters.trim()) return headerTexts[i].characters.trim();
      }
      return null;
    }

    async function extractSideNavContext(instance) {
      var vProps = variantValues(instance);
      var collapsed = lower(findValue(vProps, 'state') || '') === 'collapsed'
        || lower(findValue(vProps, 'expanded') || '') === 'false'
        || (instance.width > 0 && instance.width <= 80);
      var secondaryNode = findFirst(instance, function (n) {
        return /secondary/i.test(n.name || '') && !/header/i.test(n.name || '') && !/slot/i.test(n.name || '');
      });
      var hasSecondary = !!secondaryNode || instance.width >= 400;

      var headerNode = findFirst(instance, function (n) {
        return /header/i.test(n.name || '') && !/secondary/i.test(n.name || '');
      });
      var footerNode = findFirst(instance, function (n) {
        return /footer/i.test(n.name || '');
      });
      var primaryContentNode = findFirst(instance, function (n) {
        return /primary navigation content|groups slot|navigation items/i.test(n.name || '');
      });
      var contextSwitcherNode = findFirst(instance, function (n) {
        return /context.?switcher/i.test(n.name || '');
      });

      var serviceName = await extractServiceName(headerNode);
      var primaryGroups = await extractGroupsFrom(primaryContentNode);
      // Fallback if source didn't have a named content wrapper: collect items excluding header/footer/secondary
      if (!primaryGroups.length) {
        var allItems = [];
        var stack = (instance.children || []).slice().reverse();
        while (stack.length) {
          var n = stack.pop();
          if (!n || n.visible === false || n === headerNode || n === footerNode || n === secondaryNode) continue;
          if (isNavItemNode(n)) {
            var it = await extractNavItem(n);
            if (it) allItems.push(it);
            continue;
          }
          if (n.children) {
            for (var i = n.children.length - 1; i >= 0; i--) stack.push(n.children[i]);
          }
        }
        if (allItems.length) primaryGroups = [{ heading: null, hasDivider: false, items: allItems }];
      }
      var footerItems = await extractItemsFrom(footerNode);

      var secondaryTitle = null;
      var secondaryGroups = [];
      if (secondaryNode) {
        var secHeader = findFirst(secondaryNode, function (n) { return /header/i.test(n.name || ''); });
        if (secHeader) {
          var st = textLayers(secHeader);
          if (st.length) secondaryTitle = st[0].characters.trim();
        }
        secondaryGroups = await extractGroupsFrom(secondaryNode);
      }

      return {
        height: instance.height || 0,
        collapsed: collapsed,
        hasSecondary: hasSecondary,
        hasContextSwitcher: !!contextSwitcherNode,
        serviceName: serviceName,
        primaryGroups: primaryGroups,
        footerItems: footerItems,
        secondaryTitle: secondaryTitle,
        secondaryGroups: secondaryGroups,
      };
    }

    async function resolvePragmaIconComponent(icon) {
      if (!icon) return null;
      var pragmaAssets = index.pragmaNamesByLibrary['pragma-assets'] || {};
      var key = null;
      if (icon.key && index.catalog[icon.key] && index.catalog[icon.key].library === 'pragma-assets') {
        key = icon.key;
      } else if (icon.name) {
        var match = pragmaAssets[nameKey(icon.name)];
        if (!match && lower(icon.name) === 'profile') match = pragmaAssets[nameKey('user-profile')];
        if (match) key = match.key;
      }
      if (!key) return null;
      try {
        return await importTarget({ type: 'component', key: key });
      } catch (e) {
        return null;
      }
    }

    async function createPragmaNavItem(itemSet, itemData, level) {
      var variants = itemSet.type === 'COMPONENT_SET'
        ? itemSet.children.filter(function (c) { return c.type === 'COMPONENT'; })
        : [itemSet];
      var desired = { Level: level || 'Primary', State: itemData.active ? 'Active' : 'Default' };
      var chosen = bestVariant(variants, desired) || (itemSet.defaultVariant || variants[0]);
      var inst = chosen.createInstance();
      setPropByNorm(inst, 'Label', itemData.label);
      setPropByNorm(inst, 'Show leading icon', !!itemData.icon);
      setPropByNorm(inst, 'Show trailing element', !!itemData.trailing);
      if (itemData.icon) {
        var iconComp = await resolvePragmaIconComponent(itemData.icon);
        if (iconComp) setPropByNorm(inst, 'Leading icon', iconComp.id);
      }
      if (itemData.trailing) {
        var trailNode = findFirst(inst, function (n) {
          return n.type === 'INSTANCE' && /trailing element/i.test(n.name || '');
        });
        if (trailNode) {
          setPropByNorm(trailNode, 'Type', itemData.trailing.type === 'Badge' ? 'Badge' : 'Icon');
          if (itemData.trailing.type === 'Badge' && itemData.trailing.text) {
            var badgeInst = findFirst(trailNode, function (n) { return n.type === 'INSTANCE' && /badge/i.test(n.name || ''); });
            if (badgeInst) {
              if (!setPropByNorm(badgeInst, 'Text', itemData.trailing.text)) {
                var bt = textLayers(badgeInst);
                if (bt.length) await setText(bt[0], itemData.trailing.text);
              }
            }
          }
        }
      }
      return inst;
    }

    async function populateGroupsSlot(slot, groups, level, groupSet, itemSet, ctxSwitcherComp) {
      if (!slot || !slot.appendChild) return 0;
      while (slot.children && slot.children.length) {
        slot.children[0].remove();
      }
      if (ctxSwitcherComp) {
        slot.appendChild(ctxSwitcherComp.createInstance());
      }
      var groupVariants = groupSet.type === 'COMPONENT_SET'
        ? groupSet.children.filter(function (c) { return c.type === 'COMPONENT'; })
        : [groupSet];
      var chosenGroup = bestVariant(groupVariants, { Level: level }) || (groupSet.defaultVariant || groupVariants[0]);
      var itemCount = 0;
      for (var i = 0; i < groups.length; i++) {
        var g = groups[i];
        var gInst = chosenGroup.createInstance();
        setPropByNorm(gInst, 'Show divider', i > 0 ? true : !!g.hasDivider);
        setPropByNorm(gInst, 'Show group heading', !!g.heading);
        if (g.heading) {
          var headInst = findFirst(gInst, function (n) { return n.type === 'INSTANCE' && /group heading/i.test(n.name || ''); });
          if (headInst) setPropByNorm(headInst, 'Heading', g.heading);
        }
        var repeater = findFirst(gInst, function (n) { return n.type === 'SLOT' && /item repeater/i.test(n.name || ''); });
        if (repeater && repeater.appendChild) {
          while (repeater.children && repeater.children.length) repeater.children[0].remove();
          for (var j = 0; j < g.items.length; j++) {
            repeater.appendChild(await createPragmaNavItem(itemSet, g.items[j], level));
            itemCount++;
          }
        }
        slot.appendChild(gInst);
      }
      return itemCount;
    }

    async function applySideNavContext(instance, ctx) {
      var applied = { serviceName: null, primaryItems: 0, footerItems: 0, secondaryShown: ctx.hasSecondary };
      // 1. Top-level state & secondary visibility
      setPropByNorm(instance, 'State', ctx.collapsed ? 'Collapsed' : 'Expanded');
      setPropByNorm(instance, 'Show secondary navigation', !!ctx.hasSecondary);

      // 2. Logo service name
      if (ctx.serviceName) {
        var logoInst = findFirst(instance, function (n) { return n.type === 'INSTANCE' && norm(n.name) === 'logo'; });
        if (logoInst && setPropByNorm(logoInst, 'Service name', ctx.serviceName)) {
          applied.serviceName = ctx.serviceName;
        }
      }

      // 3. Populate primary & footer slots using pragma-apps Item group and Item
      try {
        var groupSet = await importTarget({ type: 'set', key: PRAGMA_SIDENAV_GROUP_KEY });
        var itemSet = await importTarget({ type: 'set', key: PRAGMA_SIDENAV_ITEM_KEY });
        var ctxComp = ctx.hasContextSwitcher
          ? await importTarget({ type: 'component', key: PRAGMA_SIDENAV_CONTEXT_KEY }).catch(function () { return null; })
          : null;

        var primarySlot = findFirst(instance, function (n) {
          return n.type === 'SLOT' && /primary navigation content/i.test(n.name || '');
        });
        if (primarySlot && ctx.primaryGroups.length) {
          applied.primaryItems = await populateGroupsSlot(primarySlot, ctx.primaryGroups, 'Primary', groupSet, itemSet, ctxComp);
        }

        var footerNode = findFirst(instance, function (n) { return n.type === 'INSTANCE' && norm(n.name) === 'footer'; });
        var footerSlot = findFirst(footerNode, function (n) { return n.type === 'SLOT' && /item repeater/i.test(n.name || ''); });
        if (footerSlot && footerSlot.appendChild && ctx.footerItems.length) {
          while (footerSlot.children && footerSlot.children.length) footerSlot.children[0].remove();
          for (var f = 0; f < ctx.footerItems.length; f++) {
            footerSlot.appendChild(await createPragmaNavItem(itemSet, ctx.footerItems[f], 'Primary'));
            applied.footerItems++;
          }
        }

        if (ctx.hasSecondary) {
          if (ctx.secondaryTitle) {
            var secHeader = findFirst(instance, function (n) { return n.type === 'INSTANCE' && /secondary header/i.test(n.name || ''); });
            if (secHeader) setPropByNorm(secHeader, 'Title', ctx.secondaryTitle);
          }
          var secondarySlot = findFirst(instance, function (n) {
            return n.type === 'SLOT' && /secondary navigation content/i.test(n.name || '');
          });
          if (secondarySlot && ctx.secondaryGroups.length) {
            await populateGroupsSlot(secondarySlot, ctx.secondaryGroups, 'Secondary', groupSet, itemSet, null);
          }
        }
      } catch (e) {
        // Keep the swapped shell even if subcomponent import fails in restricted contexts
      }

      // 4. Preserve source vertical height (and stretch inner primary/secondary panels to match)
      if (ctx.height > 0 && instance.resize) {
        try { instance.resize(instance.width, ctx.height); } catch (e) {}
        var panels = findDescendants(instance, function (n) {
          return n.type === 'INSTANCE' && /^side navigation (primary|secondary)$/i.test(n.name || '');
        });
        for (var p = 0; p < panels.length; p++) {
          try {
            if ('layoutSizingVertical' in panels[p]) panels[p].layoutSizingVertical = 'FILL';
            else if (panels[p].resize) panels[p].resize(panels[p].width, ctx.height);
          } catch (e) {
            try { if (panels[p].resize) panels[p].resize(panels[p].width, ctx.height); } catch (e2) {}
          }
        }
      }
      return applied;
    }

    async function swap(instance) {
      if (readOrigin(instance)) return { id: instance.id, skipped: 'already-migrated' };
      if (instance.type === 'TEXT') return swapText(instance);
      var item = await classify(instance);
      if (item.status !== STATUS.READY && item.status !== STATUS.REVIEW) {
        return { id: instance.id, skipped: item.status };
      }
      var info = await mainOf(instance);
      var entry = index.byKey[item.key];
      var target = pickTarget(entry, item.variants);
      var isSideNavTarget = target.key === PRAGMA_SIDENAV_KEY || target.key === PRAGMA_SIDENAV_PRIMARY_KEY;
      var sideNavCtx = isSideNavTarget ? await extractSideNavContext(instance) : null;
      var before = {
        props: nonVariantValues(instance),
        texts: textLayers(instance).map(function (text) { return { name: text.name, characters: text.characters }; }),
        height: instance.height || 0,
      };
      var component = await resolveComponent(target, item.variants);
      var origin = {
        v: 1,
        mappingId: entry.id,
        sourceKey: info.main.key,
        sourceId: info.main.id,
        sourceName: info.main.name,
        family: info.name,
        name: instance.name,
        props: before.props,
        texts: before.texts,
        height: before.height,
        nested: target.nested === 'swap',
      };
      instance.swapComponent(component);
      var carried = isSideNavTarget
        ? await applySideNavContext(instance, sideNavCtx)
        : await carryContent(instance, before, target);
      writeOrigin(instance, origin);
      // Slot-based wrappers (Tabs) keep their slot content on swap; migrate
      // the legacy items inside the slot as well.
      var nested = origin.nested
        ? await applyAll(instance.children || [], 'swap', function (child) { return child.status === STATUS.READY; })
        : [];
      // Vanilla text-style overrides survive swapComponent; replace them too.
      var texts = await fixTextInside(instance, 'swap');
      return {
        id: instance.id,
        from: info.name + ' / ' + info.main.name,
        to: target.name + ' / ' + component.name,
        status: item.status,
        carried: carried,
        nested: nested.filter(function (r) { return !r.skipped && !r.error; }).length,
        textStyles: texts.filter(function (r) { return !r.skipped && !r.error; }).length,
      };
    }

    async function revert(instance) {
      var origin = readOrigin(instance);
      if (!origin) return { id: instance.id, skipped: 'not-migrated' };
      if (origin.kind === 'text') return revertText(instance, origin);
      await fixTextInside(instance, 'revert');
      if (origin.nested) await applyAll(instance.children || [], 'revert');
      var source;
      try {
        source = await figma.importComponentByKeyAsync(origin.sourceKey);
      } catch (e) {
        source = origin.sourceId ? await figma.getNodeByIdAsync(origin.sourceId) : null;
        if (!source) throw e;
      }
      instance.swapComponent(source);
      if (origin.height > 0 && instance.resize) {
        try { instance.resize(instance.width, origin.height); } catch (e) {}
      }
      var defs = instance.componentProperties || {};
      var restore = {};
      Object.keys(origin.props || {}).forEach(function (key) {
        if (defs[key] && defs[key].type === origin.props[key].type) restore[key] = origin.props[key].value;
      });
      if (Object.keys(restore).length) instance.setProperties(restore);
      var after = textLayers(instance);
      if (after.length === (origin.texts || []).length) {
        for (var i = 0; i < after.length; i++) {
          if (!boundToOwnProp(instance, after[i])) await setText(after[i], origin.texts[i].characters);
        }
      }
      if (origin.name) instance.name = origin.name;
      writeOrigin(instance, null);
      return { id: instance.id, restored: origin.family + ' / ' + origin.sourceName };
    }

    async function toggle(instance) {
      return readOrigin(instance) ? revert(instance) : swap(instance);
    }

    // Swap or revert every eligible instance and text layer under roots,
    // outermost first. `filter(item)` receives the classification.
    // options.mode ('apps' | 'sites') sets the typography mode on the
    // top-level frames that received swaps; revert restores prior modes.
    async function applyAll(roots, action, filter, applyOptions) {
      var opts = applyOptions || {};
      var results = [];
      var touched = [];
      var stack = roots.slice().reverse();
      while (stack.length) {
        var node = stack.pop();
        var item = null;
        if (node.type === 'INSTANCE' || node.type === 'TEXT') {
          var isText = node.type === 'TEXT';
          var migrated = !!readOrigin(node);
          if ((action === 'revert' ? migrated : !migrated) && !(isText && opts.typography === false)) {
            item = action === 'swap' ? await (isText ? classifyText(node) : classify(node)) : null;
            if (action === 'revert' || ((item.status === STATUS.READY || item.status === STATUS.REVIEW) && (!filter || filter(item)))) {
              try {
                var result = action === 'revert' ? await revert(node) : await swap(node);
                results.push(result);
                if (!result.skipped) touched.push(node);
              } catch (error) {
                results.push({ id: node.id, error: String(error && error.message ? error.message : error) });
              }
              continue;
            }
          }
          if (isText) continue;
          // Same descent rule as scan: only open what cannot swap as a whole.
          var current = action === 'swap' && item ? item : await classify(node);
          if (current.status === STATUS.PRAGMA) {
            if (opts.typography !== false) {
              var fixed = await fixTextInside(node, action, filter);
              results.push.apply(results, fixed);
              if (fixed.some(function (r) { return !r.skipped && !r.error; })) touched.push(node);
            }
            continue;
          }
          if (action === 'swap' && swappable(current)) continue;
        }
        if (node.children) {
          for (var i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]);
        }
      }
      var contexts = uniqueContexts(touched);
      if (action === 'swap' && opts.mode && contexts.length) results.mode = await setTypographyMode(contexts, opts.mode);
      if (action === 'revert') {
        for (var c = 0; c < contexts.length; c++) {
          if (!hasMigrated(contexts[c])) await restoreTypographyMode(contexts[c]);
        }
      }
      return results;
    }

    // ---------------------------------------------------- typography modes

    // The frame a mode is set on: the top-level frame or section child.
    function contextOf(node) {
      var current = node;
      while (current.parent && current.parent.type !== 'PAGE' && current.parent.type !== 'SECTION') current = current.parent;
      return 'setExplicitVariableModeForCollection' in current ? current : null;
    }

    function uniqueContexts(nodes) {
      var seen = {};
      var out = [];
      nodes.forEach(function (node) {
        var context = contextOf(node);
        if (context && !seen[context.id]) {
          seen[context.id] = true;
          out.push(context);
        }
      });
      return out;
    }

    function hasMigrated(root) {
      var stack = [root];
      while (stack.length) {
        var node = stack.pop();
        if ((node.type === 'INSTANCE' || node.type === 'TEXT') && readOrigin(node)) return true;
        if (node.children) stack.push.apply(stack, node.children);
      }
      return false;
    }

    var collectionPromise = null;
    // The typography collection is reached through a Pragma text style's
    // bound variables, so no team-library permission is needed.
    function typographyCollection() {
      if (!collectionPromise) {
        collectionPromise = (async function () {
          var styles = (index.typography.styles || []).filter(function (entry) { return entry.target && entry.target.key; });
          if (!styles.length) return null;
          var style = await figma.importStyleByKeyAsync(styles[0].target.key);
          var bound = style.boundVariables || {};
          var fields = Object.keys(bound);
          if (!fields.length) return null;
          var alias = Array.isArray(bound[fields[0]]) ? bound[fields[0]][0] : bound[fields[0]];
          var variable = await figma.variables.getVariableByIdAsync(alias.id);
          return variable ? figma.variables.getVariableCollectionByIdAsync(variable.variableCollectionId) : null;
        })();
      }
      return collectionPromise;
    }

    async function setTypographyMode(nodes, modeName) {
      var collection = await typographyCollection();
      if (!collection) return { error: 'No typography collection found through the mapped Pragma styles' };
      var mode = collection.modes.filter(function (m) { return lower(m.name) === lower(modeName); })[0];
      if (!mode) {
        return { error: 'Mode ' + modeName + ' not in ' + collection.name + ' (' + collection.modes.map(function (m) { return m.name; }).join(', ') + ')' };
      }
      var changed = 0;
      nodes.forEach(function (node) {
        var current = (node.explicitVariableModes || {})[collection.id] || null;
        if (current === mode.modeId) return;
        if (!node.getSharedPluginData(NAMESPACE, MODE_KEY)) {
          node.setSharedPluginData(NAMESPACE, MODE_KEY, JSON.stringify({ prior: current }));
        }
        node.setExplicitVariableModeForCollection(collection, mode.modeId);
        changed++;
      });
      return { collection: collection.name, mode: mode.name, contexts: nodes.length, changed: changed };
    }

    async function restoreTypographyMode(node) {
      var raw = node.getSharedPluginData(NAMESPACE, MODE_KEY);
      if (!raw) return false;
      var collection = await typographyCollection();
      if (!collection) return false;
      var prior = JSON.parse(raw).prior;
      if (prior) node.setExplicitVariableModeForCollection(collection, prior);
      else node.clearExplicitVariableModeForCollection(collection);
      node.setSharedPluginData(NAMESPACE, MODE_KEY, '');
      return true;
    }

    async function modeOf(node) {
      var collection = await typographyCollection();
      var context = contextOf(node);
      if (!collection || !context) return null;
      var modeId = (context.explicitVariableModes || {})[collection.id];
      var mode = collection.modes.filter(function (m) { return m.modeId === modeId; })[0];
      return mode ? mode.name : null;
    }

    // Top-level frames holding Pragma content (native or migrated): the frames
    // whose semantic-typography mode decides how Pragma text renders.
    async function contextsFor(items) {
      var seen = {};
      var out = [];
      for (var i = 0; i < items.length; i++) {
        if (items[i].status !== STATUS.PRAGMA && !items[i].migrated) continue;
        var node = await figma.getNodeByIdAsync(items[i].id);
        var context = node && contextOf(node);
        if (context && !seen[context.id]) {
          seen[context.id] = true;
          out.push(context);
        }
      }
      return out;
    }

    async function modeStatus(contexts, modeName) {
      var collection = await typographyCollection();
      if (!collection || !contexts.length) return { contexts: contexts.length, matching: 0, mode: modeName };
      var mode = collection.modes.filter(function (m) { return lower(m.name) === lower(modeName); })[0];
      var matching = contexts.filter(function (node) {
        return mode && (node.explicitVariableModes || {})[collection.id] === mode.modeId;
      }).length;
      return { contexts: contexts.length, matching: matching, mode: modeName };
    }

    return {
      index: index,
      classify: classify,
      scan: scan,
      swap: swap,
      revert: revert,
      toggle: toggle,
      applyAll: applyAll,
      readOrigin: readOrigin,
      mainOf: mainOf,
      classifyText: classifyText,
      setTypographyMode: setTypographyMode,
      restoreTypographyMode: restoreTypographyMode,
      modeOf: modeOf,
      contextOf: contextOf,
      contextsFor: contextsFor,
      modeStatus: modeStatus,
    };
  }

  // ---------------------------------------------------------------- summary

  function emptyTotals() {
    var totals = { all: 0, buckets: {}, statuses: {} };
    BUCKETS.forEach(function (bucket) { totals.buckets[bucket] = 0; });
    return totals;
  }

  function finishTotals(totals) {
    var denominator = totals.all || 1;
    totals.percent = {
      pragmaNow: Math.round((totals.buckets.done / denominator) * 100),
      pragmaAfterSwap: Math.round(((totals.buckets.done + totals.buckets.swap) / denominator) * 100),
    };
    return totals;
  }

  function summarize(items) {
    var groups = {};
    var totals = emptyTotals();
    var byKind = {};
    KINDS.forEach(function (kind) { byKind[kind] = emptyTotals(); });
    items.forEach(function (item) {
      var kind = item.kind || 'component';
      var groupKey = kind + '|' + item.status + '|' + (item.mappingId || item.key || item.family);
      var group = groups[groupKey];
      if (!group) {
        group = groups[groupKey] = {
          key: groupKey,
          kind: kind,
          family: item.family,
          componentKey: item.key,
          status: item.status,
          bucket: STATUS_META[item.status].bucket,
          library: item.library,
          mappingId: item.mappingId || null,
          block: item.block || (item.target && item.target.block) || null,
          targets: {},
          contribution: item.contribution || null,
          suggestion: item.suggestion || null,
          ruleEntry: item.ruleEntry || null,
          componentType: item.type || null,
          ids: [],
          variants: {},
          migrated: 0,
          nested: 0,
        };
      }
      group.ids.push(item.id);
      if (item.migrated) group.migrated++;
      if (item.nested) group.nested++;
      if (item.target) group.targets[item.target.name] = item.target;
      if (item.variant) group.variants[item.variant] = (group.variants[item.variant] || 0) + 1;
      totals.all++;
      totals.statuses[item.status] = (totals.statuses[item.status] || 0) + 1;
      totals.buckets[group.bucket]++;
      byKind[kind].all++;
      byKind[kind].statuses[item.status] = (byKind[kind].statuses[item.status] || 0) + 1;
      byKind[kind].buckets[group.bucket]++;
    });
    var list = Object.keys(groups).map(function (key) {
      var group = groups[key];
      group.count = group.ids.length;
      group.targets = Object.keys(group.targets).map(function (name) { return group.targets[name]; });
      return group;
    });
    list.sort(function (a, b) {
      return BUCKETS.indexOf(a.bucket) - BUCKETS.indexOf(b.bucket) || b.count - a.count;
    });
    finishTotals(totals);
    KINDS.forEach(function (kind) { finishTotals(byKind[kind]); });
    totals.byKind = byKind;
    return { items: items, groups: list, totals: totals };
  }

  function defaultNext(status) {
    if (status === 'unknown') return 'Resolve the library with the pragma-migrate skill';
    if (status === 'unmapped') return 'Decide a Pragma target or record a contribution';
    if (status === 'local') return 'Rebuild from Pragma components or styles, or propose a contribution';
    if (status === 'detached') return 'Replace the detached copy with a library instance';
    if (status === 'unstyled') return 'Apply a Pragma text style by role';
    return '-';
  }

  function cell(value) {
    return String(value === undefined || value === null ? '-' : value).replace(/\|/g, '/').replace(/\n/g, ' ');
  }

  function reportMarkdown(result, title) {
    var t = result.totals;
    var lines = [
      '# Pragma coverage' + (title ? ' - ' + title : ''),
      '',
      '| Bucket | Instances |',
      '| --- | ---: |',
      '| Already Pragma | ' + t.buckets.done + ' |',
      '| Ready to swap | ' + t.buckets.swap + ' |',
      '| Swap needs review | ' + t.buckets.review + ' |',
      '| Needs contribution | ' + t.buckets.contribute + ' |',
      '| Needs triage | ' + t.buckets.triage + ' |',
      '| **Total** | **' + t.all + '** |',
      '',
      'Pragma now: ' + t.percent.pragmaNow + '%. After one-click swaps: ' + t.percent.pragmaAfterSwap + '%.',
    ];
    if (t.byKind) {
      lines.push(
        'Components: ' + t.byKind.component.percent.pragmaNow + '% now, ' + t.byKind.component.percent.pragmaAfterSwap + '% after swaps (' + t.byKind.component.all + ').',
        'Typography: ' + t.byKind.text.percent.pragmaNow + '% now, ' + t.byKind.text.percent.pragmaAfterSwap + '% after swaps (' + t.byKind.text.all + ' text layers).'
      );
    }
    var gaps = result.groups.filter(function (g) { return g.bucket === 'contribute' || g.bucket === 'triage'; });
    if (gaps.length) {
      lines.push('', '## Contribution and triage', '', '| Type | Name | Count | Status | Pragma block or token | Reason | Next action |', '| --- | --- | ---: | --- | --- | --- | --- |');
      gaps.forEach(function (g) {
        var c = g.contribution || {};
        var next = c.next || c.note || (g.suggestion
          ? 'Pragma has "' + g.suggestion.name + '" (' + g.suggestion.library + '); map it after review'
          : defaultNext(g.status));
        lines.push('| ' + [g.kind === 'text' ? 'Text style' : 'Component', g.family, g.count, STATUS_META[g.status].label, g.block, c.reason, next].map(cell).join(' | ') + ' |');
      });
    }
    var review = result.groups.filter(function (g) { return g.bucket === 'review'; });
    if (review.length) {
      lines.push('', '## Swaps needing review', '');
      review.forEach(function (g) {
        lines.push('- ' + g.family + ' (' + g.count + ') -> ' + g.targets.map(function (x) { return x.name; }).join(', '));
      });
    }
    return lines.join('\n');
  }

  // ---------------------------------------------------------------- learning

  // Create or extend a mapping entry from one legacy -> Pragma example pair.
  // Examples accumulate; each target property is derived from the source
  // property whose values map consistently across every example.
  function learnEntry(existing, example) {
    var entry = existing ? JSON.parse(JSON.stringify(existing)) : {
      id: slug(example.source.name),
      source: { key: example.source.key, type: example.source.type, name: example.source.name, library: example.source.library || null },
      status: 'review',
      block: null,
      targets: [],
    };
    var target = null;
    entry.targets.forEach(function (candidate) {
      if (candidate.key === example.target.key && !candidate.when) target = candidate;
    });
    if (!target) {
      target = { key: example.target.key, type: example.target.type, name: example.target.name, library: example.target.library || null, examples: [] };
      entry.targets.push(target);
    }
    target.examples = (target.examples || []).concat([{ source: example.source.variants, target: example.target.variants }]);
    target.variants = deriveVariants(target.examples);
    entry.status = 'review';
    return entry;
  }

  function deriveVariants(examples) {
    var out = {};
    Object.keys(examples[0].target || {}).forEach(function (targetProp) {
      var candidates = Object.keys(examples[0].source || {}).sort(function (a, b) {
        return (norm(b) === norm(targetProp)) - (norm(a) === norm(targetProp));
      });
      for (var i = 0; i < candidates.length; i++) {
        var sourceProp = candidates[i];
        var sameName = norm(sourceProp) === norm(targetProp);
        // One example cannot prove a cross-name correlation.
        if (!sameName && examples.length < 2) continue;
        var values = {};
        var consistent = examples.every(function (example) {
          var from = example.source[sourceProp];
          var to = example.target[targetProp];
          if (from === undefined || to === undefined) return false;
          if (values[from] !== undefined && values[from] !== to) return false;
          values[from] = to;
          return true;
        });
        if (!consistent) continue;
        var identity = Object.keys(values).every(function (k) { return lower(k) === lower(values[k]); });
        if (!sameName && Object.keys(values).length < 2) continue;
        if (identity && sameName) return;
        out[targetProp] = identity ? { from: sourceProp } : { from: sourceProp, values: values };
        return;
      }
      var constant = examples[0].target[targetProp];
      if (examples.every(function (example) { return example.target[targetProp] === constant; })) {
        out[targetProp] = { value: constant };
      }
    });
    return out;
  }

  function slug(name) {
    return String(name || 'component').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  }

  return {
    NAMESPACE: NAMESPACE,
    STATUS: STATUS,
    STATUS_META: STATUS_META,
    BUCKETS: BUCKETS,
    KINDS: KINDS,
    nameKey: nameKey,
    createEngine: createEngine,
    indexMapping: indexMapping,
    mergeMapping: mergeMapping,
    pickTarget: pickTarget,
    resolveVariantProps: resolveVariantProps,
    summarize: summarize,
    reportMarkdown: reportMarkdown,
    learnEntry: learnEntry,
    deriveVariants: deriveVariants,
    slug: slug,
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = PragmaMigrate;
