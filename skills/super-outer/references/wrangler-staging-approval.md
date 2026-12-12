# Cloudflare staging approval

Create a dedicated critical task covering only `deploy-staging` in the `staging` environment. Record the exact repository-relative manifest as its sole allowed path and `cloudflare:<32-character-account-id>:<worker-name>` as its sole destination. Use the npm-locked Wrangler 4.156.0 from the manifest directory. Form one shell command by joining these parts in order with a single space, replacing the two placeholders.

1. `CLOUDFLARE_ENV=`
2. `WRANGLER_CI_GENERATE_PREVIEW_ALIAS=false`
3. `CLOUDFLARE_API_BASE_URL=https://api.cloudflare.com/client/v4`
4. `WRANGLER_CI_OVERRIDE_NAME=<worker-name>`
5. `./node_modules/.bin/wrangler`
6. `deploy`
7. `--config <manifest-filename>`
8. `--name <worker-name>`
9. `--env-file /dev/null`

The account comes from the manifest. The explicit environment selects the public API, keeps Wrangler’s CI target equal to the approved name, and gives its dotenv loader an empty input. Local Durable Objects, additive SQLite class migrations and named staging service bindings are supported. Other resource types require separate assessment.

Use a committed strict-JSON manifest with its explicit account and Worker name, Workers Dev enabled and an empty routes array. The Worker name ends in `-staging`. Show the owner the account, Worker, revision, bindings and recovery before requesting the one-use phrase. Reassess each subsequent deployment.
