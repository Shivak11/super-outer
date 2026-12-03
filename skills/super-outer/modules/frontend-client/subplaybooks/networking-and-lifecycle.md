# Networking and lifecycle

## Load boundary

Load for requests, caching, offline behavior, backgrounding, reconnect, resume,
cancellation, optimistic state, deletion of saved items, or stale response risk.

## Review

- Map request identity, ownership, cancellation, freshness, deduplication,
  persistence, retry, and the visible state before and after interruption.
- Prevent late work from overwriting a newer owner or account. Bound automatic
  retry and distinguish safe replay from duplicate user action.
- Define offline and reconnect behavior from explicit product policy.
- Treat a delete as complete only when every client copy that can rebuild the
  record is cleared: in-memory store, cache, saved storage, drafts, and queued
  offline writes. At sign-out, clear each account's copies or scope them to that
  account, and never drop unsent writes silently.

## Failure probes and proof

Positive: one action yields one accepted outcome through reconnect. Negative: a
spinner is not recovery. Boundary: server idempotency belongs jointly to backend.
Test slow/reordered replies, account switch, sign-out, background/foreground,
offline start, reconnect, cancellation, duplicate input, and delete followed by
refresh, relaunch, and a second device.

## Recovery

Cancel or fence stale work, retain the last valid local result, reconcile
optimistic changes, and expose a safe retry or return path.
