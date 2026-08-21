import p5 from "p5";
import TileWorkerPool from "./tile-worker-pool.js";

/**
 * Infinite, lazily-generated tile map.
 *
 * World content is split into fixed TILE_SIZE chunks and generated on a
 * worker pool as they enter the viewport. Generated pixel data is cached in
 * TILE_CACHE so that panning/zooming back over an already-generated area is
 * a pure drawing operation - no regeneration - as long as that tile is still
 * in the cache. See pruneTileCache() / requestVisibleTiles() for the caching
 * and eviction contract.
 */

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------
const TILE_SIZE = 64; // World units (and source pixels) per generated tile.

// Cache budget. Tiles currently on screen are never evicted regardless of
// budget - only off-screen, least-recently-visited tiles are dropped, and
// only once the cache is over this size. Each cached tile is a 64x64 RGBA
// p5.Image (~16KB raw), so 8000 tiles is roughly ~128MB - tune down if
// running somewhere memory-constrained (e.g. mobile).
const MAX_CACHED_TILES = 4000;

// Cap on how many *new* generation jobs requestVisibleTiles() will queue in
// a single frame. Without this, jumping to a low zoom level can bring tens
// of thousands of tiles into view at once, instantly blowing past
// MAX_CACHED_TILES and forcing pruneTileCache() to mass-evict almost
// everything off screen the moment you zoom back in. Throttling keeps cache
// growth gradual so eviction (if it ever happens) is a smooth LRU trickle
// instead of a one-frame cliff.
const MAX_NEW_REQUESTS_PER_FRAME = 48;

const ZOOM_MIN = 0.1;
const ZOOM_MAX = 50;
const ZOOM_WHEEL_SPEED = 0.4;
const FIT_PADDING = 40;
const FIT_MAX_ZOOM = 30;

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
const SKETCH_CONTENT = { text: "Type code and click Run!" };

// Camera state for pan and zoom.
const CAMERA = {
  x: 0,
  y: 0,
  zoom: 1,
  needsCentering: true, // Set when new content loads so we re-fit the view.
};

/**
 * Tile cache, keyed by "tileX,tileY" -> { status: 'pending'|'ready'|'error', pixelArray, image }.
 * Map insertion order doubles as LRU order: visited tiles are re-inserted at
 * the end (see the draw loop), so eviction only ever targets tiles that are
 * both off-screen AND haven't been touched in a while.
 */
const TILE_CACHE = new Map();

let currentRunParams = null; // { userInput, worldSeed }
// While paused, drawing continues from whatever tiles are already cached,
// but no new tiles are requested/generated.
let isPaused = true;

const MOUSE_STATE = { isDragging: false, lastX: 0, lastY: 0 };
const TOUCH_STATE = { isPinching: false, startDist: 0, startZoom: 1 };

const GRID_SETTINGS = { size: TILE_SIZE, colorRGB: { r: 255, g: 255, b: 255 } };
let gridControlsBound = false;

// ---------------------------------------------------------------------------
// Worker pool - tile generation runs off the main thread so it never blocks rendering.
// ---------------------------------------------------------------------------
const tilePool = new TileWorkerPool(new URL("./sandbox-worker.js", import.meta.url));

tilePool.onTile = ({ tileX, tileY, message }) => {
  const entry = TILE_CACHE.get(`${tileX},${tileY}`);
  if (entry) {
    entry.pixelArray = message;
    entry.status = "ready";
  }
  SKETCH_CONTENT.text = "";
};

tilePool.onError = ({ tileX, tileY, message }) => {
  SKETCH_CONTENT.text = message;
  if (tileX !== undefined && tileY !== undefined) {
    // Mark as errored so we don't keep retrying a broken tile every frame.
    const entry = TILE_CACHE.get(`${tileX},${tileY}`);
    if (entry) entry.status = "error";
  }
};

// ---------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------
function clamp(value, min, max) {
  return Math.max(min, Math.min(value, max));
}

function hexToRgb(hex) {
  return {
    r: parseInt(hex.substr(1, 2), 16),
    g: parseInt(hex.substr(3, 2), 16),
    b: parseInt(hex.substr(5, 2), 16),
  };
}

// ---------------------------------------------------------------------------
// Camera helpers
// ---------------------------------------------------------------------------

