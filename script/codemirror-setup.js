import { copyWithFeedback, getWorldSeed, parseWorldSeed } from "./utils.js";

// CodeMirror is loaded globally from the CDN scripts in index.html.

// Autocomplete hints for the sandbox API
const customHints = [
  { text: "q.noise(v.originx, v.originz)", displayText: "q.noise(x, z) - 2D simplex noise" },
  { text: "math.random(min,max)", displayText: "math.random(min, max) - Random number between min and max" },
  { text: "math.random_integer(min,max)", displayText: "math.random_integer(min, max) - Random integer between min and max" },
  { text: "math.lerp(start, stop, t)", displayText: "math.lerp(start, stop, 0 to 1) - Linear interpolation" },
  { text: "math.lerprotate(start, stop, t)", displayText: "math.lerprotate(start, stop, 0 to 1) - Linear interpolation for angles" },
  { text: "math.abs(value)", displayText: "math.abs(value) - Absolute value" },
  { text: "math.sin(value)", displayText: "math.sin(value) - Sine function" },
  { text: "math.cos(value)", displayText: "math.cos(value) - Cosine function" },
  { text: "math.clamp(value, min, max)", displayText: "math.clamp(value, min, max) - Clamp value between min and max" },
  { text: "math.ceil(value)", displayText: "math.ceil(value) - Round up to nearest integer" },
  { text: "math.floor(value)", displayText: "math.floor(value) - Round down to nearest integer" },
  { text: "math.trunc(value)", displayText: "math.trunc(value) - Truncate decimal part" },
  { text: "math.round(value)", displayText: "math.round(value) - Round to nearest integer" },
  { text: "math.mod(value, denominator)", displayText: "math.mod(value, denominator) - Modulo operation" },
  { text: "math.pow(base, exponent)", displayText: "math.pow(base, exponent) - Power function" },
  { text: "math.sqrt(value)", displayText: "math.sqrt(value) - Square root" },
  { text: "math.exp(value)", displayText: "math.exp(value) - Exponential function" },
  { text: "math.pi", displayText: "math.pi - Pi constant (π)" },
  { text: "math.max(a, b)", displayText: "math.max(a, b) - Maximum of two values" },
  { text: "math.min(a, b)", displayText: "math.min(a, b) - Minimum of two values" },
  { text: "math.min_angle(value)", displayText: "math.min_angle(value) - Normalize angle to -π to π range" },
  { text: "math.asin(value)", displayText: "math.asin(value) - Arc sine" },
  { text: "math.acos(value)", displayText: "math.acos(value) - Arc cosine" },
  { text: "math.atan(value)", displayText: "math.atan(value) - Arc tangent" },
  { text: "math.atan2(y, x)", displayText: "math.atan2(y, x) - Arc tangent of y/x" },
  { text: "math.die_roll(num, low, high)", displayText: "math.die_roll(num, low, high) - Average of num random rolls" },
  { text: "math.die_roll_integer(num, low, high)", displayText: "math.die_roll_integer(num, low, high) - Average of num random integer rolls" },
  { text: "math.hermite_blend(value)", displayText: "math.hermite_blend(0 to 1) - Smooth step interpolation" },
  { text: "math.ln(value)", displayText: "math.ln(value) - Natural logarithm" },
  { text: "v.chunkx", displayText: "chunkx - Chunk X index, available in chunk() and later" },
  { text: "v.chunkz", displayText: "chunkz - Chunk Z index, available in chunk() and later" },
  { text: "v.originx", displayText: "originx - Column/block X position (chunk corner in chunk())" },
  { text: "v.originy", displayText: "originy - Block Y position (up), blocks() only" },
  { text: "v.originz", displayText: "originz - Column/block Z position (chunk corner in chunk())" },
  { text: "return false;", displayText: "return false - Skip this chunk (in chunk())" },
  { text: "return 0;", displayText: "return 0 - Skip this column (column() must return 1 or 0)" },
  { text: "export const TERRAIN = {\n  setup() {\n    \n  },\n  column() {\n    \n    return 1;\n  },\n  blocks() {\n    \n  },\n};", displayText: "export const TERRAIN - Terrain as functions (JavaScript)" },
  { text: 'export const TERRAIN = {\n  setup: ["v.height = 64;"],\n  column: ["return 1;"],\n  blocks: [\n    { condition: "v.originy <= v.height", places_block: "minecraft:stone" },\n  ],\n};', displayText: "export const TERRAIN - Terrain as Molang text (also works in the game)" },
  { text: 'chunk() {\n    \n  },', displayText: "chunk() - Runs once per chunk, after setup()" },
  { text: '{ condition: "v.originy <= v.height", places_block: "minecraft:stone" },', displayText: "{ condition, places_block } - Block rule: the first rule whose condition is true wins" },
  { text: 'return "minecraft:stone";', displayText: 'return "minecraft:stone" - Block by name (see script/blocks.js)' },
  { text: '"minecraft:water"', displayText: "minecraft:water - Transparent water block" },
  { text: "return null;", displayText: "return null - Air (any falsy value is air)" },
  { text: "return", displayText: "return - { r, g, b } color, any other truthy value is solid white, falsy is air" },
];

