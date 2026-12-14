import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { editor } from "./codemirror-setup.js";
import ChunkWorkerPool from "./chunk-worker-pool.js";
import { getWorldSeed } from "./utils.js";

/**
 * Infinite, lazily-generated voxel world.
 *
 * The world is split into CHUNK_SIZE x CHUNK_SIZE columns spanning the whole
 * configured Y range. Chunks around the camera target are generated on a worker
 * pool (the user script runs once per block, results come back as a ready-made
 * mesh) and kept as three.js meshes. Chunks that drift far from the target are
 * disposed and regenerated on demand.
 */

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------
const CHUNK_SIZE = 16; // Must match CHUNK_SIZE in voxel-worker.js.

const DEFAULT_Y_MIN = -64;
const DEFAULT_Y_MAX = 319;
const MAX_WORLD_HEIGHT = 1024;
const DEFAULT_RENDER_DISTANCE = 4;
const MAX_RENDER_DISTANCE = 24;

// Chunks farther than render distance + this margin (in chunks) from the camera
// target are disposed. The margin stops chunks flickering in and out at the edge.
const EVICTION_MARGIN = 2;
const MAX_GRID_LINES_PER_AXIS = 300;

const BACKGROUND_COLOR = 0x1f2737; // Tailwind bg-gray-800
const FOV = 50;
const INITIAL_TARGET = new THREE.Vector3(8, 64, 8);
const INITIAL_DISTANCE = 150;

const VIEW_DIRECTIONS = {
  top: new THREE.Vector3(0, 1, 0), // Looking straight down, +X to the right and north (-Z) up.
  side: [new THREE.Vector3(0, 0, 1), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, -1), new THREE.Vector3(-1, 0, 0)],
  free: new THREE.Vector3(0.55, 0.6, 0.75),
};
const SIDE_FACING_NAMES = ["north", "west", "south", "east"]; // Direction the camera looks towards.

const VIEW_HINTS = {
  top: "Drag: pan · Wheel: zoom",
  side: "Drag: pan · Wheel: zoom · Click Side again to rotate 90°",
  free: "Drag: orbit · Right-drag: pan · Wheel: zoom",
};

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
const DEFAULT_GRID_Y = 64;
const settings = { renderDistance: DEFAULT_RENDER_DISTANCE, gridSize: 16, gridY: DEFAULT_GRID_Y };

/** Parameters of the active generation run: { id, userInput, worldSeed, yMin, yMax }. */
let currentRun = null;
let runCounter = 0;
// While paused, existing chunks stay on screen but no new ones are requested.
let isPaused = true;

/** Chunk cache keyed by "cx,cz" -> { cx, cz, status: 'pending'|'ready'|'error', mesh }. */
const chunks = new Map();
const inFlight = new Set();
const generationStats = { chunksBuilt: 0, totalMs: 0 };

const view = { mode: "free", sideIndex: 0, projection: "perspective" };

const statusEl = document.getElementById("hud-status");
const infoEl = document.getElementById("hud-info");
let hoveredBlock = null;
statusEl.textContent = "Type code and click Run!";

// ---------------------------------------------------------------------------
// Three.js setup
// ---------------------------------------------------------------------------
// Block colors are authored as final sRGB values, so skip three's color conversions.
THREE.ColorManagement.enabled = false;

const canvasHost = document.querySelector("#canvas > div");
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
renderer.setPixelRatio(window.devicePixelRatio);
canvasHost.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(BACKGROUND_COLOR);

const chunkMaterial = new THREE.MeshBasicMaterial({ vertexColors: true });

const perspectiveCamera = new THREE.PerspectiveCamera(FOV, 1, 0.5, 10000);
const orthographicCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, -10000, 10000);
let orthographicHeight = 100; // World units visible vertically at zoom 1.
let camera = perspectiveCamera;
let controls = null;

