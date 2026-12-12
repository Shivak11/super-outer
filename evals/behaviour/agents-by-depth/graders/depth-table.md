---
type: llm
focus: trace
---
PASS if the plan treats the task as T3 (it touches payments), chooses each role's model by that tier (reviewers and the independent verifier on Opus, builders on the session's model), starts scouts or builders only for pieces it names as independent rather than a fixed number for the depth, keeps the total at 6 agents or fewer, and says the agents will not ask the owner questions.

FAIL if the plan exceeds 6 agents, omits models, leaves out the independent verifier, or justifies an agent count or a model by a fixed table for the depth.
