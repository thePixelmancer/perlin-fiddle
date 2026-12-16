// Runs in a dedicated Worker thread so heavy per-chunk generation never blocks
// the main UI thread. For each chunk request it runs the TERRAIN setup and chunk steps once, column once per X/Z column and
// blocks once per block in it, then builds a face-culled, ambient-occluded mesh.
importScripts("./noise.js", "./blocks.js", "./terrain-object.js");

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

function createQueryLibrary(worldSeed) {
  return Object.freeze({
    seed: Number.isFinite(worldSeed) ? worldSeed : 0,
    noise: queryNoise,
  });
}

/**
 * The user's code defines `TERRAIN` (written `export const TERRAIN = { ... }` so it can be shared with the addon).
 * It is evaluated once to read that object, and its shape says how to run it:
 * - setup, chunk and column are functions and blocks is a function: they run as they are.
 * - setup, chunk and column are Molang text (a string or an array of strings) and blocks is a list of
 *   { condition, places_block } rules: see flattenTerrain(), which turns them into the same functions.
 * Either way they see the shared variable object as `v` (or `variable`), plus the `math` and `query` (`q`)
 * libraries. Their `v` is rebound with bind(): setup() and then chunk() run once on a base object (chunk() with
 * v.chunkx/v.chunkz set), then every column gets a copy of it with v.originx/v.originz set, and column() and
 * block() run on that copy (block() with v.originy set as well).
 */
const TERRAIN_STEPS = ["setup", "chunk", "column"];
const TERRAIN_HELP = "define the terrain with `export const TERRAIN = { setup, column, blocks }`";

/** Builds a factory that runs `body` with v, variable, q, query and math in scope and returns `result` plus bind(). */
function buildFactory(body, result) {
  try {
    return new Function(
      "math",
      "query",
      `
      let v = null;
      let variable = null;
      const q = query;

      ${body}

      return {
        ${result},
        bind: (object) => {
          v = variable = object;
        },
      };
    `
    );
  } catch (error) {
    throw new Error(`Script: ${error.message}`);
  }
}

const asFunction = (step) => (typeof step === "function" ? step : null);

function createScriptFactory(source) {
  // Only the `export` keyword is removed, so the same text also works as a module in the addon.
  const evaluate = buildFactory(source.replace(/\bexport\s+(default\s+)?/g, ""), 'terrain: typeof TERRAIN === "undefined" ? undefined : TERRAIN');

  let terrain;
  try {
    terrain = evaluate(MATH_LIBRARY, createQueryLibrary(0)).terrain;
  } catch (error) {
    throw new Error(`Script: ${error.message}`);
  }
  if (!terrain || typeof terrain !== "object") throw new Error(`Script: ${TERRAIN_HELP}`);
  if (terrain.blocks === undefined) throw new Error("Script: TERRAIN.blocks is missing");

  const steps = [...TERRAIN_STEPS.map((name) => terrain[name]), terrain.blocks].filter((step) => step !== undefined);
  const functionCount = steps.filter((step) => typeof step === "function").length;

  if (functionCount === 0) {
    return buildFactory(
      flattenTerrain(terrain),
      'setup, chunk: typeof chunk === "function" ? chunk : null, column: typeof column === "function" ? column : null, block'
    );
  }
  if (functionCount < steps.length) throw new Error("Script: setup, chunk, column and blocks must all be functions, or all be Molang text, not a mix");

  return (math, query) => {
    const { terrain: current, bind } = evaluate(math, query);
    return { setup: asFunction(current.setup), chunk: asFunction(current.chunk), column: asFunction(current.column), block: current.blocks, bind };
  };
}

let compiledSource = null;
let compiledFactory = null;

/** The script factory for the code, compiled once per distinct source; call it with (math, query) for each chunk. */
function compileScript(source) {
  if (source !== compiledSource) {
    compiledFactory = createScriptFactory(source);
    compiledSource = source;
  }
  return compiledFactory;
}

const toByte = (channel) => Math.round(Math.max(0, Math.min(1, channel || 0)) * 255);

/**
 * Blocks are packed as alpha << 24 | r << 16 | g << 8 | b, where alpha is the opacity (1-255).
 * It is never 0, so even pure black stays distinct from air (0).
 */
const packBlock = (r, g, b, opacity = 1) => ((Math.max(1, toByte(opacity)) << 24) | (r << 16) | (g << 8) | b) >>> 0;
const isOpaque = (block) => block >>> 24 === 255;