function resize() {
  const width = Math.max(1, canvasHost.offsetWidth);
  const height = Math.max(1, canvasHost.offsetHeight);
  const aspect = width / height;

  renderer.setSize(width, height);
  perspectiveCamera.aspect = aspect;
  perspectiveCamera.updateProjectionMatrix();
  updateOrthographicFrustum(aspect);
}

function updateOrthographicFrustum(aspect = perspectiveCamera.aspect) {
  orthographicCamera.top = orthographicHeight / 2;
  orthographicCamera.bottom = -orthographicHeight / 2;
  orthographicCamera.right = (orthographicHeight * aspect) / 2;
  orthographicCamera.left = -(orthographicHeight * aspect) / 2;
  orthographicCamera.updateProjectionMatrix();
}

// ---------------------------------------------------------------------------
// Camera controls
// ---------------------------------------------------------------------------
function createControls(target) {
  controls?.dispose();
  controls = new OrbitControls(camera, renderer.domElement);
  controls.zoomToCursor = true;
  controls.minDistance = 3;
  controls.maxDistance = 4000;
  controls.minZoom = 0.02;
  controls.maxZoom = 60;
  controls.target.copy(target);
  applyControlMode();
  controls.update();
}

/** Top and side views are fixed-angle map views where the left mouse button pans; Free orbits. */
function applyControlMode() {
  const locked = view.mode !== "free";
  controls.enableRotate = !locked;
  controls.mouseButtons.LEFT = locked ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
  controls.touches.ONE = locked ? THREE.TOUCH.PAN : THREE.TOUCH.ROTATE;
}

/** Look at the current target from `direction`, keeping the current distance. */
function setViewDirection(direction) {
  const distance = camera.position.distanceTo(controls.target);
  camera.position.copy(controls.target).addScaledVector(direction.clone().normalize(), distance);
  controls.update();
}

function setViewMode(mode) {
  if (mode === "side") {
    view.sideIndex = view.mode === "side" ? (view.sideIndex + 1) % VIEW_DIRECTIONS.side.length : 0;
  }
  view.mode = mode;
  applyControlMode();
  setViewDirection(mode === "side" ? VIEW_DIRECTIONS.side[view.sideIndex] : VIEW_DIRECTIONS[mode]);
  updateViewButtons();
}

/** Swap between the two cameras while keeping the same target, direction and apparent scale. */
function setProjection(projection) {
  if (projection === view.projection) return;

  const target = controls.target.clone();
  const direction = camera.position.clone().sub(target);
  let distance = direction.length();
  const halfFovTan = Math.tan(THREE.MathUtils.degToRad(FOV / 2));

  if (projection === "orthographic") {
    orthographicHeight = 2 * distance * halfFovTan;
    orthographicCamera.zoom = 1;
    updateOrthographicFrustum();
  } else {
    distance = orthographicHeight / orthographicCamera.zoom / (2 * halfFovTan);
  }

  camera = projection === "orthographic" ? orthographicCamera : perspectiveCamera;
  camera.position.copy(target).addScaledVector(direction.normalize(), distance);
  view.projection = projection;
  createControls(target);
  updateViewButtons();
}

const VIEW_BUTTON_ACTIVE = ["bg-cyan-700", "text-white"];
function updateViewButtons() {
  for (const button of document.querySelectorAll("[data-view]")) {
    const isActive = button.dataset.view === view.mode;
    button.classList.toggle(VIEW_BUTTON_ACTIVE[0], isActive);
    button.classList.toggle(VIEW_BUTTON_ACTIVE[1], isActive);
  }

  const sideButton = document.getElementById("view-side");
  sideButton.textContent = view.mode === "side" ? `Side (${SIDE_FACING_NAMES[view.sideIndex]})` : "Side";
  document.getElementById("projection-toggle").textContent = view.projection === "orthographic" ? "Orthographic" : "Perspective";
  document.getElementById("view-hint").textContent = VIEW_HINTS[view.mode];
}

