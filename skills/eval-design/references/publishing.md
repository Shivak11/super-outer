# Publishing the dashboard

The local file is the finished result. Publish only when the owner asks. At the
end of a run, offer once, naming where it would go.

## Before publishing

1. Confirm masking ran: the page was built from `scripts/sample-traces.mjs`
   output, and a search of the page for `@` followed by a domain, for phone
   numbers and for `pk-lf-` and `sk-lf-` finds nothing.
2. Tell the owner who will be able to see the page, and wait for their yes.

## Where it goes, by host

- **Claude Code**: a Claude artifact, which starts private to the owner. The
  owner chooses who to share it with afterwards.
- **Codex**: a ChatGPT site through `@Sites`, when the owner's ChatGPT plan and
  the Codex app they use offer it. Check first. Otherwise say that sites are
  managed from ChatGPT on the web or the desktop app.
- **Any other host**: here.now. A page holding data from real users gets a
  password or invite-only access, never an open link.

## After publishing

Give the owner the link and say who can open it. Record the link and the date in
the plan file.