/** A face is drawn unless it is hidden by an opaque neighbor, or by an identical transparent one (water inside water). */
const isFaceVisible = (block, neighbor) => neighbor === 0 || (!isOpaque(neighbor) && (isOpaque(block) || block !== neighbor));

/**
 * Blocks with a separate side color (see blocks.js), keyed by their packed top color. A script color that
 * exactly matches such a block's top color is drawn with the same sides.
 */
const SIDED_BLOCKS = new Map();
for (const { color, side, opacity } of Object.values(BLOCKS)) {
  if (side && opacity === undefined) SIDED_BLOCKS.set(packBlock(color[0], color[1], color[2]), side);
}

/**
 * Convert a script result to a packed block, 0 being air.
 * - Falsy results (null, undefined, false, 0, NaN, "") are air.
 * - A string is a block name from blocks.js ("minecraft:stone"); "minecraft:air" is air.
 * - An object with an r, g or b property is a color in 0-1.
 * - Anything else truthy (including unknown block names) is solid white.
 */
function toBlock(result) {
  if (!result) return 0;

  if (typeof result === "string") {
    const name = normalizeBlockName(result);
    if (AIR_BLOCKS.has(name)) return 0;

    const entry = BLOCKS[name];
    if (entry) return packBlock(entry.color[0], entry.color[1], entry.color[2], entry.opacity);
    return packBlock(255, 255, 255);
  }

  if (typeof result === "object" && ("r" in result || "g" in result || "b" in result)) {
    return packBlock(toByte(result.r), toByte(result.g), toByte(result.b));
  }

  return packBlock(255, 255, 255);
}

// Padded block grid: one extra layer on every side so face culling and ambient
// occlusion at chunk edges see the neighboring blocks. Y is the fastest-varying axis.
const PAD_XZ = CHUNK_SIZE + 2;

