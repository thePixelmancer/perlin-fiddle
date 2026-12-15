import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { getScript, onScriptChange } from "./codemirror-setup.js";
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
const DEFAULT_RENDER_DISTANCE = 512; // In blocks; chunks within this distance (rounded up to whole chunks) are generated.
const MAX_RENDER_DISTANCE = 1024;

// Chunks farther than render distance + this margin (in chunks) from the camera
// target are disposed. The margin stops chunks flickering in and out at the edge.
const EVICTION_MARGIN = 2;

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
const settings = { renderDistance: Math.ceil(DEFAULT_RENDER_DISTANCE / CHUNK_SIZE) }; // In chunks.

/** Parameters of the active generation run: { id, code, worldSeed, yMin, yMax }. */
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
const plainBackground = new THREE.Color(BACKGROUND_COLOR);

function createSkyBackground() {
  const canvas = document.createElement("canvas");
  canvas.width = 1024;
  canvas.height = 512;
  const ctx = canvas.getContext("2d");
  const gradient = ctx.createLinearGradient(0, 0, 0, canvas.height);
  gradient.addColorStop(0, "#467ad0");
  gradient.addColorStop(0.35, "#78aaf0");
  gradient.addColorStop(0.5, "#c2def5");
  gradient.addColorStop(0.65, "#a9c8e5");
  gradient.addColorStop(1, "#7896bd");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const texture = new THREE.CanvasTexture(canvas);
  texture.mapping = THREE.EquirectangularReflectionMapping;
  return texture;
}

const skyBackground = createSkyBackground();
scene.background = skyBackground;

// Chunk-border style grid: instead of a separate plane, the terrain itself is tinted wherever it
// crosses a grid plane (vertical planes every `gridSize` blocks in X/Z, horizontal ones every
// `gridSize` blocks from `gridY`), like Minecraft's chunk border overlay.
const GRID_LINE_OPACITY = 0.55;
const gridUniforms = {
  uGridSize: { value: 16 },
  uGridY: { value: DEFAULT_GRID_Y },
  uGridColor: { value: new THREE.Color(0x808080) },
  uChunkGridEnabled: { value: 1 },
  uElevationGridEnabled: { value: 1 },
};

const addGridToShader = (shader) => {
  Object.assign(shader.uniforms, gridUniforms);

  shader.vertexShader = shader.vertexShader
    .replace("#include <common>", "#include <common>\nvarying vec3 vWorldPos;")
    .replace("#include <project_vertex>", "#include <project_vertex>\nvWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;");

  shader.fragmentShader = shader.fragmentShader
    .replace(
      "#include <common>",
      `#include <common>
varying vec3 vWorldPos;
uniform float uGridSize;
uniform float uGridY;
uniform vec3 uGridColor;
uniform float uChunkGridEnabled;
uniform float uElevationGridEnabled;`
    )
    .replace(
      "#include <opaque_fragment>",
      `if (uGridSize > 0.0) {
  // Faces lying in a grid plane would be tinted entirely, so ignore the axis the face is perpendicular to.
  vec3 faceNormal = abs(normalize(cross(dFdx(vWorldPos), dFdy(vWorldPos))));
  vec3 inPlane = 1.0 - step(0.9, faceNormal);
  vec3 gridPos = (vWorldPos - vec3(0.0, uGridY, 0.0)) / uGridSize;
  vec3 pixelSize = fwidth(gridPos);
  vec3 distanceToLine = abs(fract(gridPos + 0.5) - 0.5);
  vec3 line = (1.0 - smoothstep(vec3(0.0), pixelSize * 1.2, distanceToLine)) * inPlane;
  // Fade lines out once they are denser than the screen can resolve.
  line *= 1.0 - smoothstep(0.15, 0.35, pixelSize);
  line *= vec3(uChunkGridEnabled, uElevationGridEnabled, uChunkGridEnabled);
  outgoingLight = mix(outgoingLight, uGridColor, max(max(line.x, line.y), line.z) * ${GRID_LINE_OPACITY.toFixed(2)});
}
#include <opaque_fragment>`
    );
};

