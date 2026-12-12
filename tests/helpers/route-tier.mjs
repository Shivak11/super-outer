// The review-tier line the prompt hook says for a request, built from the
// same functions the hook uses, so tests that compare the hook's whole output
// do not copy its wording.
import { routeTask } from "../../src/router.mjs";
import { tierRouteLine } from "../../src/review-ladder.mjs";

/** The hook's short-walk reference, read from the hook source the way tests read its other lines. */
export const walkReferenceFrom = (hookSource, ref) => {
  const template = /^const WALK_REFERENCE = `(.*)`;$/m.exec(hookSource)?.[1] ?? "";
  const text = template.replace(/\$\{ref\("([^"]+)"\)\}/g, (_, file) => ref(file));
  if (!text || text.includes("${")) throw new Error("the hook's WALK_REFERENCE could not be read");
  return text;
};

/**
 * The tier line for `prompt`. `held` is true when the hook also says a brief
 * or walk line that holds or grants the build, which already covers the walk.
 */
export const tierLineFor = (prompt, { walkReference, held = false } = {}) => {
  const reviewTier = routeTask({ description: prompt }).review_tier;
  return tierRouteLine(held && reviewTier.walk === "short" ? { ...reviewTier, walk: "none" } : reviewTier, { walkReference });
};
