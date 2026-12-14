// Runs in a dedicated Worker thread so heavy per-tile generation never blocks
// the main UI thread (and thus never lags panning/zooming of the viewport).
importScripts("./noise.js");

// Silence user console output; it would otherwise flood the devtools console once per pixel.
self.console = { log() {}, error() {}, warn() {}, info() {} };

const MATH_LIBRARY = Object.freeze({
  abs: Math.abs,
  sin: Math.sin,
  cos: Math.cos,
  clamp: (value, min, max) => Math.max(min, Math.min(max, value)),
  ceil: Math.ceil,
  floor: Math.floor,
  trunc: Math.trunc,
  round: Math.round,
  mod: (value, denominator) => value % denominator,
  pow: Math.pow,
  sqrt: Math.sqrt,
  exp: Math.exp,
  pi: Math.PI,
  max: Math.max,
  min: Math.min,
  min_angle: (value) => {
    let angle = value % (2 * Math.PI);
    if (angle > Math.PI) angle -= 2 * Math.PI;
    if (angle < -Math.PI) angle += 2 * Math.PI;
    return angle;
  },
  asin: Math.asin,
  acos: Math.acos,
  atan: Math.atan,
  atan2: Math.atan2,
  random: (low, high) => Math.random() * (high - low) + low,
  random_integer: (low, high) => Math.floor(Math.random() * (high - low + 1)) + low,
  die_roll: (num, low, high) => {
    let sum = 0;
    for (let i = 0; i < num; i++) {
      sum += Math.random() * (high - low) + low;
    }
    return sum / num;
  },
  die_roll_integer: (num, low, high) => {
    let sum = 0;
    for (let i = 0; i < num; i++) {
      sum += Math.floor(Math.random() * (high - low + 1)) + low;
    }
    return Math.floor(sum / num);
  },
  hermite_blend: (value) => value * value * (3 - 2 * value),
  lerp: (start, end, t) => start + (end - start) * t,
  lerprotate: (start, end, t) => {
    let diff = end - start;
    if (diff > Math.PI) diff -= 2 * Math.PI;
    if (diff < -Math.PI) diff += 2 * Math.PI;
    return start + diff * t;
  },
  ln: Math.log,
});

function createQueryLibrary(worldSeed) {
  return Object.freeze({
    seed: Number.isFinite(worldSeed) ? worldSeed : 0,
    noise: queryNoise,
  });
}

// User code receives world coordinates as `v.originx`/`v.originz` (or `variable`),
// plus the `math` and `query` (`q`) libraries.
function createUserFunction(userInput) {
  return new Function(
    "x",
    "y",
    "math",
    "query",
    `
      const variable = {
        originx: x,
        originz: y,
        worldx: x,
        worldz: y,
      };
      const v = variable;
      const q = query;

      ${userInput}

      return 0;
    `
  );
}

// Generate a single tile of pixels. World coordinates are offset by the tile
// position so noise stays continuous across tile boundaries, allowing the
// world to be explored infinitely rather than generating one fixed image.
function generateTilePixels(userInput, worldSeed, tileX, tileY, tileSize) {
  const query = createQueryLibrary(worldSeed);
  const userFunction = createUserFunction(userInput);

  const pixelArray = new Uint8ClampedArray(tileSize * tileSize * 4);
  let writeIdx = 0;

  const worldOffsetX = tileX * tileSize;
  const worldOffsetY = tileY * tileSize;

  for (let localY = 0; localY < tileSize; localY++) {
    const worldY = worldOffsetY + localY;
    for (let localX = 0; localX < tileSize; localX++) {
      const worldX = worldOffsetX + localX;
      const colorResult = userFunction(worldX, worldY, MATH_LIBRARY, query);

      let r = 0,
        g = 0,
        b = 0;

      if (colorResult && typeof colorResult === "object") {
        r = colorResult.r ?? 0;
        g = colorResult.g ?? 0;
        b = colorResult.b ?? 0;
      } else if (typeof colorResult === "number") {
        r = g = b = Math.max(0, Math.min(1, colorResult));
      }

      pixelArray[writeIdx++] = Math.round(r * 255);
      pixelArray[writeIdx++] = Math.round(g * 255);
      pixelArray[writeIdx++] = Math.round(b * 255);
      pixelArray[writeIdx++] = 255; // alpha
    }
  }

  return pixelArray;
}

self.onmessage = (event) => {
  const { userInput, worldSeed = 0, tileX, tileY, tileSize } = event.data;

  try {
    const pixelArray = generateTilePixels(userInput, worldSeed, tileX, tileY, tileSize);

    // Transfer the underlying buffer back to avoid copying
    self.postMessage({ type: "tile", tileX, tileY, tileSize, message: pixelArray }, [pixelArray.buffer]);
  } catch (error) {
    self.postMessage({ type: "error", message: `Error: ${error.message}`, tileX, tileY });
  }
};