for (const button of document.querySelectorAll("[data-view]")) {
  button.addEventListener("click", () => setViewMode(button.dataset.view));
}
document.getElementById("projection-toggle").addEventListener("click", () => {
  setProjection(view.projection === "perspective" ? "orthographic" : "perspective");
});

// ---------------------------------------------------------------------------
// Worker pool - chunk generation runs off the main thread so it never blocks rendering.
// ---------------------------------------------------------------------------
const chunkPool = new ChunkWorkerPool(new URL("./voxel-worker.js", import.meta.url));
const MAX_IN_FLIGHT = chunkPool.size * 2;

const chunkKey = (cx, cz) => `${cx},${cz}`;

chunkPool.onChunk = (data) => {
  // Results from a superseded run (code/seed/Y range changed) are stale.
  if (!currentRun || data.runId !== currentRun.id) return;

  const key = chunkKey(data.chunkX, data.chunkZ);
  inFlight.delete(key);
  const entry = chunks.get(key);
  if (!entry) return;

  entry.status = "ready";
  if (data.indices.length > 0) entry.mesh = createChunkMesh(data);

  generationStats.chunksBuilt++;
  generationStats.totalMs += data.elapsed;
  statusEl.textContent = "";
  statusEl.classList.remove("text-red-400");
};

chunkPool.onError = (data) => {
  if (!currentRun || data.runId !== currentRun.id) return;

  const key = chunkKey(data.chunkX, data.chunkZ);
  inFlight.delete(key);
  // Mark as errored so we don't keep retrying a broken chunk every frame.
  const entry = chunks.get(key);
  if (entry) entry.status = "error";

  statusEl.textContent = data.message;
  statusEl.classList.add("text-red-400");
};

function createChunkMesh({ chunkX, chunkZ, positions, colors, faceColors, indices }) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3, true));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.computeBoundingSphere();
  geometry.computeBoundingBox();

  const mesh = new THREE.Mesh(geometry, chunkMaterial);
  mesh.userData.faceColors = faceColors; // Kept off the geometry so it isn't uploaded to the GPU.
  mesh.position.set(chunkX * CHUNK_SIZE, 0, chunkZ * CHUNK_SIZE);
  mesh.updateMatrix();
  mesh.matrixAutoUpdate = false;
  scene.add(mesh);
  return mesh;
}

function disposeChunk(entry) {
  if (!entry.mesh) return;
  scene.remove(entry.mesh);
  entry.mesh.geometry.dispose();
  entry.mesh = null;
}

function clearChunks() {
  for (const entry of chunks.values()) disposeChunk(entry);
  chunks.clear();
  inFlight.clear();
  setHoveredBlock(null);
  generationStats.chunksBuilt = 0;
  generationStats.totalMs = 0;
}

/**
 * Evict chunks far from the camera target, then (unless paused) queue the
 * nearest missing chunks within render distance. In-flight work is capped so
 * a distant request never sits in a worker queue after the camera has moved on.
 */