/** Fit one tile to the canvas and center it - used when new content loads. */
function centerAndFitSketch(sketch, tileSize) {
  if (!tileSize) return;

  const { width: canvasWidth, height: canvasHeight } = sketch;
  const scaleX = (canvasWidth - FIT_PADDING * 2) / tileSize;
  const scaleY = (canvasHeight - FIT_PADDING * 2) / tileSize;
  const fitZoom = Math.min(scaleX, scaleY, FIT_MAX_ZOOM);

  CAMERA.x = (canvasWidth - tileSize * fitZoom) / 2;
  CAMERA.y = (canvasHeight - tileSize * fitZoom) / 2;
  CAMERA.zoom = fitZoom;
  CAMERA.needsCentering = false;
}

/**
 * Zoom to `targetZoom`, keeping the world point currently under
 * (screenX, screenY) fixed on screen. Shared by wheel-zoom and pinch-zoom
 * so both behave identically.
 */
function zoomTowardPoint(targetZoom, screenX, screenY) {
  const oldZoom = CAMERA.zoom;
  const newZoom = clamp(targetZoom, ZOOM_MIN, ZOOM_MAX);
  if (oldZoom === 0) {
    CAMERA.zoom = newZoom;
    return;
  }

  const zoomChange = newZoom - oldZoom;
  CAMERA.x -= (screenX - CAMERA.x) * (zoomChange / oldZoom);
  CAMERA.y -= (screenY - CAMERA.y) * (zoomChange / oldZoom);
  CAMERA.zoom = newZoom;
}

// ---------------------------------------------------------------------------
// Tile cache
// ---------------------------------------------------------------------------

/** Range of tile coordinates currently visible on screen, plus a one-tile buffer. */
function getVisibleTileRange(sketch, tileSize) {
  const worldMinX = -CAMERA.x / CAMERA.zoom;
  const worldMinY = -CAMERA.y / CAMERA.zoom;
  const worldMaxX = (sketch.width - CAMERA.x) / CAMERA.zoom;
  const worldMaxY = (sketch.height - CAMERA.y) / CAMERA.zoom;

  return {
    minTX: Math.floor(worldMinX / tileSize) - 1,
    maxTX: Math.floor(worldMaxX / tileSize) + 1,
    minTY: Math.floor(worldMinY / tileSize) - 1,
    maxTY: Math.floor(worldMaxY / tileSize) + 1,
  };
}

/**
 * Evict the least-recently-visited off-screen tiles once the cache exceeds
 * its budget. Tiles inside `range` (i.e. currently on screen) are never
 * evicted, no matter how far over budget the cache is - only tiles that are
 * both off-screen AND stale get dropped, and only until we're back under
 * budget.
 */
function pruneTileCache(range) {
  if (TILE_CACHE.size <= MAX_CACHED_TILES) return;

  for (const [key] of TILE_CACHE) {
    if (TILE_CACHE.size <= MAX_CACHED_TILES) break;

    const [tx, ty] = key.split(",").map(Number);
    const isVisible = tx >= range.minTX && tx <= range.maxTX && ty >= range.minTY && ty <= range.maxTY;
    if (!isVisible) TILE_CACHE.delete(key);
  }
}

/**
 * Queue generation for uncached tiles inside `range`, closest to the
 * viewport center first, capped at MAX_NEW_REQUESTS_PER_FRAME per call.
 * See the constant's comment for why the cap exists.
 */
