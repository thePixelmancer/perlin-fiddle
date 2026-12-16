// Turns the Molang-text form of TERRAIN (setup / chunk / column as strings or arrays of strings, blocks as a list
// of { condition, places_block } rules) into the setup() / chunk() / column() / block() function text the voxel worker runs.
// Loaded by the voxel worker with importScripts, so it has to stay a plain (non-module) script.
//
// The strings are Molang that is also valid JS, and they are copied into the functions as written. That is why
// anything beyond Molang only works here and not in the game.

const CHUNK_STEP_NAME = "__terrain_chunk";

/** A step is a string, or an array of strings that is joined without a separator (so lines can be commented). */
const textOf = (step) => (Array.isArray(step) ? step.join("") : typeof step === "string" ? step : "").trim();
const hasStatements = (code) => /\breturn\b|;/.test(code);

/** Throws with the stage name if the code does not parse, since the combined script could not say which part is wrong. */
function checkSyntax(stage, body) {
  try {
    new Function("v", "variable", "q", "query", "math", body);
  } catch (error) {
    throw new Error(`${stage}: ${error.message}`);
  }
}

/** Returns the function declarations for a terrain object written as Molang text. */
function flattenTerrain(terrain) {
  if (!Array.isArray(terrain.blocks)) throw new Error("Terrain: blocks must be an array of { condition, places_block } rules");

  const setup = textOf(terrain.setup);
  const chunk = textOf(terrain.chunk);
  const column = textOf(terrain.column);
  const conditions = terrain.blocks.map((rule) => textOf(rule?.condition));

  // Unset variables read as 0 in Minecraft, so every `v.name` the steps mention starts at 0 on the base object.
  const names = [...new Set([...[setup, chunk, column, ...conditions].join("\n").matchAll(/\b(?:v|variable)\.([A-Za-z_]\w*)/g)].map((match) => match[1]))];

  checkSyntax("Setup", setup);
  if (chunk) checkSyntax("Chunk", chunk);
  if (column) checkSyntax("Column", column);

  const rules = conditions.map((text, index) => {
    if (!text) return "";
    checkSyntax(`Block rule ${index + 1}`, hasStatements(text) ? text : `return (${text}\n);`);
    const condition = hasStatements(text) ? `(function () {\n${text}\n})()` : `(${text}\n)`;
    return `  if (${condition}) return ${JSON.stringify(terrain.blocks[index].places_block ?? null)};`;
  });

  const parts = [`function setup() {\n  for (const name of ${JSON.stringify(names)}) if (!(name in v)) v[name] = 0;\n${setup}\n}`];

  // The worker only skips a chunk on an explicit `return false`; Molang skips on 0.
  if (chunk) {
    parts.push(
      `function ${CHUNK_STEP_NAME}() {\n${chunk}\n}`,
      `function chunk() {\n  const result = ${CHUNK_STEP_NAME}();\n  return result === 0 || result === false ? false : undefined;\n}`
    );
  }
  // The column returns its value as written; the worker skips the column when it is falsy.
  if (column) parts.push(`function column() {\n${column}\n}`);

  parts.push(`function block() {\n${rules.filter(Boolean).join("\n")}\n  return null;\n}`);
  return parts.join("\n\n");
}
