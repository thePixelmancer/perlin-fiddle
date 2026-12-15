import { getScript, setScript, refreshEditor } from "./codemirror-setup.js";
import { copyWithFeedback, flashButton } from "./utils.js";

// Listed explicitly because GitHub Pages cannot serve directory listings.
const EXAMPLE_FIDDLES = [
  "damascus.js",
  "hex_grid.js",
  "lunar_surface.js",
  "minecraft_world.js",
  "mountain_slopes.js",
  "ridges.js",
  "scattered_islands.js",
  "shaded_mountain.js",
  "skylands.js",
  "terrain.js",
  "voronoi.js",
];

const ACTIVE_TAB_CLASSES = ["text-cyan-400", "border-cyan-400"];
const INACTIVE_TAB_CLASSES = ["text-gray-400", "border-transparent"];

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
    button.classList.add(...(isActive ? ACTIVE_TAB_CLASSES : INACTIVE_TAB_CLASSES));
    button.classList.remove(...(isActive ? INACTIVE_TAB_CLASSES : ACTIVE_TAB_CLASSES));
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
  // Code without setup/column/block functions is a bare block script, so top-level `return` has to parse. Names are kept so the code still reads as the original.
  const result = await Terser.minify(code, { parse: { bare_returns: true }, mangle: false, format: { comments: false } });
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
