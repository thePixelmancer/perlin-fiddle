// Runs in a dedicated Worker thread so heavy per-chunk generation never blocks
// the main UI thread. For each chunk request it evaluates the user script once
// per block, then builds a face-culled, ambient-occluded mesh from the result.
importScripts("./noise.js");

// Silence user console output; it would otherwise flood the devtools console once per block.
self.console = { log() {}, error() {}, warn() {}, info() {} };

const CHUNK_SIZE = 16;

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

/**
 * q.noise is 2D, so scripts that shape terrain from (x, z) alone call it with
 * identical arguments for every Y in a column. Results are remembered per call
 * *position* within one block evaluation and reused when the arguments match, so
 * those repeated calls are skipped. Arguments are always compared, so scripts
 * whose call sequence varies between blocks still get correct values.
 */
function createCachedNoise(noise) {
  const cachedX = [];
  const cachedZ = [];
  const cachedResult = [];
  let callIndex = 0;

  const cachedNoise = (x, z) => {
    const i = callIndex++;
    if (cachedX[i] === x && cachedZ[i] === z) return cachedResult[i];
    cachedX[i] = x;
    cachedZ[i] = z;
    return (cachedResult[i] = noise(x, z));
  };
  cachedNoise.startBlock = () => {
    callIndex = 0;
  };
  return cachedNoise;
}

function createQueryLibrary(worldSeed, noise) {
  return Object.freeze({
    seed: Number.isFinite(worldSeed) ? worldSeed : 0,
    noise,
  });
}

// User code receives block coordinates as `v.originx`/`v.originy`/`v.originz` (or `variable`),
// plus the `math` and `query` (`q`) libraries. Returning nothing leaves the block as air.
function createUserFunction(userInput) {
  return new Function(
    "x",
    "y",
    "z",
    "math",
    "query",
    `
      const variable = {
        originx: x,
        originy: y,
        originz: z,
        worldx: x,
        worldy: y,
        worldz: z,
      };
      const v = variable;
      const q = query;

      ${userInput}

      return null;
    `
  );
}

const toByte = (channel) => Math.round(Math.max(0, Math.min(1, channel || 0)) * 255);

/**
 * Convert a script result to a packed block: 0 is air, anything else is
 * 0xFF000000 | rgb (the alpha bit keeps pure black distinct from air).
 * Falsy results (null, undefined, false, 0, NaN, "") are air. An object with an r, g or b
 * property is a color in 0-1; any other truthy result is solid white.
 */
function toBlock(result) {
  if (!result) return 0;

  let r = 1,
    g = 1,
    b = 1;
  if (typeof result === "object" && ("r" in result || "g" in result || "b" in result)) {
    r = result.r;
    g = result.g;
    b = result.b;
  }

  return (0xff000000 | (toByte(r) << 16) | (toByte(g) << 8) | toByte(b)) >>> 0;
}

// Padded block grid: one extra layer on every side so face culling and ambient
// occlusion at chunk edges see the neighboring blocks. Y is the fastest-varying axis.
const PAD_XZ = CHUNK_SIZE + 2;

function generateBlocks(userInput, worldSeed, chunkX, chunkZ, yMin, height) {
  const noise = createCachedNoise(queryNoise);
  const query = createQueryLibrary(worldSeed, noise);
  const userFunction = createUserFunction(userInput);

  const padY = height + 2;
  const blocks = new Uint32Array(PAD_XZ * PAD_XZ * padY);

  for (let px = 0; px < PAD_XZ; px++) {
    const worldX = chunkX * CHUNK_SIZE + px - 1;
    for (let pz = 0; pz < PAD_XZ; pz++) {
      const worldZ = chunkZ * CHUNK_SIZE + pz - 1;
      const columnStart = (px * PAD_XZ + pz) * padY + 1;
      for (let y = 0; y < height; y++) {
        noise.startBlock();
        blocks[columnStart + y] = toBlock(userFunction(worldX, yMin + y, worldZ, MATH_LIBRARY, query));
      }
    }
  }

  return blocks;
}