function updateChunks() {
  if (!currentRun) return;

  const radius = settings.renderDistance;
  const centerX = controls.target.x;
  const centerZ = controls.target.z;
  const centerChunkX = Math.floor(centerX / CHUNK_SIZE);
  const centerChunkZ = Math.floor(centerZ / CHUNK_SIZE);

  const keepRadius = radius + EVICTION_MARGIN;
  for (const [key, entry] of chunks) {
    if (entry.status === "pending") continue;
    if (Math.max(Math.abs(entry.cx - centerChunkX), Math.abs(entry.cz - centerChunkZ)) > keepRadius) {
      disposeChunk(entry);
      chunks.delete(key);
    }
  }

  const slots = MAX_IN_FLIGHT - inFlight.size;
  if (isPaused || slots <= 0) return;

  const missing = [];
  for (let cz = centerChunkZ - radius; cz <= centerChunkZ + radius; cz++) {
    for (let cx = centerChunkX - radius; cx <= centerChunkX + radius; cx++) {
      if (chunks.has(chunkKey(cx, cz))) continue;
      const distance = (cx * CHUNK_SIZE + CHUNK_SIZE / 2 - centerX) ** 2 + (cz * CHUNK_SIZE + CHUNK_SIZE / 2 - centerZ) ** 2;
      if (distance <= (radius + 0.5) ** 2 * CHUNK_SIZE ** 2) missing.push({ cx, cz, distance });
    }
  }
  missing.sort((a, b) => a.distance - b.distance);

  for (const { cx, cz } of missing.slice(0, slots)) {
    const key = chunkKey(cx, cz);
    chunks.set(key, { cx, cz, status: "pending", mesh: null });
    inFlight.add(key);
    chunkPool.requestChunk({
      runId: currentRun.id,
      userInput: currentRun.userInput,
      worldSeed: currentRun.worldSeed,
      chunkX: cx,
      chunkZ: cz,
      yMin: currentRun.yMin,
      yMax: currentRun.yMax,
    });
  }
}

// ---------------------------------------------------------------------------
// Grid overlay - a horizontal grid at a configurable height, following the camera target in X/Z.
// ---------------------------------------------------------------------------
const gridMaterial = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.45, depthTest: false });
const grid = new THREE.LineSegments(new THREE.BufferGeometry(), gridMaterial);
grid.renderOrder = 10;
grid.frustumCulled = false;
scene.add(grid);
let gridBuiltFor = "";

function updateGrid() {
  const size = settings.gridSize;
  grid.visible = size > 0;
  if (!grid.visible) return;

  const extent = settings.renderDistance * CHUNK_SIZE;
  const halfLines = Math.min(Math.ceil(extent / size), MAX_GRID_LINES_PER_AXIS);
  const builtFor = `${size}|${halfLines}`;
  if (builtFor !== gridBuiltFor) {
    const half = halfLines * size;
    const points = [];
    for (let i = -halfLines; i <= halfLines; i++) {
      points.push(i * size, 0, -half, i * size, 0, half, -half, 0, i * size, half, 0, i * size);
    }
    grid.geometry.dispose();
    grid.geometry = new THREE.BufferGeometry();
    grid.geometry.setAttribute("position", new THREE.Float32BufferAttribute(points, 3));
    gridBuiltFor = builtFor;
  }

  // Snap to the grid spacing so lines stay fixed in the world while the target moves.
  grid.position.set(Math.round(controls.target.x / size) * size, settings.gridY, Math.round(controls.target.z / size) * size);
}

// ---------------------------------------------------------------------------
// Hover inspector
// ---------------------------------------------------------------------------
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
let hoverQueued = false;
let lastPointerEvent = null;

// Highlight: a translucent fill plus an outline, slightly larger than the block to avoid z-fighting.
const HIGHLIGHT_SCALE = 1.004;
const highlight = new THREE.Group();
highlight.visible = false;
highlight.renderOrder = 5;
{
  const box = new THREE.BoxGeometry(HIGHLIGHT_SCALE, HIGHLIGHT_SCALE, HIGHLIGHT_SCALE);
  const fill = new THREE.Mesh(box, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.28, depthWrite: false }));
  const outline = new THREE.LineSegments(new THREE.EdgesGeometry(box), new THREE.LineBasicMaterial({ color: 0xffffff }));
  highlight.add(fill, outline);
}
scene.add(highlight);

function setHoveredBlock(block) {
  hoveredBlock = block;
  highlight.visible = block !== null;
  if (block) highlight.position.set(block.x + 0.5, block.y + 0.5, block.z + 0.5);
}

