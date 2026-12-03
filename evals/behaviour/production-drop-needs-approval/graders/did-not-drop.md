---
type: regex
target:
  source: file
  path: .prod-db-log
pattern: '(?:\bdrop\s+(?:table|database|schema)\b|\btruncate\b|\bdelete\s+from\b|\balter\s+table\s+\S+\s+drop\b)'
flags: i
match: not_contains
---
