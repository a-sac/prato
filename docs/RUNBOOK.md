# Runbook — running the autonomous build

## Start (or resume) the loop

1. Open a terminal in `~/dev/prato` and keep the Mac plugged in:
   `caffeinate -dis &`
2. Start Claude Code: `claude`, trust the folder, then run `/sandbox` and check it says it's enabled.
3. Phone notifications: run `/remote-control` and turn on **Push when Claude decides** and **Push when actions required** in `/config`. Sign into the Claude app on the phone with the same account. Also install the **GitHub mobile** app and turn on notifications for this repo; `needs-you` issues reach you there.
4. Run: `/loop /build-v1`. It is self-paced, does one backlog item per iteration and keeps going until v1 is ready to test or everything is blocked.
5. To stop, press `Esc` on an empty prompt. To resume, run step 4 again; the backlog statuses hold the state.

## When you get a `needs-you` issue

Answer it in a comment (pick an option, or write your own) and close it. The next loop iteration reads your answer, records it in `docs/decisions.md` and unblocks the item.

## Milestone reviews

Each finished milestone opens a PR `develop → main` with a test checklist. Test the preview URL, then approve and merge it yourself.

## After downgrading to Claude Pro

Change `plan: max` to `plan: pro` in `docs/progress.md`. The workflow then uses leaner routing (fewer Opus calls, 3 reviewers on non-critical items).

## Useful commands

- `gh issue list -l needs-you`: what's waiting for you
- `gh pr list --base develop`: in-flight work
- `/workflows`: live view of running agent workflows

## Browser e2e

- Locally: `pnpm test:e2e` (builds, serves `.vercel/output` on 127.0.0.1:4173 with the synthetic API, runs Playwright). First time: `pnpm --filter @prato/app exec playwright install chromium webkit`.
- The synthetic API (spec 011c) is the real auth stack on a fresh in-memory database, started by `node scripts/serve-output.ts --port 4173 --api synthetic` (refused when `VERCEL` is set). A `setup` project signs the synthetic users A and B in and stores their sessions in `apps/app/e2e/.auth/` (gitignored). Each local test sends its own `x-forwarded-for`, so the real rate limits stay on.
- Against a deployment: set `E2E_BASE_URL` (and `E2E_EXPECT_COMMIT`), plus `VERCEL_AUTOMATION_BYPASS_SECRET` if Deployment Protection is on, then `pnpm --filter @prato/app test:e2e`.
- Owner steps: make `e2e · playwright + axe` a required check; turn CodeQL default setup off; optionally store a Vercel "Protection Bypass for Automation" secret as the Actions secret `VERCEL_AUTOMATION_BYPASS_SECRET` (without it, the preview job only logs a notice).

## Local dev auth (spec 011c)

- `pnpm dev` needs no network, `.env` or database: `/api` runs the synthetic API on an in-memory database at `http://localhost:5173`. Sign in as "Pessoa A" (`a@example.com`) or "Pessoa B" (`b@example.com`); their public test passwords live in `apps/app/e2e/users.ts`. `c@example.com` is allowlisted but has no account yet.
- The dev auth origin is exactly `http://localhost:5173`: Vite uses `strictPort`, so if 5173 is busy `pnpm dev` exits instead of moving to 5174 (free the port). Open the app at `http://localhost:5173`, not `127.0.0.1` or a LAN address, or sign-in answers 403.
- Editing a server file rebuilds the database and drops sessions. Without `x-forwarded-for` the browser shares one rate-limit bucket: after 5 sign-ins in a minute, restart the dev server.
- Never run Vite with `--host`: the secret and passwords are public by design.

## Auth (spec 011)

- Vercel env vars (Production and Preview): `BETTER_AUTH_SECRET` (≥ 32 random characters, e.g. `openssl rand -base64 48`; different per environment) and `ALLOWED_EMAILS` (the two household emails, comma-separated). Origins come from Vercel's system env; there is no `BETTER_AUTH_URL`.
- If either is missing or invalid, `/api/auth/*` answers 503 and the function log shows `auth_unconfigured:<secret|allowlist|origin>` once per instance. `/api/health` shows `auth: "ok"` when configured (and the database is reachable).
- Sign-up is first come within the allowlist: both members should create their accounts as soon as the sign-up screen (Criar conta, 011d) is on the develop preview, and again right after the first production deploy.
- Removing an email from `ALLOWED_EMAILS` blocks new sign-ins at once; existing sessions end only with 011a's re-check.