const chunkMaterial = new THREE.MeshBasicMaterial({ vertexColors: true });
// Transparent blocks (water) carry per-vertex alpha and must not hide what is behind them.
const transparentMaterial = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false });
chunkMaterial.onBeforeCompile = addGridToShader;
transparentMaterial.onBeforeCompile = addGridToShader;

const perspectiveCamera = new THREE.PerspectiveCamera(FOV, 1, 0.5, 10000);
const orthographicCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, -10000, 10000);
const skyCamera = new THREE.PerspectiveCamera(FOV, 1, 0.5, 10000);
const skyScene = new THREE.Scene();
skyScene.background = skyBackground;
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
  skyCamera.aspect = aspect;
  skyCamera.updateProjectionMatrix();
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

function updateViewButtons() {
  for (const button of document.querySelectorAll("[data-view]")) {
    button.classList.toggle("is-active", button.dataset.view === view.mode);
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
document.getElementById("camera-reset").addEventListener("click", () => {
  view.mode = "free";
  view.sideIndex = 0;
  setProjection("perspective");
  controls.target.copy(INITIAL_TARGET);
  camera.position.copy(INITIAL_TARGET).addScaledVector(VIEW_DIRECTIONS.free.clone().normalize(), INITIAL_DISTANCE);
  camera.zoom = 1;
  camera.updateProjectionMatrix();
  applyControlMode();
  controls.update();
  updateViewButtons();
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
  entry.edges = data.edges;
  entry.edgeTops = data.edgeTops;
  entry.stripHeight = data.stripHeight;
  entry.height = currentRun.yMax - currentRun.yMin + 1;
  if (data.indices.length > 0) {
    entry.mesh = createChunkMesh(entry, data.positions, data.colors, 3, data.indices, chunkMaterial);
    entry.mesh.userData.faceColors = data.faceColors; // Kept off the geometry so it isn't uploaded to the GPU.
  }
  if (data.transparentIndices.length > 0) {
    entry.transparentMesh = createChunkMesh(entry, data.transparentPositions, data.transparentColors, 4, data.transparentIndices, transparentMaterial);
  }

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

/** Add a chunk-positioned mesh to the scene. `colorSize` is 3 for RGB vertex colors, 4 for RGBA. */
function createChunkMesh(entry, positions, colors, colorSize, indices, material) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("color", new THREE.BufferAttribute(colors, colorSize, true));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.computeBoundingSphere();
  geometry.computeBoundingBox();

  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(entry.cx * CHUNK_SIZE, 0, entry.cz * CHUNK_SIZE);
  mesh.updateMatrix();
  mesh.matrixAutoUpdate = false;
  scene.add(mesh);
  return mesh;
}

function disposeMesh(mesh) {
  scene.remove(mesh);
  mesh.geometry.dispose();
}

function disposeChunk(entry) {
  for (const key of ["mesh", "transparentMesh"]) {
    if (!entry[key]) continue;
    disposeMesh(entry[key]);
    entry[key] = null;
  }
  for (let side = 0; side < entry.caps.length; side++) {
    entry.caps[side]?.forEach(disposeMesh);
    entry.caps[side] = null;
  }
}

// Cross-section caps: chunk sides whose neighbor isn't on screen get their blocks drawn so the
// world looks solid at its edges. Order matches EDGE_SIDES in voxel-worker.js.
const CAP_SIDES = [
  { dx: 1, dz: 0, axis: 0, sign: 1, u: 1, v: 2, shade: 0.6 },
  { dx: -1, dz: 0, axis: 0, sign: -1, u: 2, v: 1, shade: 0.6 },
  { dx: 0, dz: 1, axis: 2, sign: 1, u: 0, v: 1, shade: 0.8 },
  { dx: 0, dz: -1, axis: 2, sign: -1, u: 1, v: 0, shade: 0.8 },
];
const CAP_CORNERS = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1],
];

/** Build the cross-section of one chunk side: an opaque mesh and a transparent one, each only if it has quads. */
function createCapMeshes(entry, sideIndex) {
  const { edges, edgeTops, stripHeight, height } = entry;
  const { axis, sign, u, v, shade } = CAP_SIDES[sideIndex];
  const alongAxis = axis === 0 ? 2 : 0;
  const sideStart = sideIndex * CHUNK_SIZE * height;

  const parts = [
    { colorSize: 3, material: chunkMaterial, quads: 0, positions: null, colors: null, indices: null },
    { colorSize: 4, material: transparentMaterial, quads: 0, positions: null, colors: null, indices: null },
  ];
  const partOf = (block) => parts[block >>> 24 === 255 ? 0 : 1];

  // A block with a top strip is drawn as two quads.
  for (let i = 0; i < CHUNK_SIZE * height; i++) {
    const block = edges[sideStart + i];
    if (block !== 0) partOf(block).quads += edgeTops[sideStart + i] !== 0 ? 2 : 1;
  }
  for (const part of parts) {
    part.positions = new Float32Array(part.quads * 12);
    part.colors = new Uint8Array(part.quads * 4 * part.colorSize);
    part.indices = new Uint32Array(part.quads * 6);
    part.quads = 0;
  }

  // Which of a quad's two corner coordinates runs along Y.
  const yCorner = u === 1 ? 0 : 1;
  const base = [0, 0, 0];
  const addQuad = (part, block, y0, y1) => {
    const quad = part.quads++;
    for (let c = 0; c < 4; c++) {
      const o = (quad * 4 + c) * 3;
      const point = [base[0], base[1], base[2]];
      point[axis] = sign > 0 ? CHUNK_SIZE : 0;
      point[u] = base[u] + CAP_CORNERS[c][0];
      point[v] = base[v] + CAP_CORNERS[c][1];
      point[1] = base[1] + (CAP_CORNERS[c][yCorner] ? y1 : y0);
      part.positions[o] = point[0];
      part.positions[o + 1] = point[1];
      part.positions[o + 2] = point[2];

      const co = (quad * 4 + c) * part.colorSize;
      part.colors[co] = ((block >>> 16) & 255) * shade;
      part.colors[co + 1] = ((block >>> 8) & 255) * shade;
      part.colors[co + 2] = (block & 255) * shade;
      if (part.colorSize === 4) part.colors[co + 3] = block >>> 24;
    }
    const v0 = quad * 4;
    part.indices.set([v0, v0 + 1, v0 + 2, v0, v0 + 2, v0 + 3], quad * 6);
  };

  for (let along = 0; along < CHUNK_SIZE; along++) {
    for (let y = 0; y < height; y++) {
      const block = edges[sideStart + along * height + y];
      if (block === 0) continue;

      const top = edgeTops[sideStart + along * height + y];
      const part = partOf(block);
      base[alongAxis] = along;
      base[1] = currentRun.yMin + y;
      if (top === 0) {
        addQuad(part, block, 0, 1);
      } else {
        addQuad(part, block, 0, 1 - stripHeight);
        addQuad(part, top, 1 - stripHeight, 1);
      }
    }
  }

  return parts
    .filter((part) => part.quads > 0)
    .map((part) => createChunkMesh(entry, part.positions, part.colors, part.colorSize, part.indices, part.material));
}

/** Show a chunk's cross-section on every side whose neighbor chunk isn't ready, building it on first use. */
function updateCaps(entry) {
  if (entry.status !== "ready") return;

  for (let side = 0; side < CAP_SIDES.length; side++) {
    const neighbor = chunks.get(chunkKey(entry.cx + CAP_SIDES[side].dx, entry.cz + CAP_SIDES[side].dz));
    const needed = !neighbor || neighbor.status !== "ready";
    if (needed && entry.caps[side] === null) entry.caps[side] = createCapMeshes(entry, side);
    entry.caps[side]?.forEach((mesh) => (mesh.visible = needed));
  }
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
  for (const entry of chunks.values()) updateCaps(entry);

  const slots = MAX_IN_FLIGHT - inFlight.size;
  if (isPaused || slots <= 0) return;

  const missing = [];
  for (let cz = centerChunkZ - radius; cz <= centerChunkZ + radius; cz++) {
    for (let cx = centerChunkX - radius; cx <= centerChunkX + radius; cx++) {
      if (chunks.has(chunkKey(cx, cz))) continue;
      const distance = (cx * CHUNK_SIZE + CHUNK_SIZE / 2 - centerX) ** 2 + (cz * CHUNK_SIZE + CHUNK_SIZE / 2 - centerZ) ** 2;
      missing.push({ cx, cz, distance });
    }
  }
  missing.sort((a, b) => a.distance - b.distance);

  for (const { cx, cz } of missing.slice(0, slots)) {
    const key = chunkKey(cx, cz);
    chunks.set(key, { cx, cz, status: "pending", mesh: null, transparentMesh: null, edges: null, edgeTops: null, stripHeight: 0, height: 0, caps: [null, null, null, null] });
    inFlight.add(key);
    chunkPool.requestChunk({
      runId: currentRun.id,
      code: currentRun.code,
      worldSeed: currentRun.worldSeed,
      chunkX: cx,
      chunkZ: cz,
      yMin: currentRun.yMin,
      yMax: currentRun.yMax,
    });
  }
}

// ---------------------------------------------------------------------------
// World bounds - faint gridded planes at the bottom (Min Y) and top (Max Y + 1) of the world,
// following the camera target so they always cover the loaded area.
// ---------------------------------------------------------------------------
function createBoundaryPlane(rgb) {
  const tileSize = 64;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = tileSize;
  const context = canvas.getContext("2d");
  context.fillStyle = `rgba(${rgb}, 0.07)`;
  context.fillRect(0, 0, tileSize, tileSize);
  context.strokeStyle = `rgba(${rgb}, 0.5)`;
  context.lineWidth = 3;
  context.strokeRect(0, 0, tileSize, tileSize);

  // One texture tile is one chunk, so the lines sit on chunk borders.
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = 8;

  const material = new THREE.MeshBasicMaterial({
    map: texture,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), material);
  mesh.renderOrder = 1;
  mesh.frustumCulled = false;
  scene.add(mesh);
  return mesh;
}

const bottomPlane = createBoundaryPlane("255, 90, 90");
const topPlane = createBoundaryPlane("90, 200, 255");

// The loaded area is the square of chunks within `renderDistance` chunks of the center chunk,
// so the planes span exactly that square.
function updateBoundaryPlanes() {
  const { yMin, yMax } = currentRun ?? readYRange();
  const size = (2 * settings.renderDistance + 1) * CHUNK_SIZE;
  const x = (Math.floor(controls.target.x / CHUNK_SIZE) + 0.5) * CHUNK_SIZE;
  const z = (Math.floor(controls.target.z / CHUNK_SIZE) + 0.5) * CHUNK_SIZE;

  for (const [plane, y] of [
    [bottomPlane, yMin],
    [topPlane, yMax + 1],
  ]) {
    plane.position.set(x, y, z);
    plane.scale.set(size, 1, size);
    plane.material.map.repeat.set(size / CHUNK_SIZE, size / CHUNK_SIZE);
  }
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
  const chunkGrid = document.getElementById("chunkGridInput");
  const elevationGrid = document.getElementById("elevationGridInput");
  const floorPlane = document.getElementById("floorPlaneInput");
  const ceilingPlane = document.getElementById("ceilingPlaneInput");
  const skyBackgroundInput = document.getElementById("skyBackgroundInput");

  const syncRenderDistance = () => {
    const blocks = Math.min(Math.max(readInt("renderDistanceInput", DEFAULT_RENDER_DISTANCE), CHUNK_SIZE), MAX_RENDER_DISTANCE);
    settings.renderDistance = Math.ceil(blocks / CHUNK_SIZE);
  };
  const syncGridSize = () => {
    gridUniforms.uGridSize.value = Math.max(readInt("gridSizeInput", 16), 0);
  };
  const syncGridY = () => {
    gridUniforms.uGridY.value = readInt("gridYInput", DEFAULT_GRID_Y);
  };
  const syncGridColor = () => gridUniforms.uGridColor.value.set(gridColor.value);
  const syncChunkGrid = () => (gridUniforms.uChunkGridEnabled.value = Number(chunkGrid.checked));
  const syncElevationGrid = () => (gridUniforms.uElevationGridEnabled.value = Number(elevationGrid.checked));
  const syncFloorPlane = () => (bottomPlane.visible = floorPlane.checked);
  const syncCeilingPlane = () => (topPlane.visible = ceilingPlane.checked);
  const syncSkyBackground = () => (scene.background = skyBackgroundInput.checked ? skyBackground : plainBackground);

  renderDistance.addEventListener("input", syncRenderDistance);
  renderDistance.addEventListener("change", () => {
    syncRenderDistance();
    renderDistance.value = Math.min(Math.max(readInt("renderDistanceInput", DEFAULT_RENDER_DISTANCE), CHUNK_SIZE), MAX_RENDER_DISTANCE);
  });
  gridSize.addEventListener("input", syncGridSize);
  gridY.addEventListener("input", syncGridY);
  gridColor.addEventListener("input", syncGridColor);
  chunkGrid.addEventListener("change", syncChunkGrid);
  elevationGrid.addEventListener("change", syncElevationGrid);
  floorPlane.addEventListener("change", syncFloorPlane);
  ceilingPlane.addEventListener("change", syncCeilingPlane);
  skyBackgroundInput.addEventListener("change", syncSkyBackground);
  syncRenderDistance();
  syncGridSize();
  syncGridY();
  syncGridColor();
  syncChunkGrid();
  syncElevationGrid();
  syncFloorPlane();
  syncCeilingPlane();
  syncSkyBackground();

  // Apply world settings to the active code without running pending editor changes.
  for (const id of ["worldSeedInput", "yMinInput", "yMaxInput"]) {
    document.getElementById(id).addEventListener("change", () => {
      if (!isPaused) startRun(currentRun.code);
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
  updateBoundaryPlanes();
  updateInfo();
  if (camera === orthographicCamera && scene.background === skyBackground) {
    // Three.js's background cube does not fill an orthographic frustum.
    skyCamera.quaternion.copy(camera.quaternion);
    renderer.autoClear = false;
    renderer.clear();
    renderer.render(skyScene, skyCamera);
    renderer.clearDepth();
    scene.background = null;
    renderer.render(scene, camera);
    scene.background = skyBackground;
    renderer.autoClear = true;
  } else {
    renderer.render(scene, camera);
  }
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
// Run and pause controls
// ---------------------------------------------------------------------------
function updateRunControls() {
  const changed = currentRun !== null && getScript() !== currentRun.code;
  document.getElementById("run-button").querySelector("span").textContent = changed ? "Run updated code" : "Run";
  const pauseButton = document.getElementById("pause-button");
  pauseButton.disabled = currentRun === null;
  const showResume = currentRun !== null && isPaused;
  pauseButton.querySelector("span").textContent = showResume ? "Resume" : "Pause";
  pauseButton.dataset.state = showResume ? "paused" : "running";

  let state = "running";
  let message = "Running";
  if (currentRun === null) [state, message] = ["idle", "Not run yet"];
  else if (changed) [state, message] = ["dirty", "Code changed since last run"];
  else if (isPaused) [state, message] = ["paused", "Paused"];

  const scriptStatus = document.getElementById("script-status");
  if (scriptStatus.textContent !== message) scriptStatus.textContent = message;
  document.getElementById("status-dot").dataset.state = state;
}

/** Start or resume generation, dropping cached chunks if the code, seed or Y range changed. */
function startRun(code = getScript()) {
  const worldSeed = getWorldSeed();
  const { yMin, yMax } = readYRange();

  const isNewRun =
    !currentRun ||
    currentRun.code !== code ||
    currentRun.worldSeed !== worldSeed ||
    currentRun.yMin !== yMin ||
    currentRun.yMax !== yMax;

  if (isNewRun) {
    clearChunks();
    currentRun = { id: ++runCounter, code, worldSeed, yMin, yMax };
    statusEl.textContent = "";
    statusEl.classList.remove("text-red-400");
  }

  isPaused = false;
  updateRunControls();
}

document.getElementById("run-button").addEventListener("click", () => startRun());
document.getElementById("pause-button").addEventListener("click", () => {
  if (isPaused) startRun(currentRun.code);
  else {
    isPaused = true;
    updateRunControls();
  }
});
onScriptChange(updateRunControls);
updateRunControls();

// Shift+Enter runs the code.
document.addEventListener("keydown", (event) => {
  if (event.shiftKey && event.key === "Enter") {
    document.getElementById("run-button").click();
    event.preventDefault();
  }
});
