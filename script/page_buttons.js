import { getScript, setScript, refreshEditor } from "./codemirror-setup.js";
import { copyWithFeedback, flashButton } from "./utils.js";

// Listed explicitly because GitHub Pages cannot serve directory listings.
const EXAMPLE_FIDDLES = [
  "benchmark_functions.js",
  "benchmark_object.js",
  "lunar_surface.js",
  "minecraft_world.js",
  "noise_techniques.js",
  "skylands.js",
  "terrain.js",
  "terrain_object.js",
  "voronoi.js",
];

// ---------------------------------------------------------------------------
// Tabs
// ---------------------------------------------------------------------------
const codeInput = document.getElementById("code-input");
const documentation = document.getElementById("documentation");
const settingsPanel = document.getElementById("settings");
const tabPanels = { editor: codeInput, settings: settingsPanel, documentation };
let documentationLoaded = false;

async function loadDocumentation() {
  try {
    const response = await fetch("./documentation.html");
    if (!response.ok) throw new Error(response.statusText);

    const doc = new DOMParser().parseFromString(await response.text(), "text/html");
    documentation.innerHTML = doc.body.innerHTML;
    documentationLoaded = true;
  } catch (error) {
    console.error("Error loading documentation:", error);
    documentation.innerHTML = "<p class='p-6 text-red-400'>Error loading documentation.</p>";
  }
}

function selectTab(tabName) {
  for (const button of document.querySelectorAll(".tab-button")) {
    const isActive = button.dataset.tab === tabName;
    button.classList.toggle("is-active", isActive);
    button.setAttribute("aria-selected", isActive);
  }

  for (const [name, panel] of Object.entries(tabPanels)) {
    panel.classList.toggle("hidden", name !== tabName);
  }

  if (tabName === "editor") refreshEditor();
  if (tabName === "documentation" && !documentationLoaded) loadDocumentation();
}

document.getElementById("tabs").addEventListener("click", (event) => {
  const tabButton = event.target.closest(".tab-button");
  if (tabButton) selectTab(tabButton.dataset.tab);
});

// ---------------------------------------------------------------------------
// Resizable side panel (wide layouts only)
// ---------------------------------------------------------------------------
const PANEL_WIDTH_KEY = "perlin-fiddle-panel-width";
const sidePanel = document.getElementById("right-panel");
const splitter = document.getElementById("splitter");
const workspace = document.getElementById("workspace");

function setPanelWidth(pixels) {
  const available = workspace.clientWidth;
  const clamped = Math.min(Math.max(pixels, 320), available * 0.75);
  sidePanel.style.setProperty("--panel-width", `${clamped}px`);
  return clamped;
}

const savedWidth = parseFloat(localStorage.getItem(PANEL_WIDTH_KEY));
if (Number.isFinite(savedWidth)) setPanelWidth(savedWidth);

splitter.addEventListener("pointerdown", (event) => {
  splitter.setPointerCapture(event.pointerId);
  splitter.classList.add("is-dragging");
  document.body.classList.add("is-resizing");
});
splitter.addEventListener("pointermove", (event) => {
  if (!splitter.hasPointerCapture(event.pointerId)) return;
  setPanelWidth(workspace.getBoundingClientRect().right - event.clientX);
});
splitter.addEventListener("pointerup", (event) => {
  splitter.releasePointerCapture(event.pointerId);
  splitter.classList.remove("is-dragging");
  document.body.classList.remove("is-resizing");
  localStorage.setItem(PANEL_WIDTH_KEY, String(sidePanel.offsetWidth));
  refreshEditor();
});
splitter.addEventListener("keydown", (event) => {
  const step = event.key === "ArrowLeft" ? 24 : event.key === "ArrowRight" ? -24 : 0;
  if (!step) return;
  localStorage.setItem(PANEL_WIDTH_KEY, String(setPanelWidth(sidePanel.offsetWidth + step)));
  event.preventDefault();
});

// ---------------------------------------------------------------------------
// Layers menu closes when clicking elsewhere or pressing Escape
// ---------------------------------------------------------------------------
const layersMenu = document.getElementById("layers-menu");
document.addEventListener("pointerdown", (event) => {
  if (!layersMenu.contains(event.target)) layersMenu.open = false;
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") layersMenu.open = false;
});

// ---------------------------------------------------------------------------
// Examples
// ---------------------------------------------------------------------------
const exampleSelect = document.getElementById("exampleSelect");

function toDisplayName(fileName) {
  return fileName
    .replace(".js", "")
    .replaceAll("_", " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

for (const fileName of EXAMPLE_FIDDLES) {
  exampleSelect.add(new Option(toDisplayName(fileName), fileName));
}

exampleSelect.addEventListener("change", async () => {
  const fileName = exampleSelect.value;
  if (!fileName) return;

  try {
    const response = await fetch(`./fiddles/${fileName}`);
    if (!response.ok) throw new Error(response.statusText);
    setScript(await response.text());
  } catch (error) {
    console.error("Error loading example:", error);
    alert(`Failed to load example: ${error.message}`);
  } finally {
    exampleSelect.value = "";
  }
});

// ---------------------------------------------------------------------------
// Copy code - copies the whole script minified and without comments.
// ---------------------------------------------------------------------------
const TERSER_URL = "https://cdn.jsdelivr.net/npm/terser@5.31.6/dist/bundle.min.js";
let terserPromise = null;

/** Terser is large, so it is only fetched the first time a copy button is used. */
function loadTerser() {
  if (window.Terser) return Promise.resolve(window.Terser);

  terserPromise ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = TERSER_URL;
    script.onload = () => resolve(window.Terser);
    script.onerror = () => {
      terserPromise = null;
      reject(new Error("Failed to load the minifier"));
    };
    document.head.append(script);
  });
  return terserPromise;
}

async function minifyScript(code) {
  if (!code.trim()) return "";

  const Terser = await loadTerser();
  // The code is a module (`export const TERRAIN`), so it is parsed as one. It is not compressed: TERRAIN is the
  // only thing the worker reads, and compressing could drop a `const TERRAIN` that is not exported.
  const result = await Terser.minify(code, { module: true, compress: false, mangle: false, format: { comments: false } });
  return result.code;
}

document.getElementById("copy-script-button").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  try {
    copyWithFeedback(button, await minifyScript(getScript()));
  } catch (error) {
    console.error("Failed to minify code:", error);
    flashButton(button, "Failed");
  }
});