CodeMirror.registerHelper("hint", "customHint", (cm) => {
  const cursor = cm.getCursor();
  const token = cm.getTokenAt(cursor);
  const currentWord = token.string.trim().toLowerCase();

  const filteredHints = customHints.filter((hint) => hint.text.toLowerCase().includes(currentWord));

  return {
    list: filteredHints.length > 0 ? filteredHints : customHints,
    from: CodeMirror.Pos(cursor.line, token.start),
    to: CodeMirror.Pos(cursor.line, cursor.ch),
  };
});

// Combine JavaScript and custom hints
CodeMirror.registerHelper("hint", "javascriptCustom", (cm, options) => {
  const jsHints = CodeMirror.hint.javascript(cm, options);
  const customHintsResult = CodeMirror.hint.customHint(cm, options);

  if (!jsHints) return customHintsResult;

  return {
    list: jsHints.list.concat(customHintsResult.list),
    from: jsHints.from,
    to: jsHints.to,
  };
});

// Default starting code
const defaultCode = `// TERRAIN describes the terrain. Here its parts are functions that run as JavaScript, which is handy
// for experimenting. To get terrain you can copy into the Minecraft addon, write setup, column and
// the blocks rules as Molang text instead (see the Terrain Object example).
export const TERRAIN = {
  // setup(): runs once per chunk before generation. Store constants on v and every column starts with a copy of them.
  setup() {
    v.sea_level = 62;
    v.scale = 0.01;
  },

  // column(): runs once for every X/Z column, before its blocks are generated.
  // v.originx and v.originz are the column's position. Do the X/Z-only work here
  // (noise, heights, biomes) and store it on v for blocks().
  // Return 1 to generate the column, or 0 to skip it (it stays empty).
  column() {
    v.height = math.floor(
      64 + q.noise(v.originx * v.scale, v.originz * v.scale) * 24
         + q.noise(v.originx * v.scale * 4, v.originz * v.scale * 4) * 4
    );
    return 1;
  },

  // blocks(): runs for every block in the column, from the bottom of the world to the top.
  // v is shared with column(); v.originy is the block's height (Y is up).
  // Return a block name like "minecraft:stone" (see script/blocks.js), a { r, g, b } color (0-1)
  // for a custom colored block, any other truthy value for a white block, or a falsy value
  // (null, false...) for air.
  blocks() {
    v.depth = v.height - v.originy; // blocks below the surface

    // Above the ground: water up to sea level, air otherwise.
    if (v.depth < 0) {
      return v.originy <= v.sea_level ? "minecraft:water" : null;
    }

    // Per-block variation makes individual voxels easy to see.
    v.shade = 0.92 + 0.08 * q.noise(v.originx * 0.9 + v.originy * 7.3, v.originz * 0.9);

    if (v.depth === 0) {
      return v.height <= v.sea_level + 1
        ? { r: 0.85 * v.shade, g: 0.8 * v.shade, b: 0.55 * v.shade } // sand
        : { r: 0.3 * v.shade, g: 0.65 * v.shade, b: 0.25 * v.shade }; // grass
    }
    if (v.depth < 4) return { r: 0.5 * v.shade, g: 0.35 * v.shade, b: 0.22 * v.shade }; // dirt
    return { r: 0.5 * v.shade, g: 0.5 * v.shade, b: 0.52 * v.shade }; // stone
  },
};`;

// Code saved before the setup/column/block functions was a column script and a block script,
// each in its own editor and storage key. The block script kept the original key.
const COLUMN_STORAGE_KEY = "perlin-fiddle-column-code";
const BLOCK_STORAGE_KEY = "perlin-fiddle-code";
const STORAGE_KEY = "perlin-fiddle-script";

const indentLines = (code) =>
  code
    .split("\n")
    .map((line) => (line ? `  ${line}` : line))
    .join("\n");

/** Turn the old two-script format into one script that declares column() and block(). */
function combineLegacyScripts(columnCode, blockCode) {
  const functions = [];
  if (columnCode?.trim()) functions.push(`function column() {\n${indentLines(columnCode.trim())}\n  return 1;\n}`);
  functions.push(`function block() {\n${indentLines((blockCode ?? "").trim())}\n}`);
  return functions.join("\n\n");
}