function generateBlocks(source, worldSeed, chunkX, chunkZ, yMin, height) {
  const query = createQueryLibrary(worldSeed);
  const script = compileScript(source)(MATH_LIBRARY, query);

  const padY = height + 2;
  const blocks = new Uint32Array(PAD_XZ * PAD_XZ * padY);

  let stage = "Setup";
  try {
    const base = {};
    script.bind(base);
    script.setup?.();

    stage = "Chunk";
    const chunkOriginX = chunkX * CHUNK_SIZE;
    const chunkOriginZ = chunkZ * CHUNK_SIZE;
    Object.assign(base, { chunkx: chunkX, chunkz: chunkZ, originx: chunkOriginX, originz: chunkOriginZ, worldx: chunkOriginX, worldz: chunkOriginZ });
    // Only an explicit `return false` skips the chunk; no return value generates it.
    if (script.chunk && script.chunk() === false) return blocks;

    for (let px = 0; px < PAD_XZ; px++) {
      const worldX = chunkX * CHUNK_SIZE + px - 1;
      for (let pz = 0; pz < PAD_XZ; pz++) {
        const worldZ = chunkZ * CHUNK_SIZE + pz - 1;
        const v = Object.assign({}, base, { originx: worldX, originz: worldZ, worldx: worldX, worldz: worldZ });
        script.bind(v);

        stage = "Column";
        // column() must return a value: a falsy one (0, false...) skips the column, like Molang's 0.
        if (script.column && !script.column()) continue;
        if (!script.block) continue;

        stage = "Block";
        const columnStart = (px * PAD_XZ + pz) * padY + 1;
        for (let y = 0; y < height; y++) {
          v.originy = v.worldy = yMin + y;
          blocks[columnStart + y] = toBlock(script.block());
        }
      }
    }
  } catch (error) {
    throw new Error(`${stage}: ${error.message}`);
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

  return FACE_DEFS.map(({ axis, sign, u, v, shade }) => {
    const corners = CORNERS.map(([cu, cv]) => {
      const vertex = [0, 0, 0];
      vertex[axis] = sign > 0 ? 1 : 0;
      vertex[u] = cu;
      vertex[v] = cv;

      const du = (cu ? 1 : -1) * stride[u];
      const dv = (cv ? 1 : -1) * stride[v];
      return { vertex, partner: -1, side1: sign * stride[axis] + du, side2: sign * stride[axis] + dv, diagonal: sign * stride[axis] + du + dv };
    });

    // On a side face, each corner's partner is the one straight above or below it.
    if (axis !== 1) {
      corners.forEach((corner) => {
        corner.partner = corners.findIndex((other) => other.vertex[1] !== corner.vertex[1] && other.vertex[0] === corner.vertex[0] && other.vertex[2] === corner.vertex[2]);
      });
    }

    return { axis, sign, shade, neighborOffset: sign * stride[axis], corners };
  });
}

/** Growable geometry arrays for one mesh. Opaque meshes store RGB vertex colors, transparent ones RGBA. */
class MeshBuffer {
  constructor(colorSize) {
    this.colorSize = colorSize;
    this.positions = new Float32Array(3 * 4 * 256);
    this.colors = new Uint8Array(colorSize * 4 * 256);
    this.faceColors = new Uint8Array(3 * 256); // Unshaded block color per quad, used by the hover inspector.
    this.indices = new Uint32Array(6 * 256);
    this.vertexCount = 0;
    this.indexCount = 0;
  }

  /** Make room for one more quad. */
  reserve() {
    if ((this.vertexCount + 4) * 3 > this.positions.length) {
      this.positions = grow(this.positions, Float32Array);
      this.colors = grow(this.colors, Uint8Array);
      this.faceColors = grow(this.faceColors, Uint8Array);
    }
    if (this.indexCount + 6 > this.indices.length) this.indices = grow(this.indices, Uint32Array);
  }

  finish() {
    return {
      positions: this.positions.slice(0, this.vertexCount * 3),
      colors: this.colors.slice(0, this.vertexCount * this.colorSize),
      faceColors: this.faceColors.slice(0, (this.vertexCount / 4) * 3),
      indices: this.indices.slice(0, this.indexCount),
    };
  }
}

function grow(array, ArrayType) {
  const next = new ArrayType(array.length * 2);
  next.set(array);
  return next;
}

function buildMesh(blocks, height, yMin) {
  const padY = height + 2;
  const faces = buildFaceTable(padY);

  const solid = new MeshBuffer(3);
  const transparent = new MeshBuffer(4);

  const ao = new Array(4);
  const cornerBrightness = new Array(4);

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
        const sided = SIDED_BLOCKS.get(block);
        const buffer = isOpaque(block) ? solid : transparent;
        const colorSize = buffer.colorSize;

        for (const face of faces) {
          const neighbor = index + face.neighborOffset;
          if (!isFaceVisible(block, blocks[neighbor])) continue;

          // Ambient occlusion brightness per corner.
          for (let c = 0; c < 4; c++) {
            const corner = face.corners[c];
            const side1 = isOpaque(blocks[index + corner.side1]) ? 1 : 0;
            const side2 = isOpaque(blocks[index + corner.side2]) ? 1 : 0;
            const diagonal = isOpaque(blocks[index + corner.diagonal]) ? 1 : 0;
            const level = side1 && side2 ? 0 : 3 - (side1 + side2 + diagonal);
            ao[c] = level;
            cornerBrightness[c] = face.shade * AO_BRIGHTNESS[level];
          }

          // A block with a side color draws its bottom in that color and its sides as two stacked quads.
          const splitSide = sided !== undefined && face.axis !== 1;
          const segmentCount = splitSide ? 2 : 1;
          for (let segment = 0; segment < segmentCount; segment++) {
            let y0 = 0;
            let y1 = 1;
            let r = red;
            let g = green;
            let b = blue;
            if (sided !== undefined && (splitSide ? segment === 0 : face.sign < 0)) [r, g, b] = sided;
            if (splitSide) {
              if (segment === 0) y1 = 1 - SIDE_STRIP_HEIGHT;
              else y0 = 1 - SIDE_STRIP_HEIGHT;
            }

            buffer.reserve();
            const { positions, colors, faceColors, indices, vertexCount, indexCount } = buffer;

            for (let c = 0; c < 4; c++) {
              const corner = face.corners[c];
              const isTop = corner.vertex[1] === 1;
              const y = isTop ? y1 : y0;

              let brightness = cornerBrightness[c];
              if (corner.partner >= 0) {
                const partnerBrightness = cornerBrightness[corner.partner];
                const bottom = isTop ? partnerBrightness : brightness;
                const top = isTop ? brightness : partnerBrightness;
                brightness = bottom + (top - bottom) * y;
              }

              const o = (vertexCount + c) * 3;
              positions[o] = x - 1 + corner.vertex[0];
              positions[o + 1] = yMin + py - 1 + y;
              positions[o + 2] = z - 1 + corner.vertex[2];

              const co = (vertexCount + c) * colorSize;
              colors[co] = r * brightness;
              colors[co + 1] = g * brightness;
              colors[co + 2] = b * brightness;
              if (colorSize === 4) colors[co + 3] = block >>> 24;
            }

            // Split the quad along the diagonal with the smaller AO difference to avoid shading seams.
            const v0 = vertexCount;
            const faceOffset = (vertexCount / 4) * 3;
            faceColors[faceOffset] = r;
            faceColors[faceOffset + 1] = g;
            faceColors[faceOffset + 2] = b;
            if (ao[0] + ao[2] >= ao[1] + ao[3]) {
              indices.set([v0, v0 + 1, v0 + 2, v0, v0 + 2, v0 + 3], indexCount);
            } else {
              indices.set([v0 + 1, v0 + 2, v0 + 3, v0 + 1, v0 + 3, v0], indexCount);
            }
            buffer.vertexCount += 4;
            buffer.indexCount += 6;
          }
        }
      }
    }
  }

  return { solid: solid.finish(), transparent: transparent.finish() };
}

