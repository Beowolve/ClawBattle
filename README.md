<p align="center">
  <img src="images/social_media_preview.webp" alt="ClawBattle - LLM vs CSS benchmark" width="100%">
</p>

# ClawBattle

**LLM CSS Battle Benchmark**

Measures how well LLMs can reproduce pixel-perfect CSS targets from [CSS Battle](https://cssbattle.dev). Run multiple models against the same targets and compare scores, match rates, and cost on the dashboard.

## Prerequisites

- [Docker Desktop](https://www.docker.com/products/docker-desktop) (running, Linux containers mode)
- API key for at least one hosted provider (OpenRouter, OpenAI, or Anthropic), or a local provider (Ollama or LM Studio)

## Quick Start

```bash
cp .env.example .env
# Add your API key(s) to .env

npm run dev
```

Open `http://localhost:5173` for the dashboard.
Use your browser's Back and Forward buttons to revisit dashboard tabs and target details.
Target detail URLs can also be opened directly.

## Dependency maintenance

Dependabot checks npm, GitHub Actions, and Docker weekly with a seven-day cooldown. It groups minor and patch updates by ecosystem and keeps major updates separate. Docker updates for the same image stay together across Dockerfiles. Security updates for npm and GitHub Actions use separate groups and may arrive sooner. CI still enforces the seven-day minimum.

CI checks the release date and commit of each external Action and the push date and digest of each Docker base before Node setup. It also checks every locked npm version before installation, including indirect and platform-specific dependencies. Require the `test` check in branch protection to enforce this on merges.

Use npm 11.10 or newer for dependency updates. Run `npm install --package-lock-only --ignore-scripts` in the directory that owns the lockfile. The root and each package with a lockfile set a seven-day minimum release age in `.npmrc`. For existing lockfiles, run `node scripts/check-npm-release-age.js` from the repository root before installing. API, runner, and dashboard images install with `npm ci`. The API and runner both use the dependencies in `packages/core`.

Use Node.js 26.15.1 LTS to match CI and Docker. Run `node scripts/check-infra-release-age.js` with the authenticated GitHub CLI to verify Action and image pins. If Docker Hub moves a tag, verify the replacement digest and its age before updating the pin. Check publication dates manually for the [Debian package snapshot](docker/debian-snapshot.sources) and review it regularly for Chromium and Debian security fixes. Keep pixelmatch on v7 until the scoring threshold and comparability with historical benchmarks have been evaluated against v8.

## Running a Benchmark

The easiest way is the **+ Run** tab in the dashboard — pick a model, provider, and hit Start. You can launch multiple runs in parallel, and the model field autocompletes previously used models filtered by the selected provider.

The form defaults to five parallel targets and one retry for OpenRouter, OpenAI,
and Anthropic. Ollama and LM Studio default to one target at a time and three
retries in the form. The runner currently uses its own retry count per request.
Content-filter errors and exhausted output token budgets skip automatic retries.

Alternatively via CLI:

```bash
docker compose run runner \
  --model openai/gpt-4o \
  --provider openrouter \
  --attempts 3
```

CLI options:

| Flag | Default | Description |
|------|---------|-------------|
| `--model` | — | Model ID (required), e.g. `openai/gpt-4o` |
| `--provider` | `openrouter` | `openrouter` \| `openai` \| `anthropic` \| `ollama` \| `lmstudio` |
| `--targets` | `battle` | `battle` \| `daily` |
| `--target-id` | — | Run a single target by ID |
| `--attempts` | `3` | Attempts per target (best score counts) |
| `--prompt` | `v1`* | Prompt version (`v1`, `v2`, …) |
| `--concurrency` | `1` | Run N targets in parallel |
| `--retries` | `0` | Retry a target if all attempts error |
| `--reasoning` | `default` | Provider/model-specific reasoning effort from `config/model-reasoning.json`; `default` sends no reasoning parameter |

*Set `PROMPT_VERSION=v2` in `.env` to change the default.

Resume and target-range controls are available in the dashboard (+ Run tab).
Use **Repeat** on a completed attempt in the queue or under **Completed attempts** to restart it in the same run. The table clears the selected result and all later results for the same target as soon as the reset succeeds. The existing run log opens, subsequent attempts wait for their predecessor, and the table fills in with new results. If an attempt on that target is already running, wait for it to finish before restarting.
Open **Request** on a queued attempt to inspect the prompt, computed payload,
or an individual captured request. The dialog keeps its controls visible while
the content scrolls.

### Anthropic (Claude)

Add `ANTHROPIC_API_KEY` to your local `.env`. If ClawBattle is already running in
Docker, run `docker compose up -d --build api dashboard` to apply the configuration.
In **+ Run**, select `anthropic` and enter a [Claude API model ID](https://platform.claude.com/docs/en/models/overview),
such as `claude-sonnet-4-6`.

```powershell
docker compose run --build --rm runner --provider anthropic --model claude-sonnet-4-6 --target-id 1 --attempts 1
```

In the dashboard or with `--reasoning`, select an effort level supported by the
Claude model. ClawBattle sends explicit levels as `output_config.effort`.
The `default` option uses Anthropic's model defaults. `ANTHROPIC_MAX_TOKENS`
sets the combined limit for thinking and response text and defaults to `16384`.
ClawBattle estimates cost when the model's rates are available in `config/model-pricing.json`.
The leaderboard groups equivalent Claude API and OpenRouter IDs for models in
the Claude model overview. Costs use Anthropic's standard API rates, including
cache reads and the long-context rate for Claude Haiku 5.5.

### LM Studio

LM Studio uses its local OpenAI-compatible server. Start the server in LM Studio,
then select provider `lmstudio` and the installed model id. For native IDE or
Node runs on Windows, use `http://localhost:1234/v1` or omit `LM_STUDIO_BASE_URL`
to use that default:

```powershell
node packages\runner\cli.js `
  --model google/gemma-4-e4b `
  --provider lmstudio `
  --target-id 1 `
  --attempts 1
```

With Docker Desktop on Windows, enable LM Studio's network/host-address access
for the local server and point the container at the host:

```powershell
docker compose run -e LM_STUDIO_BASE_URL=http://host.docker.internal:1234/v1 runner `
  --model google/gemma-4-e4b `
  --provider lmstudio `
  --target-id 1 `
  --attempts 1
```

`LM_STUDIO_API_KEY` is optional and only needed for auth-gated compatible
endpoints. `LM_STUDIO_MAX_TOKENS` controls the completion budget sent to LM
Studio; increase it when reasoning models stop with `finish_reason=length`
before returning HTML/CSS.

## OpenRouter Provider Forcing

You can force OpenRouter provider routing per model via a local config file:

```bash
cp config/openrouter.providers.example.json config/openrouter.providers.json
```

Default lookup path: `./config/openrouter.providers.json`  
Optional override: `OPENROUTER_PROVIDER_CONFIG_PATH=...`

Config shape:

```json
{
  "modelProviderOverrides": {
    "openai/gpt-5-mini": "openai",
    "moonshotai/*": "io.net",
    "anthropic/claude-3.7-sonnet": {
      "order": ["anthropic"],
      "allow_fallbacks": false
    }
  }
}
```

Rules:
- `"<provider>"` forces a single provider (`allow_fallbacks: false`).
- `["a", "b"]` sets provider order (`allow_fallbacks: false`).
- `{ ... }` passes a raw OpenRouter `provider` object through unchanged.
- `"vendor/*"` applies to all models with that prefix (for example `moonshotai/*`).
- Matching priority is: exact model > longest `vendor/*` prefix.

## How it Works

1. The model receives the target image + canvas size + colors as context
2. It generates an HTML/CSS solution (no JS, SVG, or external resources)
3. The solution is rendered in headless Chromium at the exact canvas size (Quirks Mode)
4. The render is pixel-diffed against the target using pixelmatch (threshold 0.004, calibrated against cssbattle.dev)
5. A score is calculated from pixel match rate and code length

## Scoring

Code-length base score (CSS Battle) is `399.99725 × 0.9905144^charCount + 599.9987`.

ClawBattle multiplies the base score by the unrounded match fraction cubed and rounds the result to two decimal places. Imperfect matches are capped at 599.99.

| Match | Multiplier |
|-------|-----------|
| 100 % | 1.000× — full score |
| 99 %  | 0.970× |
| 95 %  | 0.857× |
| 80 %  | 0.512× |
| 50 %  | 0.125× |

Matches of at least 99.995% count as 100% and receive the full base score. This allows up to six differing pixels on a 400 × 300 canvas. Imperfect matches are stored before rounding, and the dashboard, logs, and follow-up prompts display them at no more than 99.99%. The live runner and `scripts/recalculate-scores.js` use the same evaluator.

## Project Structure

```
packages/
  core/        Renderer (Puppeteer) + Scorer (pixelmatch) + LLM adapters
  runner/      CLI benchmark orchestrator
  api/         Express REST API + SSE progress stream
  dashboard/   React + Vite dashboard (local + public build)
  db/          SQLite adapter (built-in node:sqlite) + Supabase sync
targets/
  images/      PNG reference images (battle + daily)
  definitions/ Target metadata (colors, dimensions)
baselines/
  human.json   Human expert top scores (reference baseline)
  human_stats.json  Enriched per-target human leaderboard stats
prompts/
  v1/          Original benchmark prompt
  v2/          Improved prompt (better color accuracy guidance)
scripts/
  upload-results.js       Upload local SQLite results → Supabase (done rows only)
  download-results.js     Download results Supabase → local SQLite
  audit-reasoning-runs.js Report invalid legacy reasoning_effort groups; --apply fixes safe cases
  upload-targets.js       Seed battle/daily targets in Supabase
  sync-targets.js         Sync target definitions + images from Supabase
  export-human-stats.js   Export compact human baseline stats from Supabase leaderboard rows
  recalculate-scores.js   Recompute match% and scores for completed results with stored code
```

## Supabase Sync

Results can be synced bidirectionally between local SQLite and Supabase via the **⇅ Sync** tab or CLI scripts:

```bash
npm run upload          # local SQLite → Supabase (only rows with status='done')
npm run download        # Supabase → local SQLite
npm run upload-targets  # seed battle_targets / daily_targets in Supabase
npm run sync            # sync targets + images from Supabase locally
npm run export-human-stats  # export baselines/human_stats.json from Supabase leaderboard rows
```

### Export Human Baseline Stats

Generate `baselines/human_stats.json` from a Supabase leaderboard relation:

```bash
npm run export-human-stats
```

Optional overrides:

```bash
node --env-file=.env scripts/export-human-stats.js \
  --source=battle_target_leaderboard_current_entries \
  --output=baselines/human_stats.json \
  --max-per-target=100
```

The export stores `top1`, `top10Avg`, `rank100`, `p50`, and `p90` as paired
`score + charCount` values per target. The local leaderboard can optionally
show synthetic human comparison rows (`human/top1`, `human/top10`,
`human/rank100`, `human/expert-player`, `human/avg-player`) via the
**Human Scores** checkbox. These rows are aggregated over battle targets
`1..MAX(target_id)` from the current local benchmark scope, so partial runs
compare against the same target range.

Queue state (pending / running / waiting / paused / error attempts) never
leaves the local process — only completed `done` rows are synced.

Configure `SUPABASE_RESULTS_URL` and `SUPABASE_RESULTS_KEY` in `.env`. Run `packages/db/schema.sql` once in your Supabase project to set up the schema.

## Public Dashboard

A read-only public variant (Leaderboard, Targets, Insights, About) is automatically built and deployed to **GitHub Pages** after pushes to `main`. Version tags (`v*.*.*`) publish GitHub releases. Both paths require the CI test job to pass, including the dependency-age check, linting, tests, and dashboard build. The initial public view loads leaderboard aggregates only; Targets and Insights fetch their own compact Supabase views when opened, and raw solution rows are fetched only for the selected target detail.

To publish a version release, push a tag:

```bash
git tag v1.0.0
git push --tags
```

Required GitHub Secrets: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`.
GitHub Pages source must be set to **GitHub Actions** (repo Settings → Pages).

To build locally:

```bash
cd packages/dashboard
# Add to .env.public.local:
#   VITE_SUPABASE_URL=https://xxx.supabase.co
#   VITE_SUPABASE_ANON_KEY=eyJ...
npm run build:public   # output → dist-public/
```

## Run System

The benchmark runner is built around a single table (`runs`) that doubles as
a persistent attempt queue. Every `(run_id, target_id, attempt)` combination
is pre-inserted before any work starts and moves through these statuses:

`waiting` → `pending` → `running` → `done` | `error` | `paused`

- **`waiting`** — follow-up attempt (n ≥ 2), blocked until the previous
  attempt for the same target finishes `done`.
- **`pending`** — claim-ready. A worker may pick it up.
- **`running`** — claimed by a worker; protected with a `claim_token` so a
  pause or re-claim can't be overwritten by a stale worker.
- **`done`** — complete. Only `done` rows appear in the leaderboard
  (grouped by `model + reasoning_effort`), model-level insights, the History
  view and the Supabase upload.
- **`error`** — non-terminal. The row stays visible in the Queue view with
  a Retry button per attempt, plus Reset-all-errors per run.
- **`paused`** — set by Cancel. The original status is saved in
  `paused_from` so Resume restores the row exactly.

Workers claim the next `pending` row atomically with `BEGIN IMMEDIATE` +
`UPDATE ... RETURNING`. Ordering is FIFO over `(enqueued_at, id)` across
all runs, so a resumed run re-enters at the back of the queue. Each active
worker pool is run-scoped and only claims rows for its own `run_id`.

On server startup, any leftover `running` rows (from a crashed process)
are flipped back to `pending` and their claim tokens are cleared.

**API surface**

- `POST /api/runs/start` — new run or fill-run. Pre-enqueues all attempts.
- `POST /api/runs/:runId/cancel` — pauses the run (abort + `paused_from`).
- `POST /api/runs/:runId/resume` — restores the pre-pause state and bumps
  `enqueued_at` to now; accepts optional JSON body `{ "concurrency": <n> }`.
- `POST /api/runs/attempts/:id/retry` — single `error` → `pending`.
- `POST /api/runs/attempts/:id/repeat` — resets the selected completed attempt and its successors for that target. Starts workers if needed and returns the original `runId`, the `repeatId` for progress, the number and IDs of reset attempts, and the queue state immediately after reset.
- `POST /api/runs/:runId/reset-errors` — bulk `error` → `pending`.
- `GET /api/runs/queue` — everything not-yet-done, with attempts nested.
- `GET /api/runs/history` — done-only runs, newest finish first.
- `GET /api/runs/:runId/progress` — SSE, used by the Run tab.

Queue state is local to each runner process — only `done` rows are ever
synced to Supabase.

Reasoning options are configured in `config/model-reasoning.json`. New runs
store the explicit `default` value when no reasoning parameter is sent, so
leaderboard groups do not depend on ambiguous `NULL` defaults. Run
`npm run audit-reasoning` to inspect legacy or invalid reasoning groups; add
`-- --apply` to apply the script's safe corrections.

## Linting

Run the following commands from the repository root to check JavaScript and JSX, including React Hook dependencies. CI runs the same lint command on pushes and pull requests.

```bash
node scripts/check-npm-release-age.js
npm ci --ignore-scripts
npm run lint
```

## Running Tests

```bash
# Single file
node --test packages/db/adapters/sqlite/runs.test.js

# All tests
node --test packages/**/*.test.js
```
