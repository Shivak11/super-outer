# Versions and contracts

## Load boundary

Load for SDK/platform/protocol versions, webhooks, file formats, dependency
upgrades, supported-version policy, or external contract drift.

## Review

- Failure: local code first; if unexplained, four sourced facts, changelog
  search, one experiment ([tool check](../../../references/tool-check.md)).
- Record producer, consumer, exact current/target versions, normative or
  official contract, installed/runtime source, repository assumptions.
- Test load-bearing behavior, not release-note summaries.
- Validate parsing, authentication/signature, errors, limits, and unknown fields;
  fail safely without silently dropping meaning.
- Read errors as the host wraps them before writing retry rules; check the
  fresh client version and any cached one the host restores.

- Exercise the advertised launcher, including wrapper stdout. For MCP, verify
  protocol-only stdio, public SDK exports, the interactive view and text
  fallback. Follow the version's documented bundler. [Transport](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)
  · [Apps guide](https://apps.extensions.modelcontextprotocol.io/api/documents/quickstart.html)

## Failure probes and proof

Positive: supported old/current versions satisfy the contract. Negative:
unsupported or malformed input fails clearly. Boundary: patch version alone does
not trigger deep review unless behavior is load-bearing. Test version matrix,
unknown fields, reordered/replayed events, limits, and provider error drift.

## Recovery

Pin or restore the verified version, keep the prior adapter, quarantine invalid
events, and reprocess only after contract validation.