/**
 * Code from before TERRAIN is a set of setup/chunk/column/block functions, or a bare block script. When it is
 * loaded into the editor it gets the TERRAIN object that lists them, with block() renamed to blocks(), so that
 * saved work and old links keep running. Code that already defines TERRAIN is left alone.
 */
function upgradeToTerrain(code) {
  if (/\bTERRAIN\b/.test(code)) return code;

  const hasFunctions = /\bfunction\s+(setup|chunk|column|block)\s*\(/.test(code);
  const source = hasFunctions ? code.replace(/\bfunction\s+block\s*\(/, "function blocks(") : `function blocks() {\n${indentLines(code.trim())}\n}`;
  const names = ["setup", "chunk", "column"].filter((name) => new RegExp(`\\bfunction\\s+${name}\\s*\\(`).test(source));
  return `export const TERRAIN = { ${[...names, "blocks"].join(", ")} };\n\n${source}`;
}

function getSaved(key) {
  try {
    return localStorage.getItem(key);
  } catch (error) {
    console.warn("Failed to load saved code:", error);
    return null;
  }
}

function save(key, code) {
  try {
    localStorage.setItem(key, code);
  } catch (error) {
    console.warn("Failed to save code:", error);
  }
}

const encodeCode = (code) => btoa(encodeURIComponent(code));

function decodeCode(encoded) {
  if (!encoded) return null;
  try {
    return decodeURIComponent(atob(encoded));
  } catch (error) {
    console.error("Failed to decode code from URL:", error);
    return null;
  }
}

function generateShareLink(code, worldSeed) {
  const params = new URLSearchParams({ script: encodeCode(code), seed: String(worldSeed) });
  return `${window.location.origin}${window.location.pathname}?${params}`;
}

function loadShareStateFromURL() {
  const params = new URLSearchParams(window.location.search);
  const seedParam = params.get("seed");
  const columnCode = decodeCode(params.get("column"));
  const blockCode = decodeCode(params.get("code"));

  // Links from before the setup/column/block functions carry separate column and block scripts.
  const legacyCode = columnCode !== null || blockCode !== null ? combineLegacyScripts(columnCode, blockCode) : null;

  return {
    code: decodeCode(params.get("script")) ?? legacyCode,
    worldSeed: seedParam !== null ? parseWorldSeed(seedParam) : null,
  };
}

/** Initial editor content, in priority order: shared link, saved code, saved pre-function code, default code. */
function loadInitialCode() {
  const { code, worldSeed } = loadShareStateFromURL();

  if (worldSeed !== null) {
    const worldSeedInput = document.getElementById("worldSeedInput");
    if (worldSeedInput) worldSeedInput.value = String(worldSeed);
  }

  if (code !== null || worldSeed !== null) {
    // Drop the share parameters so a refresh falls back to the saved code.
    window.history.replaceState({}, document.title, window.location.pathname);
  }

  if (code !== null) return upgradeToTerrain(code);

  const saved = getSaved(STORAGE_KEY);
  if (saved !== null) return upgradeToTerrain(saved);

  const savedBlock = getSaved(BLOCK_STORAGE_KEY);
  if (savedBlock !== null) return upgradeToTerrain(combineLegacyScripts(getSaved(COLUMN_STORAGE_KEY), savedBlock));

  return defaultCode;
}

const editor = CodeMirror(document.getElementById("code-editor"), {
  mode: "javascript",
  theme: "material-darker",
  lineNumbers: true,
  lineWrapping: true,
  matchBrackets: true,
  autoCloseBrackets: true,
  indentUnit: 2,
  tabSize: 2,
  styleActiveLine: true,
  value: loadInitialCode(),
  extraKeys: {
    "Ctrl-Space": (cm) => cm.showHint({ hint: CodeMirror.hint.customHint, completeSingle: false }),
  },
  hintOptions: {
    hint: CodeMirror.hint.javascriptCustom,
    completeSingle: false,
  },
});

editor.on("change", () => save(STORAGE_KEY, editor.getValue()));
save(STORAGE_KEY, editor.getValue());

const resizeEditor = () => editor.setSize(null, "100%");
window.addEventListener("resize", resizeEditor);
resizeEditor();

export const getScript = () => editor.getValue();

export const setScript = (code) => editor.setValue(code);

export const onScriptChange = (callback) => editor.on("change", callback);

/** The editor measures itself wrongly while hidden, so refresh it when its tab is shown. */
export const refreshEditor = () => editor.refresh();

document.getElementById("share-button")?.addEventListener("click", (event) => {
  copyWithFeedback(event.currentTarget, generateShareLink(getScript(), getWorldSeed()));
});
