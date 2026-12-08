# Planning evals feature by feature

A product with many features needs its own evals for each one. This file says
how to count them, how to show the whole set in one table, and how to rank what
to build first across the product.

## Finding the features

Take the list from the product brief and journey map when Super-outer wrote
them. Otherwise read the app's screens, routes and top-level folders, and name
each feature the way a user would ("voice notes", "practice interview"). Show
the list to the owner and change it until they confirm it. Record it in
`.engineering/super-outer/evals/plan.md`.

## How many evals a feature gets

- One eval covers one kind of failure that is common or costly in that feature,
  or one obligation. A screen or a prompt does not get an eval by default.
- A feature with no model, agent or generated output gets none of its own.
- A plain step inside an AI journey does get one, because a journey can fail
  there too. For example, saving a recording after its transcript comes back.
- A feature with no traces yet, such as a new screen, starts with the simulated
  user in step 3.

## The table the owner sees

One row per feature, and a total row at the bottom:

| Column | What goes in it |
|---|---|
| Feature | The user's name for it |
| What it is for | One plain sentence |
| Tie to the scoreboard | How a failure here moves the product's number |
| Costly failures and obligations found | Count, with the top one named |
| Evals proposed | Count |
| Code checks / model judges / human reviews / journey tests | Four counts |
| Where they run | Before release, live sample, offline set |
| Already exist | Count, and whether each measures the right thing |
| Estimated monthly cost | Judge spend only, from the step 7 estimate |
| Build first | The one eval to build first in this feature |

Example row, with invented numbers:

| Feature | Evals proposed | Code | Judge | Human | Journey | Build first |
|---|---|---|---|---|---|---|
| Voice notes | 4 | 2 | 1 | 0 | 1 | `voice-notes.transcript-matches-audio` |

## Ranking across the whole product

Rank every proposed eval together by harm to the user, then how often the
failure happens, then whether it moves the scoreboard. Show the owner the first
five across all features. A feature with ten proposed evals does not get all
ten before another feature gets its first. Obligations rank with the costly
failures even when the sample never showed them.

## Features in separate Langfuse projects

A separate bot or MCP server often sends its traces to its own project. Record
the project for each feature in the plan file, connect each project with its own
profile, and run every script with the profile of the feature it is working on.
Every name the skill creates starts with the feature's name, such as
`voice-notes.transcript-matches-audio`.

## Taking one feature at a time

"Set up evals for practice interviews" reads the plan file, finds that feature's
row, and runs steps 3 to 9 for it alone. The other features' objects are left as
they are.