// ---------------------------------------------------------------------------
// Meshing
// ---------------------------------------------------------------------------

// Directional shading, matching Minecraft's face brightness.
const FACE_DEFS = [
  { axis: 0, sign: 1, u: 1, v: 2, shade: 0.6 }, // +X
  { axis: 0, sign: -1, u: 2, v: 1, shade: 0.6 }, // -X
  { axis: 1, sign: 1, u: 2, v: 0, shade: 1.0 }, // +Y
  { axis: 1, sign: -1, u: 0, v: 2, shade: 0.5 }, // -Y
  { axis: 2, sign: 1, u: 0, v: 1, shade: 0.8 }, // +Z
  { axis: 2, sign: -1, u: 1, v: 0, shade: 0.8 }, // -Z
];
// (u, v) are chosen so u x v points along the face normal, which makes the
// corner order (0,0) (1,0) (1,1) (0,1) counter-clockwise when seen from outside.
const CORNERS = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1],
];
const AO_BRIGHTNESS = [0.5, 0.68, 0.84, 1];

/** Precompute, per face and corner, the vertex offset and the three neighbor offsets used for ambient occlusion. */
function buildFaceTable(padY) {
  const stride = [PAD_XZ * padY, 1, padY]; // index delta per +1 along x, y, z

  return FACE_DEFS.map(({ axis, sign, u, v, shade }) => ({
    shade,
    neighborOffset: sign * stride[axis],
    corners: CORNERS.map(([cu, cv]) => {
      const vertex = [0, 0, 0];
      vertex[axis] = sign > 0 ? 1 : 0;
      vertex[u] = cu;
      vertex[v] = cv;

      const du = (cu ? 1 : -1) * stride[u];
      const dv = (cv ? 1 : -1) * stride[v];
      return { vertex, side1: sign * stride[axis] + du, side2: sign * stride[axis] + dv, diagonal: sign * stride[axis] + du + dv };
    }),
  }));
}

function buildMesh(blocks, height, yMin) {
  const padY = height + 2;
  const faces = buildFaceTable(padY);

  let positions = new Float32Array(3 * 4 * 1024);
  let colors = new Uint8Array(3 * 4 * 1024);
  let faceColors = new Uint8Array(3 * 1024); // Unshaded block color per quad, used by the hover inspector.
  let indices = new Uint32Array(6 * 1024);
  let vertexCount = 0;
  let indexCount = 0;

  const growIfNeeded = () => {
    if ((vertexCount + 4) * 3 > positions.length) {
      const nextPositions = new Float32Array(positions.length * 2);
      nextPositions.set(positions);
      positions = nextPositions;
      const nextColors = new Uint8Array(colors.length * 2);
      nextColors.set(colors);
      colors = nextColors;
      const nextFaceColors = new Uint8Array(faceColors.length * 2);
      nextFaceColors.set(faceColors);
      faceColors = nextFaceColors;
    }
    if (indexCount + 6 > indices.length) {
      const nextIndices = new Uint32Array(indices.length * 2);
      nextIndices.set(indices);
      indices = nextIndices;
    }
  };

  const ao = new Array(4);

  for (let x = 1; x <= CHUNK_SIZE; x++) {
    for (let z = 1; z <= CHUNK_SIZE; z++) {
      const columnStart = (x * PAD_XZ + z) * padY;
      for (let py = 1; py <= height; py++) {
        const index = columnStart + py;
        const block = blocks[index];
        if (block === 0) continue;

        const red = (block >>> 16) & 255;
        const green = (block >>> 8) & 255;
        const blue = block & 255;

        for (const face of faces) {
          const neighbor = index + face.neighborOffset;
          if (blocks[neighbor] !== 0) continue;

          growIfNeeded();

          for (let c = 0; c < 4; c++) {
            const corner = face.corners[c];
            const side1 = blocks[index + corner.side1] !== 0 ? 1 : 0;
            const side2 = blocks[index + corner.side2] !== 0 ? 1 : 0;
            const diagonal = blocks[index + corner.diagonal] !== 0 ? 1 : 0;
            const level = side1 && side2 ? 0 : 3 - (side1 + side2 + diagonal);
            ao[c] = level;

            const brightness = face.shade * AO_BRIGHTNESS[level];
            const o = (vertexCount + c) * 3;
            positions[o] = x - 1 + corner.vertex[0];
            positions[o + 1] = yMin + py - 1 + corner.vertex[1];
            positions[o + 2] = z - 1 + corner.vertex[2];
            colors[o] = red * brightness;
            colors[o + 1] = green * brightness;
            colors[o + 2] = blue * brightness;
          }

          // Split the quad along the diagonal with the smaller AO difference to avoid shading seams.
          const v0 = vertexCount;
          const faceOffset = (vertexCount / 4) * 3;
          faceColors[faceOffset] = red;
          faceColors[faceOffset + 1] = green;
          faceColors[faceOffset + 2] = blue;
          if (ao[0] + ao[2] >= ao[1] + ao[3]) {
            indices.set([v0, v0 + 1, v0 + 2, v0, v0 + 2, v0 + 3], indexCount);
          } else {
            indices.set([v0 + 1, v0 + 2, v0 + 3, v0 + 1, v0 + 3, v0], indexCount);
          }
          vertexCount += 4;
          indexCount += 6;
        }
      }
    }
  }

  return {
    positions: positions.slice(0, vertexCount * 3),
    colors: colors.slice(0, vertexCount * 3),
    faceColors: faceColors.slice(0, (vertexCount / 4) * 3),
    indices: indices.slice(0, indexCount),
  };
}

