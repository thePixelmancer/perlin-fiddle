const FEEDBACK_DURATION_MS = 2000;

/** Parse a world seed, falling back to 0 for anything that is not a finite integer. */
export function parseWorldSeed(value) {
  const parsed = parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function getWorldSeed() {
  return parseWorldSeed(document.getElementById("worldSeedInput")?.value);
}

/** Temporarily replace a button's label (and optionally highlight it) as user feedback. */
export function flashButton(button, label, { highlightClass } = {}) {
  const labelEl = button.querySelector("span");
  const originalLabel = labelEl.textContent;

  labelEl.textContent = label;
  if (highlightClass) button.classList.add(highlightClass);

  setTimeout(() => {
    labelEl.textContent = originalLabel;
    if (highlightClass) button.classList.remove(highlightClass);
  }, FEEDBACK_DURATION_MS);
}

/** Copy text to the clipboard and report the outcome on the button. */
export async function copyWithFeedback(button, text) {
  try {
    await navigator.clipboard.writeText(text);
    flashButton(button, "Copied!", { highlightClass: "bg-green-600" });
  } catch (error) {
    console.error("Failed to copy to clipboard:", error);
    flashButton(button, "Copy Failed");
  }
}