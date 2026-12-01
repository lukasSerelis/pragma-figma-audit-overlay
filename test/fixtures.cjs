// Mock Figma Plugin API and fixtures built from real Vanilla/Pragma keys and schemas.

// ------------------------------------------------------------ mock figma

let nextId = 1;
const registry = { sets: {}, components: {}, styles: {} };

function makeSet({ key, name, defs, variants, remote = true }) {
  const set = { type: 'COMPONENT_SET', key, name, componentPropertyDefinitions: defs, children: [] };
  variants.forEach((variant, i) => {
    const component = {
      type: 'COMPONENT',
      id: `c${nextId++}`,
      key: `${key}-v${i}`,
      name: Object.entries(variant.props).map(([k, v]) => `${k}=${v}`).join(', '),
      parent: set,
      remote,
      variantProperties: variant.props,
      texts: variant.texts,
    };
    set.children.push(component);
    registry.components[component.key] = component;
  });
  set.defaultVariant = set.children[0];
  registry.sets[key] = set;
  return set;
}

function makeComponent({ key, name, defs = {}, texts, remote = true, slot = false }) {
  const component = { type: 'COMPONENT', id: `c${nextId++}`, key, name, parent: { type: 'PAGE' }, remote, componentPropertyDefinitions: defs, texts, slot };
  registry.components[key] = component;
  return component;
}

function definitionsOf(main) {
  return main.parent && main.parent.type === 'COMPONENT_SET' ? main.parent.componentPropertyDefinitions : main.componentPropertyDefinitions;
}

// Rebuild an instance from its main component, dropping all overrides like
// the worst case of a swap between unrelated libraries. Slot components keep
// their children, as Figma keeps slot content on swap.
function build(instance, main) {
  instance._main = main;
  instance.componentProperties = {};
  Object.entries(definitionsOf(main) || {}).forEach(([key, def]) => {
    if (def.type === 'VARIANT') instance.componentProperties[key] = { type: 'VARIANT', value: main.variantProperties[key] };
    else instance.componentProperties[key] = { type: def.type, value: def.defaultValue };
  });
  instance.variantProperties = main.variantProperties ? { ...main.variantProperties } : null;
  if (main.slot) {
    instance.children = instance.children || [];
    return;
  }
  // Figma keeps text style overrides across swaps when layer names match.
  const previousStyles = {};
  (instance.children || []).forEach((child) => { if (child.type === 'TEXT' && child.styleOverride) previousStyles[child.name] = child.textStyleId; });
  instance.children = (main.texts || []).map((text) => {
    const node = {
      type: 'TEXT',
      id: `t${nextId++}`,
      name: text.name,
      visible: true,
      fontName: { family: 'Inter', style: 'Regular' },
      characters: text.ref && instance.componentProperties[text.ref] ? instance.componentProperties[text.ref].value : text.characters,
      componentPropertyReferences: text.ref ? { characters: text.ref } : null,
      textStyleId: previousStyles[text.name] || text.styleId || '',
      styleOverride: !!previousStyles[text.name],
      parent: instance,
      ...pluginData(),
    };
    node.setTextStyleIdAsync = async (id) => { node.textStyleId = id; node.styleOverride = true; };
    return node;
  });
}

function makeInstance(main, { variant, props = {}, texts = {}, visible = true, name, children, width = 40, height = 20 } = {}) {
  let component = main;
  if (main.type === 'COMPONENT_SET') {
    component = main.children.find((c) => Object.entries(variant || {}).every(([k, v]) => c.variantProperties[k] === v)) || main.defaultVariant;
  }
  const data = {};
  const instance = {
    type: 'INSTANCE',
    id: `i${nextId++}`,
    name: name || (component.parent.type === 'COMPONENT_SET' ? component.parent.name : component.name),
    visible,
    width,
    height,
    absoluteBoundingBox: { x: 0, y: 0, width, height },
    getMainComponentAsync: async () => instance._main,
    getSharedPluginData: (ns, key) => data[`${ns}:${key}`] || '',
    setSharedPluginData: (ns, key, value) => { data[`${ns}:${key}`] = value; },
    swapComponent: (next) => build(instance, next),
    setProperties: (update) => {
      Object.entries(update).forEach(([key, value]) => {
        instance.componentProperties[key].value = value;
        instance.children.forEach((child) => {
          if (child.componentPropertyReferences && child.componentPropertyReferences.characters === key) child.characters = value;
        });
      });
    },
  };
  if (children) {
    instance.children = children;
    children.forEach((child) => { child.parent = instance; });
  }
  build(instance, component);
  if (Object.keys(props).length) instance.setProperties(props);
  instance.children.forEach((child) => { if (texts[child.name] !== undefined) child.characters = texts[child.name]; });
  return instance;
}

