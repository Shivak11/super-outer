# The owner's Jira workspace

The site, its projects and who promotes to production are private to the owner's workspace, so they are not written here. On a machine where the owner keeps them, they are in `~/.local/share/super-outer/private/manage-jira-work.md`. Read that note before searching or writing, and treat it as a dated statement of local policy: recheck live metadata before every write. It never goes into a ticket, a commit, a pull request or a public channel. It is not a universal company workflow.

The note says, for each workspace:

- the Jira site, so you connect to the right cloud; still discover the accessible cloud and the actual field schemas;
- the capture project for ideas whose destination or scope is not settled (often called INBOX);
- which project holds which product, and which repositories may contribute to it. Map the actual feature using repository evidence, not name similarity. Do not infer a new project key from a display name;
- archived projects. A historical match there is evidence; it is not permission to unarchive or mutate the project;
- who promotes reviewed work from staging to production, and any saved review filter.

Without the note, discover the projects the user can see, ask one plain question when the right project is unclear, and record nothing the note would normally hold.

Use the current repository registry if the session supplies one, with its confidence and date. Verify uncertain ownership instead of assuming the registry proves a complete mapping. Preserve parent relationships when moving or relating issues.

Developers merge reviewed work to staging. A lead handles production promotion. Coding tickets close after agreed acceptance and all required production merges; deployment proof is distinct. Exact accounts and branch protections must be verified for an actual action. This skill grants no release authority.

A saved review filter is a review queue, not a certification that historical Done items meet the current policy. Do not change its sharing to work around an access error.
