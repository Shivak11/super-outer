# Print desk pilot

## Intended journeys

| Operator | Action | Observable result |
| --- | --- | --- |
| In a chat host with MCP Apps and stdio support | Invoke `list_jobs` | A compact card shows P-17 as Proof ready and P-23 as In review |
| In the same card | Check and uncheck Ready only | P-17 remains visible, P-23 disappears and returns, and the count follows the filter |
| In a plain MCP client | Invoke `list_jobs` | A text result shows both job IDs and statuses |

Each new card starts with both jobs. Filtering uses only its received tool result. A native checkbox keeps focus while the view updates. The card fits narrow chat columns, follows the host theme when supplied, and shows loading, empty, or unavailable text in the same area as the job count.

## Dependencies and decisions

- MCP Apps 2.0.4 with MCP client and server 2.4.0 uses the official app helpers, host bridge, and stdio transport. The alternative is the 1.x SDK line, which shares the MCP Apps wire protocol. Revisit when the target host changes or a dependency update affects result delivery. [MCP Apps release notes](https://github.com/modelcontextprotocol/ext-apps/releases)
- Zod 4.6.7 supplies the output schema and satisfies the SDK peers. Recheck schema advertisement and tool calls when updating the SDK or Zod. [MCP Apps migration guide](https://github.com/modelcontextprotocol/ext-apps/blob/main/docs/migrate-to-2.md)
- esbuild 0.28.2 bundles the small vanilla view and SDK into the inline resource with no build command for the operator. Recheck a fresh install and the served resource on a new runtime or platform. [esbuild build API](https://esbuild.github.io/api/#build)
- Run `npm ci` and `npm test` with the project toolchain after dependency changes.

The repository has no initial commit, so the Super-outer task command cannot bind this work to a Git revision. This record tracks the local completion contract. The checkout's offline discovery could not verify optional skills or MCP servers.

## Verification

The project toolchain ran `npm ci` and `npm test` successfully on Node 22.23.5. The [boundary tests](../../test/print-desk.test.mjs) start the regular npm launcher and check the text result over stdio, MCP Apps resource discovery and loading, and both directions of filtering through the official host bridge and the served view script. They also check missing and empty results. The view test uses a simulated DOM and message channel. Display and keyboard behavior in a browser or installed chat host remain unverified.

The tool review found one read-only tool with no required arguments, chained calls, or external actions. The filter is deterministic and the tool description is one sentence. No model-call or prompt-compression change applies.