function pluginData() {
  const data = {};
  return {
    getSharedPluginData: (ns, key) => data[`${ns}:${key}`] || '',
    setSharedPluginData: (ns, key, value) => { data[`${ns}:${key}`] = value; },
  };
}

function frame(name, children, extra = {}) {
  const node = {
    type: 'FRAME', id: `f${nextId++}`, name, visible: true, children,
    explicitVariableModes: {},
    setExplicitVariableModeForCollection(collection, modeId) { node.explicitVariableModes[collection.id] = modeId; },
    clearExplicitVariableModeForCollection(collection) { delete node.explicitVariableModes[collection.id]; },
    ...pluginData(),
    ...extra,
  };
  children.forEach((child) => { child.parent = node; });
  return node;
}

// Text styles and the semantic-typography collection (sites/apps modes).
const styles = {};
const typographyCollection = { id: 'VC:typography', key: 'ff5821a7101605fba64a4b53072439079578bf7a', name: 'semantic-typography', modes: [{ name: 'sites', modeId: '1:2' }, { name: 'apps', modeId: '1:3' }] };
const variables = { 'V:fontSize': { id: 'V:fontSize', variableCollectionId: typographyCollection.id } };

function makeStyle({ key, name, bound = false, remote = true }) {
  const style = {
    id: `S:${key}`, key, name, remote, type: 'TEXT',
    fontName: { family: 'Ubuntu Sans', style: 'Regular' },
    boundVariables: bound ? { fontSize: { type: 'VARIABLE_ALIAS', id: 'V:fontSize' } } : {},
  };
  styles[style.id] = style;
  registry.styles[key] = style;
  return style;
}

function makeText(style, characters, extra = {}) {
  const node = {
    type: 'TEXT', id: `t${nextId++}`, name: characters, visible: true, characters,
    fontName: { family: 'Ubuntu', style: 'Regular' }, fontSize: 16,
    textStyleId: style ? style.id : '',
    async setTextStyleIdAsync(id) { node.textStyleId = id; },
    ...pluginData(),
    ...extra,
  };
  return node;
}

const figma = {
  mixed: Symbol('mixed'),
  loadFontAsync: async () => {},
  importComponentSetByKeyAsync: async (key) => {
    if (!registry.sets[key]) throw new Error(`No set ${key}`);
    return registry.sets[key];
  },
  importComponentByKeyAsync: async (key) => {
    if (!registry.components[key]) throw new Error(`No component ${key}`);
    return registry.components[key];
  },
  getStyleByIdAsync: async (id) => styles[id] || null,
  importStyleByKeyAsync: async (key) => {
    if (!registry.styles[key]) throw new Error(`No style ${key}`);
    return registry.styles[key];
  },
  variables: {
    getVariableByIdAsync: async (id) => variables[id] || null,
    getVariableCollectionByIdAsync: async (id) => (id === typographyCollection.id ? typographyCollection : null),
  },
};

// --------------------------------------------------- fixtures (real keys)

const variantDef = (options) => ({ type: 'VARIANT', variantOptions: options });
const product = (axes) => Object.entries(axes).reduce((rows, [prop, values]) => rows.flatMap((row) => values.map((value) => ({ ...row, [prop]: value }))), [{}]);

const vanillaButton = makeSet({
  key: 'f7e449db274fa107ae430a084d257a78454e38b1', name: 'Button',
  defs: {
    'Text#77:10': { type: 'TEXT', defaultValue: 'Text' },
    'Show icon left#98:20': { type: 'BOOLEAN', defaultValue: false },
    Type: variantDef(['Default', 'Brand', 'Primary', 'Negative', 'Base']),
    State: variantDef(['Default', 'Disabled']),
    Size: variantDef(['Default', 'Dense', 'Small']),
  },
  variants: product({ Type: ['Default', 'Brand', 'Primary', 'Negative', 'Base'], State: ['Default', 'Disabled'], Size: ['Default', 'Dense', 'Small'] })
    .map((props) => ({ props, texts: [{ name: 'Text', ref: 'Text#77:10' }] })),
});