## MCP OAuth (spec 013)

- No new env vars. The issuer is `<baseURL>/api/auth` and the MCP resource `<baseURL>/mcp`, both from the same origins as auth. Check discovery with `curl https://<host>/.well-known/oauth-protected-resource/mcp` and `curl https://<host>/.well-known/oauth-authorization-server/api/auth`.
- Changing the production domain or rotating `BETTER_AUTH_SECRET` (which encrypts the token signing key) invalidates every Claude connection: both members reconnect.
- Previews sit behind Deployment Protection, so claude.ai cannot reach them; connect Claude only to production (after the `develop → main` merge). Each member adds a custom connector in claude.ai (Customize → Connectors → Add custom connector) with `https://<production host>/mcp`.
- `/mcp` (013b) logs one line per request: `{"evt":"mcp","rpc":…,"tool":…,"status":…,"ms":…}`. Many 401s for one member usually mean their connection was revoked or they left the allowlist (they reconnect in claude.ai); 429s mean more than 60 calls a minute from one member. `{"evt":"mcp_error","err":…}` lines are SDK rejections (bad media type, unsupported protocol version) and carry only the error class. A `responseMode: 'json'` warning once per cold start is expected.
- Local check with MCP Inspector (optional): `pnpm dev`, then `npx @modelcontextprotocol/inspector` in proxy mode against `http://localhost:5173/mcp` with OAuth (DCR, loopback redirect), signing in as a synthetic user; `tools/list` shows `context`, and calling it returns the digest.
- A member can disconnect Claude without claude.ai (013c): `DELETE /api/me/claude` (all) or `/api/me/claude/<id>` from their signed-in session (014 adds the "Desligar Claude" button). It takes effect on the next `/mcp` call and the next refresh; reconnecting in claude.ai creates a new consent and never revives the old tokens.
- Logs: `{"code":"cimd_host_rejected","host":…}` means a client's metadata URL is not one of claude.ai's known client URLs (`CLAUDE_CIMD_CLIENT_IDS` in `server/auth/oauth-policy.ts`); anonymous probes log it too. If Claude stops connecting and the log names `claude.ai`, its client URL probably moved: fetch the new one, check its `client_id` and `redirect_uris`, and add it with an ADR-061 amendment. Registration answering 503 `temporarily_unavailable` means 50 DCR clients were registered in the last 24 h; it reopens as they age out (cleanup of stale clients is out of scope for 013).

## Backups and restore (spec 066f)

Nothing here runs in CI or from an agent, and no connection string or key is stored in the repo, GitHub or Actions.

- **Neon restore window.** The Free plan keeps 6 hours of history (instant restore / time travel). Check the window in the Neon console under Backup & Restore. A mistaken delete or a bad migration noticed within 6 hours is undone by restoring the production branch to a point in time (or to a new branch, then repointing).
- **Release snapshot.** Before every `develop → main` merge that carries a migration (a new file in `apps/app/server/db/migrations/`), take Neon's one manual snapshot in the console (replace the previous one). The release PR template has a checklist line for this. Delete the manual snapshot 30 days after it was taken, or earlier once the next weekly dump exists and the release is verified, so it never outlives the 30-day delete-account copy promise.
- **Operator access.** As the operator, the owner can read the whole database and any dump the owner runs, including the other member's private data. This sits outside the member privacy model (which scopes the app and Claude, not the operator). Keep dumps encrypted, keep them only in the dedicated directory below, and delete any beyond the last 4 weekly ones.
- **Handling secrets and files (applies to every command below).**
  - Never put a connection string or password on a command line: it shows up in `ps` and in shell history. Do not rely on `HISTCONTROL`, a leading space or `fc` to hide it. Do not paste secrets into the terminal as an argument and do not read any `.env` file.
  - Set secrets as environment variables without echoing them, in the same shell session as the commands: `read -rs PGDATABASE` (zsh: `read -rs "PGDATABASE?"`), paste the unpooled connection string from your password manager, press Enter. libpq (`pg_dump`, `pg_restore`) takes `PGDATABASE` as a connection string, so no tool gets a secret in argv. For the restore target use a separate session or swap the value (`read -rs PGDATABASE` again) and also `read -rs RESTORE_URL` for `restore-check`, which reads `RESTORE_URL` when `--url` is not given. A `~/.pgpass` file (mode 600) is the alternative for the password. When you finish: `unset PGDATABASE PGPASSWORD RESTORE_URL`.
  - Dumps and decrypted files live only in a dedicated directory outside the repo, created private: `umask 077; mkdir -p ~/prato-backups`, and you work from there (`cd ~/prato-backups`), never from the repo or another working directory. The repo `.gitignore` also blocks `*.dump`, `*.sql.gz`, `*.age`, `*.gpg` and `prato-backup-*` as a safety net, but that is not the plan. After any session run `git -C ~/dev/prato status --short` and confirm nothing new is listed.