function requestVisibleTiles(sketch, range) {
  if (!currentRunParams) return;

  const centerTX = (sketch.width / 2 - CAMERA.x) / CAMERA.zoom / TILE_SIZE;
  const centerTY = (sketch.height / 2 - CAMERA.y) / CAMERA.zoom / TILE_SIZE;

  const pending = [];
  for (let ty = range.minTY; ty <= range.maxTY; ty++) {
    for (let tx = range.minTX; tx <= range.maxTX; tx++) {
      const key = `${tx},${ty}`;
      if (!TILE_CACHE.has(key)) pending.push({ tx, ty, key });
    }
  }
  if (pending.length === 0) return;

  pending.sort((a, b) => {
    const da = (a.tx - centerTX) ** 2 + (a.ty - centerTY) ** 2;
    const db = (b.tx - centerTX) ** 2 + (b.ty - centerTY) ** 2;
    return da - db;
  });

  for (const { tx, ty, key } of pending.slice(0, MAX_NEW_REQUESTS_PER_FRAME)) {
    TILE_CACHE.set(key, { status: "pending", pixelArray: null, image: null });
    tilePool.requestTile({
      userInput: currentRunParams.userInput,
      worldSeed: currentRunParams.worldSeed,
      tileX: tx,
      tileY: ty,
      tileSize: TILE_SIZE,
    });
  }
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

/** Build a p5.Image from a flat RGBA pixel array (assumes a square tile). */
function imageFromArray(sketch, pixelArray) {
  if (!pixelArray || pixelArray.length === 0) return null;

  const pixelCount = pixelArray.length / 4; // RGBA = 4 bytes per pixel
  const size = Math.sqrt(pixelCount);
  if (size !== Math.floor(size)) {
    console.warn("Pixel array length does not form a perfect square");
    return null;
  }

  const img = sketch.createImage(size, size);
  img.loadPixels();
  for (let i = 0; i < pixelArray.length; i++) img.pixels[i] = pixelArray[i];
  img.updatePixels();
  return img;
}

/** Draw one tile at its world position, lazily building its image once pixel data has arrived. */
function drawTile(sketch, tx, ty, tileSize, entry) {
  if (!entry) return;

  if (entry.status === "ready" && !entry.image && entry.pixelArray) {
    entry.image = imageFromArray(sketch, entry.pixelArray);
    entry.pixelArray = null; // free the raw buffer once the image is built
  }

  if (entry.image) {
    sketch.image(entry.image, tx * tileSize, ty * tileSize, tileSize, tileSize);
  }
}

/**
 * Bind the grid controls once and cache their parsed values, updating only
 * on change instead of re-reading + re-parsing the DOM every frame.
 */
function bindGridControls() {
  if (gridControlsBound) return;

  const sizeInput = document.getElementById("gridSizeInput");
  const colorInput = document.getElementById("gridColorInput");
  if (!sizeInput || !colorInput) return; // DOM not ready yet - try again next frame

  const syncSize = () => {
    const parsed = parseInt(sizeInput.value, 10);
    GRID_SETTINGS.size = Number.isFinite(parsed) && parsed > 0 ? parsed : TILE_SIZE;
  };
  const syncColor = () => {
    GRID_SETTINGS.colorRGB = hexToRgb(colorInput.value);
  };

  sizeInput.addEventListener("input", syncSize);
  colorInput.addEventListener("input", syncColor);
  syncSize();
  syncColor();
  gridControlsBound = true;
}

/** Draw grid overlay that moves and zooms with content, spanning the visible world area. */
function drawGrid(sketch, range, tileSize) {
  bindGridControls();
  const gridSize = GRID_SETTINGS.size || tileSize;
  const { r, g, b } = GRID_SETTINGS.colorRGB;

  const worldMinX = range.minTX * tileSize;
  const worldMaxX = (range.maxTX + 1) * tileSize;
  const worldMinY = range.minTY * tileSize;
  const worldMaxY = (range.maxTY + 1) * tileSize;

  sketch.push();
  sketch.translate(CAMERA.x, CAMERA.y);
  sketch.scale(CAMERA.zoom);
  sketch.blendMode(sketch.DIFFERENCE);
  sketch.stroke(r, g, b, 200);
  sketch.strokeWeight(1 / CAMERA.zoom); // keep stroke visually constant regardless of zoom

  const startX = Math.floor(worldMinX / gridSize) * gridSize;
  for (let x = startX; x <= worldMaxX; x += gridSize) sketch.line(x, worldMinY, x, worldMaxY);

  const startY = Math.floor(worldMinY / gridSize) * gridSize;
  for (let y = startY; y <= worldMaxY; y += gridSize) sketch.line(worldMinX, y, worldMaxX, y);

  sketch.pop();
}

/** Debug overlay showing world coordinates under the cursor and current zoom. */
function drawDebugInfo(sketch) {
  const worldX = (sketch.mouseX - CAMERA.x) / CAMERA.zoom;
  const worldY = (sketch.mouseY - CAMERA.y) / CAMERA.zoom;

  sketch.textSize(12);
  sketch.textAlign(sketch.LEFT, sketch.TOP);
  sketch.fill(255);
  sketch.noStroke();
  sketch.text(`Pos: (${Math.floor(worldX)}, ${Math.floor(worldY)})\nZoom: ${CAMERA.zoom.toFixed(2)}x`, 10, 10);
}

// ---------------------------------------------------------------------------
// Touch helpers
// ---------------------------------------------------------------------------

/** Convert a Touch object to canvas-local coordinates. */
function getTouchPos(sketch, touch) {
  const rect = sketch.canvas.getBoundingClientRect();
  return { x: touch.clientX - rect.left, y: touch.clientY - rect.top };
}

// ---------------------------------------------------------------------------
// p5 sketch
// ---------------------------------------------------------------------------
new p5((sketch) => {
  sketch.setup = () => {
    const canvasDiv = document.querySelector("#canvas > div");
    sketch.createCanvas(canvasDiv.offsetWidth, canvasDiv.offsetHeight).parent(canvasDiv);
    sketch.noSmooth();

    // Attach touch listeners to support single-finger pan and two-finger pinch-to-zoom.
    const canvasEl = sketch.canvas;

    canvasEl.addEventListener(
      "touchstart",
      (e) => {
        if (!e.touches) return;

        if (e.touches.length === 1) {
          const pos = getTouchPos(sketch, e.touches[0]);
          MOUSE_STATE.isDragging = true;
          MOUSE_STATE.lastX = pos.x;
          MOUSE_STATE.lastY = pos.y;
        } else if (e.touches.length === 2) {
          MOUSE_STATE.isDragging = false;
          TOUCH_STATE.isPinching = true;
          const p1 = getTouchPos(sketch, e.touches[0]);
          const p2 = getTouchPos(sketch, e.touches[1]);
          TOUCH_STATE.startDist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
          TOUCH_STATE.startZoom = CAMERA.zoom;
        }

        // Prevent page from scrolling while interacting with the canvas.
        e.preventDefault();
      },
      { passive: false },
    );

    canvasEl.addEventListener(
      "touchmove",
      (e) => {
        if (!e.touches) return;

        if (TOUCH_STATE.isPinching && e.touches.length >= 2) {
          const p1 = getTouchPos(sketch, e.touches[0]);
          const p2 = getTouchPos(sketch, e.touches[1]);
          const newDist = Math.hypot(p2.x - p1.x, p2.y - p1.y);

          if (TOUCH_STATE.startDist > 0) {
            const midX = (p1.x + p2.x) / 2;
            const midY = (p1.y + p2.y) / 2;
            const targetZoom = TOUCH_STATE.startZoom * (newDist / TOUCH_STATE.startDist);
            zoomTowardPoint(targetZoom, midX, midY);
          }

          e.preventDefault();
        } else if (MOUSE_STATE.isDragging && e.touches.length === 1) {
          const pos = getTouchPos(sketch, e.touches[0]);
          CAMERA.x += pos.x - MOUSE_STATE.lastX;
          CAMERA.y += pos.y - MOUSE_STATE.lastY;
          MOUSE_STATE.lastX = pos.x;
          MOUSE_STATE.lastY = pos.y;
          e.preventDefault();
        }
      },
      { passive: false },
    );

    canvasEl.addEventListener("touchend", (e) => {
      if (!e.touches || e.touches.length === 0) {
        MOUSE_STATE.isDragging = false;
        TOUCH_STATE.isPinching = false;
      } else if (e.touches.length === 1) {
        // If one touch remains, switch to pan mode.
        const pos = getTouchPos(sketch, e.touches[0]);
        MOUSE_STATE.isDragging = true;
        MOUSE_STATE.lastX = pos.x;
        MOUSE_STATE.lastY = pos.y;
        TOUCH_STATE.isPinching = false;
      }
    });

    canvasEl.addEventListener("touchcancel", () => {
      MOUSE_STATE.isDragging = false;
      TOUCH_STATE.isPinching = false;
    });
  };

  sketch.draw = () => {
    sketch.background(31, 39, 55); // Tailwind bg-gray-800

    if (currentRunParams) {
      // Center and fit if this is new content.
      if (CAMERA.needsCentering) centerAndFitSketch(sketch, TILE_SIZE);

      const range = getVisibleTileRange(sketch, TILE_SIZE);

      // While playing, evict far-away stale tiles and request generation of
      // any newly visible ones. While paused, just draw what's cached.
      if (!isPaused) {
        pruneTileCache(range);
        requestVisibleTiles(sketch, range);
      }

      // Apply transformations then draw each visible tile.
      sketch.push();
      sketch.translate(CAMERA.x, CAMERA.y);
      sketch.scale(CAMERA.zoom);
      for (let ty = range.minTY; ty <= range.maxTY; ty++) {
        for (let tx = range.minTX; tx <= range.maxTX; tx++) {
          const key = `${tx},${ty}`;
          const entry = TILE_CACHE.get(key);
          if (entry) {
            // Touch LRU order so on-screen tiles are never the ones evicted.
            TILE_CACHE.delete(key);
            TILE_CACHE.set(key, entry);
          }
          drawTile(sketch, tx, ty, TILE_SIZE, entry);
        }
      }
      sketch.pop();

      drawGrid(sketch, range, TILE_SIZE);
      drawDebugInfo(sketch);
    }

    sketch.textSize(16);
    sketch.textAlign(sketch.RIGHT, sketch.BOTTOM);
    sketch.fill(255);
    sketch.noStroke();
    sketch.text(SKETCH_CONTENT.text, sketch.width - 10, sketch.height - 10);
  };

  sketch.windowResized = () => {
    const canvasDiv = document.querySelector("#canvas > div");
    if (canvasDiv) sketch.resizeCanvas(canvasDiv.offsetWidth, canvasDiv.offsetHeight);
  };

  // Mouse wheel for zoom.
  sketch.mouseWheel = (event) => {
    const isOverCanvas = sketch.mouseX >= 0 && sketch.mouseX <= sketch.width && sketch.mouseY >= 0 && sketch.mouseY <= sketch.height;
    if (!isOverCanvas) return;

    const targetZoom = CAMERA.zoom * (1 - event.delta * ZOOM_WHEEL_SPEED * 0.001);
    zoomTowardPoint(targetZoom, sketch.mouseX, sketch.mouseY);

    event.preventDefault();
    return false;
  };

  // Mouse events for panning.
  sketch.mousePressed = () => {
    const isOverCanvas = sketch.mouseX >= 0 && sketch.mouseX <= sketch.width && sketch.mouseY >= 0 && sketch.mouseY <= sketch.height;
    if (!isOverCanvas) return;

    MOUSE_STATE.isDragging = true;
    MOUSE_STATE.lastX = sketch.mouseX;
    MOUSE_STATE.lastY = sketch.mouseY;
    return false;
  };

  sketch.mouseDragged = () => {
    if (!MOUSE_STATE.isDragging) return;

    CAMERA.x += sketch.mouseX - MOUSE_STATE.lastX;
    CAMERA.y += sketch.mouseY - MOUSE_STATE.lastY;
    MOUSE_STATE.lastX = sketch.mouseX;
    MOUSE_STATE.lastY = sketch.mouseY;
    return false;
  };

  sketch.mouseReleased = () => {
    MOUSE_STATE.isDragging = false;
  };

  // Initial resize to ensure proper sizing.
  sketch.windowResized();
}, "canvas");

/* -------------------------------------------------------------------------- */
// Icon paths for the run button's play/pause states.
const PLAY_ICON_PATH =
  "M2.25 12c0-5.385 4.365-9.75 9.75-9.75s9.75 4.365 9.75 9.75-4.365 9.75-9.75 9.75S2.25 17.385 2.25 12Zm14.024-.983a1.125 1.125 0 0 1 0 1.966l-5.603 3.113A1.125 1.125 0 0 1 9 15.113V8.887c0-.857.921-1.4 1.671-.983l5.603 3.113Z";
const PAUSE_ICON_PATH =
  "M2.25 12c0-5.385 4.365-9.75 9.75-9.75s9.75 4.365 9.75 9.75-4.365 9.75-9.75 9.75S2.25 17.385 2.25 12ZM9 8.25a.75.75 0 0 0-.75.75v6c0 .414.336.75.75.75h.75a.75.75 0 0 0 .75-.75V9a.75.75 0 0 0-.75-.75H9Zm5.25 0a.75.75 0 0 0-.75.75v6c0 .414.336.75.75.75H15a.75.75 0 0 0 .75-.75V9a.75.75 0 0 0-.75-.75h-.75Z";

function setRunButtonState(paused) {
  const button = document.getElementById("run-button");
  if (!button) return;
  button.querySelector("svg path")?.setAttribute("d", paused ? PLAY_ICON_PATH : PAUSE_ICON_PATH);
  const label = button.querySelector("span");
  if (label) label.textContent = paused ? "Run" : "Pause";
}

// Set up the run button as a play/pause toggle for continuous tile updating.
document.getElementById("run-button")?.addEventListener("click", () => {
  if (!window.editor) return;

  if (isPaused) {
    const parsedSeed = parseInt(document.getElementById("worldSeedInput")?.value ?? "0", 10);
    const worldSeed = Number.isFinite(parsedSeed) ? parsedSeed : 0;
    const codeEditorText = window.editor.getValue();

    const paramsChanged =
      !currentRunParams || currentRunParams.userInput !== codeEditorText || currentRunParams.worldSeed !== worldSeed;

    if (paramsChanged) {
      // Code or seed changed, so any cached tiles are stale.
      TILE_CACHE.clear();
      currentRunParams = { userInput: codeEditorText, worldSeed };
      SKETCH_CONTENT.text = "";
      CAMERA.needsCentering = true;
    }

    isPaused = false;
  } else {
    isPaused = true;
  }

  setRunButtonState(isPaused);
});

// Add Shift+Enter keyboard shortcut to run the code.
document.addEventListener("keydown", (event) => {
  if (event.shiftKey && event.key === "Enter") {
    document.getElementById("run-button")?.click();
    event.preventDefault();
  }
});