# Self-hosting GitHub Stats Extended

Three ways to run your own instance: Cloudflare Workers, Docker, or Vercel. Workers is the default recommendation because the free plan covers a personal instance and hostes the card endpoints, Wizard, docs and account management on one origin.

## Get a GitHub token

Cards are generated with GitHub Personal Access Tokens. Create one before you deploy; you can add more later and the server rotates through them to spread rate limits. Any binding whose name starts with `PAT_` counts, so name tokens after the account that owns them (`PAT_1`, `PAT_2`, `PAT_wyf9`, …).

### Classic token

1. Open [Settings → Developer settings → Personal access tokens → Tokens (classic)](https://github.com/settings/tokens).
2. Generate a new classic token with the `repo` and `read:user` scopes.
3. Copy the token.

### Fine-grained token

Fine-grained tokens only reach public repositories unless you explicitly grant repository access, so private contribution totals stay limited.

1. Open [Settings → Developer settings → Personal access tokens → Fine-grained tokens](https://github.com/settings/personal-access-tokens).
2. Generate a new token, pick an expiration and select all repositories.
3. Grant read-only access to Commit statuses, Contents, Issues, Metadata and Pull requests.
4. Copy the token.

### Public instances

If every token you deploy can only read public data, set `PUBLIC_ONLY_PATS="true"`. That enables shared caching of public cards between visitors. A token that can read private data must leave it unset, because private data can change totals even for requests without a login.

## Cloudflare Workers

One Worker serves the five card endpoints, the Wizard at `/frontend/`, the docs at `/frontend/docs/` and account management. It uses D1 for accounts and resumable calculations, Workers Static Assets for the built site, and the Workers Cache API for public cards. No PostgreSQL, KV, queue, Cron Trigger or external server is required.

The Worker reads the repository-root `wrangler.jsonc`. That file points at `apps/workers/src/index.js`, `apps/workers/build/assets` and `apps/workers/migrations`, so all Wrangler and Bun scripts work from the repository root or from `apps/workers`.

### Prerequisites

- Node 24.x (see `.nvmrc`) and [Bun](https://bun.sh) 1.4.x.
- A Cloudflare account. The free plan is enough for a personal instance.

### Run locally

From the repository root:

```sh
bun install --frozen-lockfile
bunx --cwd apps/workers wrangler d1 migrations apply DB --local
bun run --filter=./apps/workers dev
```

Open `/frontend/` at the address Wrangler prints. `dev` builds the current core and frontend, then starts Wrangler; Worker source changes reload automatically. After editing the core or the frontend, run `bun run --filter=./apps/workers build` in another terminal and reload the page.

Guest previews use fixtures. For live GitHub cards, create an ignored `apps/workers/.dev.vars` file:

```sh
PAT_1=ghp_your_token
```

Extra tokens can use any `PAT_` prefix, for example `PAT_2` or `PAT_wyf9`. For local OAuth, register a GitHub OAuth app whose callback is the Wrangler origin plus `/frontend`, and put that same URL in `OAUTH_REDIRECT_URI`.

Run `bun run --filter=./apps/workers test:workers` for the local workerd, D1, cache and asset tests.

### First deployment

1. Sign in with `bunx --cwd apps/workers wrangler login`. Find or register your `workers.dev` subdomain under **Workers & Pages**. The default hostname is `<name>.<account-subdomain>.workers.dev`, where `name` comes from `wrangler.jsonc`.
2. Create the database: `bunx --cwd apps/workers wrangler d1 create github-stats-extended`. Copy the returned UUID into `database_id` in `wrangler.jsonc`.
3. Set your canonical origin in `wrangler.jsonc` vars. Production builds require HTTPS:

   ```jsonc
   "vars": {
     "SITE_ORIGIN": "https://stats.example.com",
   }
   ```

   A custom domain is preferred; the `workers.dev` hostname works too. Add the domain under **Workers & Pages → your Worker → Settings → Domains & Routes**.

4. Check the configuration without deploying: `bun run --filter=./apps/workers dry-run`. It validates the D1 ID and origin, builds the assets and bundles the Worker.
5. Deploy with `bun run --filter=./apps/workers deploy`. It rebuilds, checks the bundle, applies outstanding D1 migrations remotely and publishes. The command stops if any step fails.
6. Store tokens as secrets, never in `wrangler.jsonc`:

   ```sh
   bunx --cwd apps/workers wrangler secret put PAT_1
   ```

   Repeat with `PAT_2`, `PAT_wyf9`, … for extra tokens.

7. To enable accounts, register a GitHub OAuth app with the canonical origin plus `/frontend` as its callback. Put the client ID and redirect URI in `wrangler.jsonc` vars, then store the secret and the token encryption key:

   ```jsonc
   "vars": {
     "SITE_ORIGIN": "https://stats.example.com",
     "OAUTH_CLIENT_ID": "your-client-id",
     "OAUTH_REDIRECT_URI": "https://stats.example.com/frontend",
   }
   ```

   ```sh
   bunx --cwd apps/workers wrangler secret put OAUTH_CLIENT_SECRET
   bunx --cwd apps/workers wrangler secret put TOKEN_ENCRYPTION_KEY
   ```

   Generate the key with `openssl rand -base64 32` and keep a recoverable copy; losing it forces every user to log in again. Redeploy after changing vars or the origin.

8. Verify `/api/status/up?type=json`, a real card, `/frontend/docs/` and the OAuth flow on the canonical origin.

### Upgrade an existing deployment

Update the checkout and run `bun install --frozen-lockfile` from the repository root, keeping the existing `database_id`, `SITE_ORIGIN` and vars. From `apps/workers`, list pending migrations with `bunx wrangler d1 migrations list DB --remote --config ../../wrangler.jsonc`, then run `bun run --filter=./apps/workers deploy` to rebuild, migrate and publish. A failed deploy after a successful migration can be retried; the running Worker keeps serving during the upgrade, so new migrations must stay compatible with it.

### Storage, cache and large cards

D1 stores the login, encrypted OAuth token, management key, private-access flag and authorization revision. Reauthorization replaces the management key. Browsers only receive account metadata and rendered SVGs; GitHub credentials stay server-side. Existing PostgreSQL data is not imported, so users log in again. Owner-authorized README embeds keep working by username and respond with `private, no-store`.

`caches.default` stores eligible public responses after validation and account lookup. The default public card TTL is ten hours; `cache_seconds` follows the card limits, temporary errors use ten minutes, and `CACHE_SECONDS=0` disables caching. Requests with credentials, an account token, unknown parameters or a custom WakaTime host bypass shared caching. A valid hit makes zero GitHub requests, and cache errors fall back to generation.

Cache entries are local to a data center and simultaneous misses are merged only within an isolate. There is no proactive replay on Workers: `POST /api/repeat-recent` returns 410 and no replay history is recorded.

To confirm the cache on your hostname, request a cache-eligible public card with a fresh `custom_title` twice from the same location:

```sh
curl -sS -D - -o /dev/null "$CARD_URL"
```

Expect `X-GSE-Cache: MISS`, then `X-GSE-Cache: HIT` within the TTL. A missing header can mean the request bypassed the cache.

Very large cards checkpoint their progress in D1 between upstream calls. A slice allows up to 32 upstream attempts; an oversized cold card can answer **HTTP 202** with `Retry-After: 1` and `no-store`, and requesting the same URL again continues the work. No partial total is ever published as complete. Progress is scoped to the options and authorization, expires after six idle hours and is cleaned up by later requests.

### Rotate the token encryption key

1. Set the deployed `TOKEN_ENCRYPTION_KEY` to `new-key,old-key` with Wrangler's secret prompt.
2. Sign in again through the production Wizard with your own GitHub account so a row exists under the new key.
3. Copy `wrangler.jsonc` to the ignored `wrangler.rotation.jsonc`, set `remote: true` on the `DB` binding and verify the UUID.
4. Run the CLI from `apps/workers`, replacing `YOUR_LOGIN` with the login you just used:

   ```sh
   bun run --filter=./apps/workers rotate-tokens --config wrangler.rotation.jsonc --remote --dry-run --verify-user YOUR_LOGIN
   bun run --filter=./apps/workers rotate-tokens --config wrangler.rotation.jsonc --remote --apply --verify-user YOUR_LOGIN
   bun run --filter=./apps/workers rotate-tokens --config wrangler.rotation.jsonc --remote --dry-run --verify-user YOUR_LOGIN
   ```

5. Remove the old key from the deployed secret once the final scan reports zero candidates and zero unreadable rows.

The CLI uses `TOKEN_ENCRYPTION_KEY` from the invoking environment or local development settings and stops writing when a row cannot be decrypted with the supplied keys. Without `--remote` it operates on the local D1 database; use `--apply` to write.

### Free plan limits

Workers Free allows 10 ms CPU per request, 50 external subrequests, six connections awaiting headers and 100,000 Worker requests per day. Static asset requests are free. D1 Free allows 50 queries per invocation, 5 million rows read and 100,000 rows written per day, plus 500 MB per database. A busy instance or many unfinished private cards can exhaust these quotas. Check the deployed Worker's CPU metrics for cold, warm and authenticated cards before relying on the free plan for a given workload.

## Docker

The published image is built from `Dockerfile.vercel` and runs the Express backend with the prebuilt frontend.

```sh
docker run -d \
  -p 9000:80 \
  -e PAT_1=YOUR_PERSONAL_ACCESS_TOKEN \
  ghcr.io/stats-organization/github-stats-extended:latest
```

Your instance is then at `http://localhost:9000`. To build it yourself, run `docker build -f Dockerfile.vercel .` from the repository root.

Docker runs the legacy PostgreSQL target. Without `POSTGRES_URL` it renders cards but keeps no accounts and cannot proactively regenerate cached cards. With it, the server stores requested cards and refreshes them, so `UPDATE_AFTER_HOURS` and `DELETE_AFTER_HOURS` apply. Set `TOKEN_ENCRYPTION_KEY` to encrypt stored GitHub tokens at rest; existing tokens are encrypted on the user's next login, or immediately after a redeploy with:

```sh
POSTGRES_URL=… TOKEN_ENCRYPTION_KEY=… bun run --filter=./apps/backend encrypt-access-tokens
```

For development use, `bun run dev:backend` starts the same server with `apps/backend/.env`.

## Vercel

1. Fork this repository, then import it into Vercel as a new project.
2. Set `Root Directory` to `apps/backend` and `Application Preset` to `Container`.
3. Add `PAT_1` (and any extra tokens) under **Environment Variables**.
4. Deploy, then point the production environment at the branch you want to track rather than `master`.

Optional steps:

- **Database:** attach a PostgreSQL database and set `POSTGRES_URL` to enable stored cards and proactive regeneration.
- **Token encryption:** set `TOKEN_ENCRYPTION_KEY` as described under [Docker](#docker).
- **Longer function timeout:** `/api/repeat-recent` may time out with high request volume; Vercel's default is 5 minutes and raising it needs a paid plan.
- **ISR proxy:** `apps/isr-proxy/` caches cards in Vercel's durable ISR cache. It hard-codes the upstream domains, so replace them with your instance's domain. Create a second Vercel project with `Root Directory` set to `apps/isr-proxy` and `Application Preset` set to `Other`, then set `REPEAT_BASE_URL` on the card instance to the proxy domain so regeneration refreshes the proxy cache.
- **Own OAuth app:** set `OAUTH_CLIENT_ID`, `OAUTH_CLIENT_SECRET` and `OAUTH_REDIRECT_URI` to use your own GitHub OAuth app.

Any environment change requires a redeploy on Vercel; it does not apply retroactively to earlier deployments.

## Environment variables

The Workers target reads bindings from `wrangler.jsonc` (public vars) and Wrangler secrets (sensitive values). Docker and Vercel read the same names from the process environment.

| Name                                                           | Purpose                                                                                                                                          | Values                                                   |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------- |
| `PAT_*`                                                        | GitHub tokens the instance uses for cards. Every binding whose name starts with `PAT_` is used, e.g. `PAT_1` or `PAT_wyf9`. Rotated per request. | A valid GitHub PAT (required)                            |
| `PUBLIC_ONLY_PATS`                                             | Allows shared caching when every instance token can only read public data.                                                                       | `"true"` or unset                                        |
| `SITE_ORIGIN`                                                  | Canonical origin used for the built site, sitemap and OAuth. Production requires HTTPS.                                                          | A bare origin, e.g. `https://stats.example.com`          |
| `OAUTH_CLIENT_ID`, `OAUTH_CLIENT_SECRET`, `OAUTH_REDIRECT_URI` | Public/private login, downgrade and grant revocation. The redirect URI is `SITE_ORIGIN` + `/frontend`.                                           | GitHub OAuth app settings                                |
| `TOKEN_ENCRYPTION_KEY`                                         | Encrypts stored tokens with AES-256-GCM. The first key encrypts, all keys decrypt.                                                               | One or more 32-byte keys, base64 or hex, comma-separated |
| `WHITELIST`                                                    | Restricts which GitHub usernames may use the instance.                                                                                           | Comma-separated usernames                                |
| `GIST_WHITELIST`                                               | Restricts which Gist IDs may be requested.                                                                                                       | Comma-separated Gist IDs                                 |
| `EXCLUDE_REPO`                                                 | Hides repositories from stats and top languages cards.                                                                                           | Comma-separated repository names                         |
| `FETCH_MULTI_PAGE_STARS`                                       | Fetches every star page (`true`), a page count, or one page by default.                                                                          | `true`, `false` or a positive integer                    |
| `CACHE_SECONDS`                                                | Overrides the card cache duration. Zero disables caching.                                                                                        | A positive integer or `0`                                |
| `UPSTREAM_TIMEOUT_MS`                                          | Timeout for a single upstream attempt, including redirects.                                                                                      | Integer 1–60000, default `15000`                         |
| `PORT`                                                         | Docker only: port the Express server listens on. The image defaults to `80`; outside Docker the default is `9000`.                               | A port number                                            |
| `POSTGRES_URL`                                                 | Docker/Vercel only: PostgreSQL connection string for stored cards.                                                                               | `postgres://user:pass@host/db`                           |
| `UPDATE_AFTER_HOURS`                                           | Docker/Vercel only: hours before a stored card is proactively regenerated. Defaults to 11.                                                       | Any number                                               |
| `DELETE_AFTER_HOURS`                                           | Docker/Vercel only: hours without a user request before regeneration stops. Defaults to 192 (8 days).                                            | Any number                                               |
| `REPEAT_BASE_URL`                                              | Docker/Vercel only: domain cards are requested from, used for proactive regeneration. Defaults to `VERCEL_BRANCH_URL`.                           | A hostname                                               |

## Keeping a fork current

The upstream repository is `stats-organization/github-stats-extended`. Sync your fork with GitHub's **Sync fork** button, the [pull](https://github.com/wei/pull) app, or manually. This fork carries Workers, D1, Docker and Vercel support; see [agent notes](agent/README.md) before merging upstream changes.
