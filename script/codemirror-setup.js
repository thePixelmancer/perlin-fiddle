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
  { text: "v.originx", displayText: "originx - Origin X position" },
  { text: "v.originz", displayText: "originz - Origin Z position" },
  { text: "return", displayText: "return - Value to display per pixel" },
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
const defaultCode = `// Generate a simple noise pattern
// Try modifying this code to create different patterns!

v.noise = q.noise(v.originx * 0.01, v.originz * 0.01);

// Return RGB color object
return v.noise > 0
  ? { 
      r: 0.55 + 0.45 * v.noise, 
      g: 0.55 + 0.45 * v.noise, 
      b: 0.55 + 0.45 * v.noise 
    }
  : { 
      r: 0.2, 
      g: 0.4 + 0.6 * -v.noise, 
      b: 1.0 + 0.0 * -v.noise 
    };`;

const STORAGE_KEY = "perlin-fiddle-code";

function getSavedCode() {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch (error) {
    console.warn("Failed to load saved code:", error);
    return null;
  }
}

function saveCode(code) {
  try {
    localStorage.setItem(STORAGE_KEY, code);
  } catch (error) {
    console.warn("Failed to save code:", error);
  }
}

function generateShareLink(code, worldSeed) {
  const params = new URLSearchParams({ code: btoa(encodeURIComponent(code)), seed: String(worldSeed) });
  return `${window.location.origin}${window.location.pathname}?${params}`;
}

function loadShareStateFromURL() {
  const params = new URLSearchParams(window.location.search);
  const encodedCode = params.get("code");
  const seedParam = params.get("seed");

  let code = null;
  if (encodedCode) {
    try {
      code = decodeURIComponent(atob(encodedCode));
    } catch (error) {
      console.error("Failed to decode code from URL:", error);
    }
  }

  return { code, worldSeed: seedParam !== null ? parseWorldSeed(seedParam) : null };
}

/** Initial editor content, in priority order: shared link, saved code, default code. */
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

  return code ?? getSavedCode() ?? defaultCode;
}

export const editor = CodeMirror(document.getElementById("code-input"), {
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

const resizeEditor = () => editor.setSize(null, "100%");
window.addEventListener("resize", resizeEditor);
resizeEditor();

editor.on("change", () => saveCode(editor.getValue()));

document.getElementById("share-button")?.addEventListener("click", (event) => {
  const shareLink = generateShareLink(editor.getValue(), getWorldSeed());
  copyWithFeedback(event.currentTarget, shareLink);
});