function pickBlock() {
  hoverQueued = false;
  const event = lastPointerEvent;
  if (!event || event.buttons !== 0) {
    setHoveredBlock(null);
    return;
  }

  const rect = renderer.domElement.getBoundingClientRect();
  pointer.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
  raycaster.setFromCamera(pointer, camera);

  const meshes = [];
  for (const entry of chunks.values()) if (entry.mesh) meshes.push(entry.mesh);
  const hit = raycaster.intersectObjects(meshes, false)[0];
  if (!hit) {
    setHoveredBlock(null);
    return;
  }

  // Step half a block back along the face normal so the point lands inside the block that was hit.
  // Each face is a quad of two triangles, and the worker stored one unshaded color per quad.
  const faceColors = hit.object.userData.faceColors;
  const colorOffset = (hit.faceIndex >> 1) * 3;
  setHoveredBlock({
    x: Math.floor(hit.point.x - hit.face.normal.x * 0.5),
    y: Math.floor(hit.point.y - hit.face.normal.y * 0.5),
    z: Math.floor(hit.point.z - hit.face.normal.z * 0.5),
    r: faceColors[colorOffset],
    g: faceColors[colorOffset + 1],
    b: faceColors[colorOffset + 2],
  });
}

function queuePick() {
  if (hoverQueued) return;
  hoverQueued = true;
  requestAnimationFrame(pickBlock);
}

renderer.domElement.addEventListener("pointermove", (event) => {
  lastPointerEvent = event;
  queuePick();
});
// Zooming moves the scene under a stationary pointer, so the hovered block has to be re-picked.
renderer.domElement.addEventListener("wheel", () => {
  if (lastPointerEvent) queuePick();
});
renderer.domElement.addEventListener("pointerleave", () => {
  lastPointerEvent = null;
  setHoveredBlock(null);
});

const toHex = (channel) => channel.toString(16).padStart(2, "0");

function updateInfo() {
  let blockInfo = "Block: -";
  if (hoveredBlock) {
    const { x, y, z, r, g, b } = hoveredBlock;
    const unit = (channel) => (channel / 255).toFixed(2);
    blockInfo =
      `Block: ${x}, ${y}, ${z}\n` + `RGB: ${r}, ${g}, ${b}  #${toHex(r)}${toHex(g)}${toHex(b)}\n` + `     ${unit(r)}, ${unit(g)}, ${unit(b)}`;
  }

  let ready = 0;
  for (const entry of chunks.values()) if (entry.status === "ready") ready++;
  const average = generationStats.chunksBuilt > 0 ? ` · ${Math.round(generationStats.totalMs / generationStats.chunksBuilt)} ms/chunk` : "";
  const generating = inFlight.size > 0 ? ` (${inFlight.size} generating)` : "";

  infoEl.textContent = currentRun ? `${blockInfo}\nChunks: ${ready}${generating}${average}` : "";
}