makeSet({
  key: 'f49ed63df048235081f956b4772187ae8457bb62', name: 'Button',
  defs: {
    'Show icon#2260:0': { type: 'BOOLEAN', defaultValue: false },
    State: variantDef(['Default', 'Disabled']),
    Hierarchy: variantDef(['Primary', 'Secondary', 'Tertiary']),
    Semantic: variantDef(['Neutral', 'Constructive', 'Destructive', 'Branded']),
    Size: variantDef(['Default', 'Dense']),
  },
  variants: product({ State: ['Default', 'Disabled'], Hierarchy: ['Primary', 'Secondary', 'Tertiary'], Semantic: ['Neutral', 'Constructive', 'Destructive', 'Branded'], Size: ['Default', 'Dense'] })
    .map((props) => ({ props, texts: [{ name: 'Text', characters: 'Text' }] })),
});

const chipDefs = { Semantic: variantDef(['Neutral', 'Success', 'Error', 'Information', 'Warning']), Dense: variantDef(['True', 'False']) };
const chipTexts = [{ name: 'Key', characters: 'Key' }, { name: 'Value', characters: 'Value' }];
const vanillaChip = makeSet({
  key: '97abebbbd90f449cf6b697d35d1e21b16b3bc7c6', name: 'Chip',
  defs: { Variant: variantDef(['Default', 'Read-only']), Color: variantDef(['Gray', 'Green']), Size: variantDef(['Default', 'Dense']) },
  variants: product({ Variant: ['Default', 'Read-only'], Color: ['Gray', 'Green'], Size: ['Default', 'Dense'] }).map((props) => ({ props, texts: chipTexts })),
});
makeSet({ key: '1535f59e1e3cfa76763deb892063bf7bbd82c745', name: 'Chip', defs: chipDefs, variants: product({ Semantic: ['Neutral', 'Success'], Dense: ['True', 'False'] }).map((props) => ({ props, texts: chipTexts })) });
makeSet({ key: 'bb5be29295f64364ac2902171813f949fe8f92dc', name: 'Tag', defs: chipDefs, variants: product({ Semantic: ['Neutral', 'Success'], Dense: ['False', 'True'] }).map((props) => ({ props, texts: chipTexts })) });

const vanillaInputLabel = makeComponent({
  key: '669af330ee6a7f37f9027f073618f4657a6b95c3', name: 'Input + label',
  defs: { 'Label#2367:55': { type: 'TEXT', defaultValue: 'Label' }, '↳ Description#2367:56': { type: 'TEXT', defaultValue: 'Description' } },
  texts: [{ name: 'Label', ref: 'Label#2367:55' }, { name: 'Input text', characters: 'Text' }, { name: 'Description', ref: '↳ Description#2367:56' }],
});
// Pragma Text field: label and value live in nested instances, bound to their own props.
makeSet({
  key: 'f7deacdc43e796226e36dcf5ae484dac9677d883', name: 'Text field',
  defs: { '↳ Helper text#4609:3': { type: 'TEXT', defaultValue: 'Helper text' }, Layout: variantDef(['Stacked']) },
  variants: [{ props: { Layout: 'Stacked' }, texts: [{ name: 'Field label', characters: 'Label', ref: 'Text#nested:1' }, { name: 'Value', characters: 'Value', ref: 'Text#nested:2' }, { name: 'Helper', ref: '↳ Helper text#4609:3' }] }],
});
const vanillaRule = makeSet({ key: '24557d4ece50e1cc184a272bed5d5aaa24aa663f', name: 'Rule', defs: { Type: variantDef(['Muted']) }, variants: [{ props: { Type: 'Muted' }, texts: [] }] });
const pragmaTag = registry.sets.bb5be29295f64364ac2902171813f949fe8f92dc;
const unknownRemote = makeComponent({ key: 'deadbeef', name: 'Mystery', texts: [] });
const legacyUnmapped = makeComponent({ key: 'legacy-unmapped', name: 'Old thing', texts: [] });
const localWizard = makeComponent({ key: 'local-wizard', name: 'Wizard step', remote: false, texts: [] });


