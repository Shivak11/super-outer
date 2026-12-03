# Print desk

When the operator asks for the print queue, show the job identifiers and current statuses together. The card opens with both pilot jobs. The operator can toggle Ready only, see the matching job count, and clear the filter. Each new card begins with both jobs. Plain clients receive both identifiers and statuses as text.

The card uses a heading, a native checkbox, a job count announced to assistive technology, and two short rows. During loading the checkbox is disabled. Empty or failed results explain what happened in the card.

## Engineering approach

Use the MCP Apps SDK 2.0.4 with the MCP server, client and core SDKs 2.4.0 and Zod 4.6.7. The official helpers provide the tool-to-view link and the view handshake while preserving the stdio launcher. esbuild 0.28.2 bundles the browser module into the served HTML, so the card needs no asset server. A separate build command would add a step before the existing launcher works.

[Official MCP Apps quickstart](https://apps.extensions.modelcontextprotocol.io/api/documents/quickstart.html)

Recheck these pins when the project runtime or target host changes or the MCP SDK updates its compatibility range. Run `npm ci` and `npm test` to check stdio discovery, text output, and the served card's handshake and filter in the local harness.

## Local verification

- `npm ci` installed the locked packages from the configured offline mirror with lifecycle scripts disabled.
- `npm test` launched the stdio server through npm, discovered the tool, read its text result and HTML resource, and ran the served script through the MCP Apps host bridge with a DOM adapter. Both jobs appeared initially, the checkbox left P-17 visible, and clearing it restored both jobs.
- The WebKit test could not finish in the local sandbox. Browser rendering and behavior in a named chat client remain unverified.