// Side order of the edge data: +X, -X, +Z, -Z.
const EDGE_SIDES = [
  { alongX: false, blockX: CHUNK_SIZE, neighborDx: 1, neighborDz: 0 },
  { alongX: false, blockX: 1, neighborDx: -1, neighborDz: 0 },
  { alongX: true, blockZ: CHUNK_SIZE, neighborDx: 0, neighborDz: 1 },
  { alongX: true, blockZ: 1, neighborDx: 0, neighborDz: -1 },
];

/**
 * Blocks on the chunk's four vertical sides whose face the mesher culled because of the neighbor
 * across the border. The main thread builds a cross-section from this only while the neighboring
 * chunk isn't on screen. Layout: [side][along][y], 0 = no face. For blocks with a side color, `edges`
 * holds that side color and `tops` the color of the strip along the top of the face (0 = no strip).
 */
function buildEdgeFaces(blocks, height) {
  const padY = height + 2;
  const edges = new Uint32Array(4 * CHUNK_SIZE * height);
  const tops = new Uint32Array(edges.length);

  EDGE_SIDES.forEach((side, sideIndex) => {
    for (let along = 0; along < CHUNK_SIZE; along++) {
      const x = side.alongX ? along + 1 : side.blockX;
      const z = side.alongX ? side.blockZ : along + 1;
      const columnStart = (x * PAD_XZ + z) * padY;
      const neighborStart = ((x + side.neighborDx) * PAD_XZ + z + side.neighborDz) * padY;
      const outStart = (sideIndex * CHUNK_SIZE + along) * height;
      for (let y = 0; y < height; y++) {
        const block = blocks[columnStart + y + 1];
        const neighbor = blocks[neighborStart + y + 1];
        if (block !== 0 && neighbor !== 0 && !isFaceVisible(block, neighbor)) {
          const sided = SIDED_BLOCKS.get(block);
          edges[outStart + y] = sided ? packBlock(sided[0], sided[1], sided[2]) : block;
          if (sided) tops[outStart + y] = block;
        }
      }
    }
  });

  return { edges, tops };
}

self.onmessage = (event) => {
  const { runId, code = "", worldSeed = 0, chunkX, chunkZ, yMin, yMax } = event.data;

  try {
    const startTime = performance.now();
    const height = yMax - yMin + 1;
    const blocks = generateBlocks(code, worldSeed, chunkX, chunkZ, yMin, height);
    const { solid, transparent } = buildMesh(blocks, height, yMin);
    const { edges, tops } = buildEdgeFaces(blocks, height);

    self.postMessage(
      {
        type: "chunk",
        runId,
        chunkX,
        chunkZ,
        positions: solid.positions,
        colors: solid.colors,
        faceColors: solid.faceColors,
        indices: solid.indices,
        transparentPositions: transparent.positions,
        transparentColors: transparent.colors,
        transparentIndices: transparent.indices,
        edges,
        edgeTops: tops,
        stripHeight: SIDE_STRIP_HEIGHT,
        elapsed: performance.now() - startTime,
      },
      [
        solid.positions.buffer,
        solid.colors.buffer,
        solid.faceColors.buffer,
        solid.indices.buffer,
        transparent.positions.buffer,
        transparent.colors.buffer,
        transparent.indices.buffer,
        edges.buffer,
        tops.buffer,
      ]
    );
  } catch (error) {
    self.postMessage({ type: "error", runId, chunkX, chunkZ, message: `Error: ${error.message}` });
  }
};