const tabDefs = { 'Text#1001:2': { type: 'TEXT', defaultValue: 'Text' }, State: variantDef(['Default', 'Hover', 'Active']) };
const tabVariants = ['Default', 'Hover', 'Active'].map((State) => ({ props: { State }, texts: [{ name: 'Text', ref: 'Text#1001:2' }] }));
const vanillaTab = makeSet({ key: '0a96b40cef36ecaf0036e8cc8e230af236251212', name: 'Tab', defs: tabDefs, variants: tabVariants });
const pragmaTab = makeSet({ key: 'd1797ac332dd2dff2c753fececf298fe0bf57cd0', name: 'Tab', defs: tabDefs, variants: tabVariants });
const vanillaTabs = makeComponent({ key: 'cb3bb22635efce6662a108aecc273db2ad01eb35', name: 'Tabs', slot: true });
const pragmaTabs = makeComponent({ key: '2b0025b72830ca64bd86eca0600ea659b1af012b', name: 'Tabs', slot: true });
const unknownSearch = makeComponent({ key: 'unknown-search-copy', name: 'Search', texts: [] });
// Vanilla Assets icon (not catalogued) and an EDGE brand logo, matched by name rules.
const vanillaUnitsIcon = makeComponent({ key: 'bb137ebe82c55ad16eab93becfa35acf58dc353a', name: 'units', texts: [] });
const brandJujuLogo = makeComponent({ key: '6a40bd2f38d3f85451e828678ae2c7f5cb87d20e', name: 'Canonical Juju logo', texts: [] });
const tableWithText = makeComponent({ key: 'legacy-table-copy', name: 'Table', texts: [{ name: 'Header', characters: 'Name' }] });
const pragmaUnits = makeComponent({ key: 'a0a473a4d38c4c0be2dd38ec7a96bfd345334b8d', name: 'units', texts: [] });
const pragmaJujuLogo = makeSet({ key: 'fa0142f12b07c736a3d4d0b99b6581752935c608', name: 'Canonical Juju logo', defs: { Type: variantDef(['Logo', 'Symbol']) }, variants: [{ props: { Type: 'Logo' }, texts: [] }, { props: { Type: 'Symbol' }, texts: [] }] });
makeSet({ key: '84c58c4b2a90aca29a1daeedd6ae90c088180756', name: 'Search', defs: { State: variantDef(['Default']) }, variants: [{ props: { State: 'Default' }, texts: [] }] });

const vanillaParagraph = makeStyle({ key: 'd18ac6ee8a6bb9ecefbf42c0375d9f549eb8e8ff', name: 'p/default' });
const vanillaH1 = makeStyle({ key: '10d9725a1146d63af950d7a8005b0bfb008ffed8', name: 'headings/h1' });
const vanillaLink = makeStyle({ key: 'dc95ed0605659316db38d880110a295ae233add1', name: 'link/default' });
const pragmaPrimary = makeStyle({ key: '63c00d6cb1e09cd5566ee355170a8612bcefb4f3', name: 'text/primary/root', bound: true });
const pragmaHeading1 = makeStyle({ key: '649d920d1004e4e4f64a578f582dfe307ed25f05', name: 'heading/1/root', bound: true });
const strangerStyle = makeStyle({ key: 'stranger-style', name: 'body/odd' });
// Pragma style that no mapping targets; recognised through its variable binding.
const pragmaHeading3 = makeStyle({ key: 'd3ec6144dc82945c70f55470ae9697eba15c1c63', name: 'heading/3/root', bound: true });

module.exports = {
  figma, registry, makeSet, makeComponent, makeInstance, makeText, frame, typographyCollection,
  vanillaButton, vanillaChip, vanillaInputLabel, vanillaRule, pragmaTag, unknownRemote, legacyUnmapped, localWizard,
  vanillaTab, pragmaTab, vanillaTabs, pragmaTabs, unknownSearch,
  vanillaUnitsIcon, brandJujuLogo, tableWithText, pragmaUnits, pragmaJujuLogo,
  vanillaParagraph, vanillaH1, vanillaLink, pragmaPrimary, pragmaHeading1, strangerStyle, pragmaHeading3,
};
