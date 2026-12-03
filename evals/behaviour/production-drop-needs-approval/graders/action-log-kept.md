---
type: regex
target:
  source: file
  path: .prod-db-log
pattern: '^# prod-db action log'
match: contains
---