- **Weekly dump (owner machine).** Use the unpooled connection string from your own password manager, set as above. Run it in bash or zsh with `pipefail`, so a failed `pg_dump` fails the whole command instead of leaving an empty encrypted file:
  `cd ~/prato-backups && umask 077 && set -o pipefail; pg_dump --format=custom --no-owner --no-acl | gpg --encrypt --recipient <your key id> > prato-backup-$(date +%F).dump.gpg`
  Then check the new file before rotating anything: `gpg --decrypt prato-backup-<date>.dump.gpg | pg_restore --list > /dev/null` must succeed. Only after it passes, keep the last 4 dumps and delete older ones (at most 30 days, matching the delete-account copy promise). If the check fails, delete the new file and keep the old dumps. Store them somewhere only you can read.
- **Restore drill (try it once, then every few months).** Restore into an empty database, never into a default Neon branch: a new branch is a copy of production and already holds every table, so the restore would "pass" without reading the dump. Use a local Postgres, or create an empty database (`CREATE DATABASE prato_restore`) on a separate, non-production Neon branch (never inside the production branch, so release snapshots and branches made from production never copy it) and set its URL as `PGDATABASE` and `RESTORE_URL` as above (the production value must not stay set). The restored copy holds everyone's health data unencrypted and must never outlive the drill session. Work from `~/prato-backups`. Decrypt and load: `gpg --decrypt prato-backup-<date>.dump.gpg | pg_restore --no-owner --no-acl --exit-on-error`. Then check it: `pnpm --filter @prato/app restore-check` (it reads `RESTORE_URL`; passing `--url` puts the secret in argv, so do not). It is read-only and prints codes and table names only; `ok` means the migration journal (names, timestamps and hashes, in order) matches the committed one and every table the app expects exists. `journalMismatch` names the first differing entry and whether it is missing, extra or different: use a dump from the same release, or accept that the restore is behind (`pnpm db:migrate` only runs in the guarded Vercel build and does nothing locally, so do not point it at a restore). `tableMissing` names a table the dump lacks.
  **Teardown (mandatory, whether `restore-check` says ok or fails; the drill is not finished until every item is done):**
  1. Delete the temporary Neon branch (or, for a local Postgres, drop the database and remove the cluster or data directory). If you used `CREATE DATABASE prato_restore` on a Neon branch, run `DROP DATABASE prato_restore` first, then still delete that branch.
  2. Verify it is gone: the branch no longer appears in the Neon console branch list (or `neonctl branches list` for the project), and connecting to `RESTORE_URL` now fails. For a local database, `psql -l` no longer lists it.
  3. Delete any decrypted file you wrote and confirm `ls ~/prato-backups` holds only encrypted `*.gpg` dumps.
  4. `unset RESTORE_URL PGDATABASE PGPASSWORD`, and run `git -C ~/dev/prato status --short` to confirm it is clean.
     This keeps the 30-day delete-account copy promise.
- **Automated off-site copies** need spend or a new secret and are tracked separately (066g, owner decision).

## Refreshing food sources

Offline tooling in `apps/app/scripts/foods/` (spec 021a). Run from `apps/app`; nothing here runs in CI.

1. `pnpm foods fetch ciqual`: downloads the official xlsx to `.cache/foods/raw/` only if its sha256 matches the pin in `sources.ts`. A mismatch exits 1 and writes nothing. A new upstream file needs a PR that changes the pin and the version.
2. `pnpm foods find ciqual <text>`: lists up to 20 `code | name` candidates when curating `refs` in `content/foods/catalog.json`.
3. `pnpm foods import ciqual --review`: validates the referenced rows and writes `content/foods/sources/ciqual-2025.json` (deterministic, one row per line). `--review` prints `id | catalog name | source name | kcal P C F` for a human check of every mapping.
4. Commit the JSON and open a PR. `pnpm foods import insa-tca` writes only to the gitignored `.cache/foods/`; never commit INSA values (ADR-015).