// Side order of the edge data: +X, -X, +Z, -Z.
const EDGE_SIDES = [
  { alongX: false, blockX: CHUNK_SIZE, neighborDx: 1, neighborDz: 0 },
  { alongX: false, blockX: 1, neighborDx: -1, neighborDz: 0 },
  { alongX: true, blockZ: CHUNK_SIZE, neighborDx: 0, neighborDz: 1 },
  { alongX: true, blockZ: 1, neighborDx: 0, neighborDz: -1 },
];

/**
 * Blocks on the chunk's four vertical sides that are solid and whose neighbor across the border is
 * solid too, so the mesher culled that face. The main thread builds a cross-section from this
 * only while the neighboring chunk isn't on screen. Layout: [side][along][y], 0 = no face.
 */
function buildEdgeFaces(blocks, height) {
  const padY = height + 2;
  const edges = new Uint32Array(4 * CHUNK_SIZE * height);

  EDGE_SIDES.forEach((side, sideIndex) => {
    for (let along = 0; along < CHUNK_SIZE; along++) {
      const x = side.alongX ? along + 1 : side.blockX;
      const z = side.alongX ? side.blockZ : along + 1;
      const columnStart = (x * PAD_XZ + z) * padY;
      const neighborStart = ((x + side.neighborDx) * PAD_XZ + z + side.neighborDz) * padY;
      const outStart = (sideIndex * CHUNK_SIZE + along) * height;
      for (let y = 0; y < height; y++) {
        const block = blocks[columnStart + y + 1];
        if (block !== 0 && blocks[neighborStart + y + 1] !== 0) edges[outStart + y] = block;
      }
    }
  });

  return edges;
}

self.onmessage = (event) => {
  const { runId, userInput, worldSeed = 0, chunkX, chunkZ, yMin, yMax } = event.data;

  try {
    const startTime = performance.now();
    const height = yMax - yMin + 1;
    const blocks = generateBlocks(userInput, worldSeed, chunkX, chunkZ, yMin, height);
    const { positions, colors, faceColors, indices } = buildMesh(blocks, height, yMin);

    const edges = buildEdgeFaces(blocks, height);

    self.postMessage(
      { type: "chunk", runId, chunkX, chunkZ, positions, colors, faceColors, indices, edges, elapsed: performance.now() - startTime },
      [positions.buffer, colors.buffer, faceColors.buffer, indices.buffer, edges.buffer]
    );
  } catch (error) {
    self.postMessage({ type: "error", runId, chunkX, chunkZ, message: `Error: ${error.message}` });
  }
};
