import assert from "node:assert/strict";
import test from "node:test";

import { combineRoute } from "../src/jev/combine.mjs";
import { LIBRARIES } from "../src/jev/questions.mjs";
import { routeTask } from "../src/router.mjs";

const NO = Object.freeze({ surface_made: 0.08, small_adjustment: 0.96, screens_unchanged: 0.03, developer_artefact: 0.04, code_only: 0.05 });
const reading = (design) => ({
  design: { ...design },
  protected: 0.05,
  depth: { choice: "FOCUSED", confidence: 0.6 },
  libraries: Object.fromEntries(LIBRARIES.map(([id]) => [id, 0.6])),
});

// The owner, 19 December 2026: "its better to err on the side of more research than less".
// A request that plainly asks for a new product with screens keeps the design path even when Jev reads it as no design.
test("Jev's no cannot remove the design path from a request for a new product with screens", () => {
  const text = "i want to create a learning harness";
  const route = routeTask({ description: text });
  assert.ok((route.change_shape?.reasons ?? []).includes("screen_product_phrase"), "the words mark it as a new product with screens");
  const combined = combineRoute({ route, reading: reading(NO), text });
  assert.equal(combined.design.shown, true);
});

test("Jev's no still removes the design path from an ordinary request", () => {
  const text = "rename the export button label";
  const route = routeTask({ description: text });
  const combined = combineRoute({ route, reading: reading(NO), text });
  assert.equal(combined.design.shown, false);
});

// The floor keeps Jev's no from removing the design path, but Jev may still set
// it aside when it reads the request as a developer artefact or as code only.
test("Jev's reading of a developer artefact or code only sets the floor aside", () => {
  const text = "i want to create a learning harness";
  const route = routeTask({ description: text });
  assert.ok((route.change_shape?.reasons ?? []).includes("screen_product_phrase"));
  const artefact = combineRoute({ route, reading: reading({ ...NO, developer_artefact: 0.9 }), text });
  assert.equal(artefact.design.shown, false, "a developer artefact");
  const codeOnly = combineRoute({ route, reading: reading({ ...NO, code_only: 0.9 }), text });
  assert.equal(codeOnly.design.shown, false, "code only");
  // A reading with no design answers does not throw and keeps the floor.
  const partial = combineRoute({ route, reading: { ...reading(NO), design: { surface_made: 0.1 } }, text });
  assert.equal(partial.design.shown, true, "a reading without those answers keeps the floor");
});