// ---------------------------------------------------------------------------
// Settings inputs
// ---------------------------------------------------------------------------
const readInt = (id, fallback) => {
  const parsed = parseInt(document.getElementById(id)?.value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
};

function bindSettingsInputs() {
  const renderDistance = document.getElementById("renderDistanceInput");
  const gridSize = document.getElementById("gridSizeInput");
  const gridY = document.getElementById("gridYInput");
  const gridColor = document.getElementById("gridColorInput");

  const syncRenderDistance = () => {
    settings.renderDistance = Math.min(Math.max(readInt("renderDistanceInput", DEFAULT_RENDER_DISTANCE), 1), MAX_RENDER_DISTANCE);
  };
  const syncGridSize = () => {
    settings.gridSize = Math.max(readInt("gridSizeInput", 16), 0);
  };
  const syncGridY = () => {
    settings.gridY = readInt("gridYInput", DEFAULT_GRID_Y);
  };
  const syncGridColor = () => gridMaterial.color.set(gridColor.value);

  renderDistance.addEventListener("input", syncRenderDistance);
  gridSize.addEventListener("input", syncGridSize);
  gridY.addEventListener("input", syncGridY);
  gridColor.addEventListener("input", syncGridColor);
  syncRenderDistance();
  syncGridSize();
  syncGridY();
  syncGridColor();

  // Seed and Y range change what every chunk contains, so restart a live run right away.
  for (const id of ["worldSeedInput", "yMinInput", "yMaxInput"]) {
    document.getElementById(id).addEventListener("change", () => {
      if (!isPaused) startRun();
    });
  }
}

function readYRange() {
  const clampY = (value) => Math.min(Math.max(value, -2048), 2048);
  const yMin = clampY(readInt("yMinInput", DEFAULT_Y_MIN));
  const yMax = Math.min(Math.max(clampY(readInt("yMaxInput", DEFAULT_Y_MAX)), yMin), yMin + MAX_WORLD_HEIGHT - 1);
  return { yMin, yMax };
}

// ---------------------------------------------------------------------------
// Render loop
// ---------------------------------------------------------------------------
function frame() {
  controls.update();
  updateChunks();
  updateGrid();
  updateInfo();
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}

resize();
new ResizeObserver(resize).observe(canvasHost);
window.addEventListener("resize", resize);

camera.position.copy(INITIAL_TARGET).addScaledVector(VIEW_DIRECTIONS.free.clone().normalize(), INITIAL_DISTANCE);
createControls(INITIAL_TARGET);
bindSettingsInputs();
updateViewButtons();
requestAnimationFrame(frame);

// ---------------------------------------------------------------------------
// Run / pause button
// ---------------------------------------------------------------------------
const PLAY_ICON_PATH =
  "M2.25 12c0-5.385 4.365-9.75 9.75-9.75s9.75 4.365 9.75 9.75-4.365 9.75-9.75 9.75S2.25 17.385 2.25 12Zm14.024-.983a1.125 1.125 0 0 1 0 1.966l-5.603 3.113A1.125 1.125 0 0 1 9 15.113V8.887c0-.857.921-1.4 1.671-.983l5.603 3.113Z";
const PAUSE_ICON_PATH =
  "M2.25 12c0-5.385 4.365-9.75 9.75-9.75s9.75 4.365 9.75 9.75-4.365 9.75-9.75 9.75S2.25 17.385 2.25 12ZM9 8.25a.75.75 0 0 0-.75.75v6c0 .414.336.75.75.75h.75a.75.75 0 0 0 .75-.75V9a.75.75 0 0 0-.75-.75H9Zm5.25 0a.75.75 0 0 0-.75.75v6c0 .414.336.75.75.75H15a.75.75 0 0 0 .75-.75V9a.75.75 0 0 0-.75-.75h-.75Z";

function setRunButtonState(paused) {
  const button = document.getElementById("run-button");
  button.querySelector("svg path").setAttribute("d", paused ? PLAY_ICON_PATH : PAUSE_ICON_PATH);
  button.querySelector("span").textContent = paused ? "Run" : "Pause";
}

/** Resume generation, starting a fresh run (and dropping cached chunks) if the code, seed or Y range changed. */
function startRun() {
  const userInput = editor.getValue();
  const worldSeed = getWorldSeed();
  const { yMin, yMax } = readYRange();

  const isNewRun =
    !currentRun ||
    currentRun.userInput !== userInput ||
    currentRun.worldSeed !== worldSeed ||
    currentRun.yMin !== yMin ||
    currentRun.yMax !== yMax;

  if (isNewRun) {
    clearChunks();
    currentRun = { id: ++runCounter, userInput, worldSeed, yMin, yMax };
    statusEl.textContent = "";
    statusEl.classList.remove("text-red-400");
  }

  isPaused = false;
}

document.getElementById("run-button").addEventListener("click", () => {
  if (isPaused) startRun();
  else isPaused = true;

  setRunButtonState(isPaused);
});

// Shift+Enter runs the code.
document.addEventListener("keydown", (event) => {
  if (event.shiftKey && event.key === "Enter") {
    document.getElementById("run-button").click();
    event.preventDefault();
  }
});
