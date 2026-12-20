// A request to create a new product or main screen routes to the design path
// at FOCUSED or above (7.2, plan step 1). On 19 December 2026 "i want to
// create a learning harness" routed QUICK with no change shape and no design
// path, because "harness" was in no noun list.
import assert from "node:assert/strict";
import test from "node:test";

import { asksForScreenProduct } from "../src/change-shape.mjs";
import { routeTask } from "../src/router.mjs";

const DESIGN_SHAPES = ["new_feature", "major_overhaul", "replacement", "coordinated_cross_system_change"];
const DEPTHS = ["SMALL_SAFE", "QUICK", "FOCUSED", "FULL", "CRITICAL"];
const designPath = (route) => route.selected_modules.includes("product-ui-ux-motion") && DESIGN_SHAPES.includes(route.change_shape?.shape);
const atLeastFocused = (route) => DEPTHS.indexOf(route.mode) >= DEPTHS.indexOf("FOCUSED");

const NEW_PRODUCTS = [
  "i want to create a learning harness",
  "create a learning harness",
  "Create a new learning harness for my students.",
  "create a small learning harness",
  "build me a harness for practising interviews",
  "I want to build a tutoring platform",
  "make me a portal for parents",
  "I want to make a quiz product",
  "can you create a tool for teachers to grade essays",
  "please build me a site for my bakery",
  "create a learning harness and add tests for it",
];

test("a request to create a new product or main screen takes the design path at FOCUSED or above", () => {
  for (const description of NEW_PRODUCTS) {
    const route = routeTask({ description });
    assert.ok(designPath(route), `${description}: ${JSON.stringify({ modules: route.selected_modules, shape: route.change_shape })}`);
    assert.ok(atLeastFocused(route), `${description}: ${route.mode}`);
    assert.equal(route.change_shape.depth_floor === "FOCUSED" || route.change_shape.depth_floor === "FULL", true, description);
  }
});

test("developer things with no screens, plans and other plugins' work do not take the new path", () => {
  const unchanged = [
    // Developer things with no screens.
    "create a test harness for the parser",
    "create a script that renames files",
    "make a tool call to the api",
    "create a staging site",
    "create a docs site",
    "build a tool to migrate the database",
    "create a tool that renames files",
    "make a tool to clean up old git branches",
    // A plan, not a product.
    "create a product roadmap",
    // Work another plugin owns stays a pointer to it.
    "make me a learning game",
    "create a course on negotiation",
  ];
  for (const description of unchanged) {
    const route = routeTask({ description });
    assert.ok(!designPath(route), `${description}: ${JSON.stringify({ modules: route.selected_modules, shape: route.change_shape })}`);
  }
  assert.equal(routeTask({ description: "make me a learning game" }).mode, "SMALL_SAFE");
  assert.equal(routeTask({ description: "create a course on negotiation" }).mode, "SMALL_SAFE");
  // A CLI tool keeps the route it had: new work, no design path.
  const cli = routeTask({ description: "build a CLI tool" });
  assert.equal(cli.change_shape.shape, "new_feature");
  assert.ok(!cli.selected_modules.includes("product-ui-ux-motion"));
});

test("a fix that mentions creating something stays a fix", () => {
  for (const description of ["fix the typo where users create a dashboard", "rename the create a tool button"]) {
    const route = routeTask({ description });
    assert.equal(route.change_shape.shape, "maintenance", description);
  }
  // The request has to open with the verb.
  assert.ok(!designPath(routeTask({ description: "the page where users create a learning harness crashes" })));
});

// A reviewer found these on 19 December 2026: file names, and a product noun
// followed by developer words within the next few words, read as a new product
// with screens.
test("file names and developer things named after the noun do not count as a new product with screens", () => {
  const developerThings = [
    "make a product.json file",
    "build a platform.yaml",
    "make a site.config.js",
    "build a harness for the codex hooks",
    "create a harness that checks the installer",
    "create a harness for the integration tests",
    "build a harness to replay webhook events",
    "make a harness that runs the evals nightly",
    "create a product in Stripe for the pro plan",
    "create a portal for the webhook callbacks",
    "create a site in Netlify for this repo",
  ];
  for (const description of developerThings) {
    assert.equal(asksForScreenProduct(description), false, description);
    const reasons = routeTask({ description }).change_shape?.reasons ?? [];
    assert.ok(!reasons.includes("screen_product_phrase"), `${description}: ${reasons.join(",")}`);
  }
});

test("products with screens named for the people who use them still count", () => {
  const products = [
    "i want to create a learning harness",
    "build me a dashboard for my team's weekly recordings",
    "make a site for my coaching business",
    "create a portal where parents see their child's progress",
    "build an app for students",
    "make a Telegram bot for my students",
    "make the main screen for the reading app",
    // Ordinary words that follow a product are not developer words.
    "create a learning harness for linear regression",
    "build a site for my test prep students",
    "build me a site for test takers",
  ];
  for (const description of products) {
    const route = routeTask({ description });
    assert.ok(designPath(route), `${description}: ${JSON.stringify({ modules: route.selected_modules, shape: route.change_shape })}`);
    assert.ok(atLeastFocused(route), `${description}: ${route.mode}`);
  }
  for (const description of ["build an app for students", "make a Telegram bot for my students", "make the main screen for the reading app"]) {
    assert.equal(asksForScreenProduct(description), true, description);
  }
  // An app, a bot or "the" screen counts only as the products above do.
  for (const description of ["build an app icon", "make a bot that posts the build status", "make the product faster", "build the dashboard query"]) {
    assert.equal(asksForScreenProduct(description), false, description);
  }
});
