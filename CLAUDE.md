# Chairside

Voice receptionist for small independent salons. Books, reschedules and cancels against real stylist availability, and detects requests that need a consult instead of a booking. Demo shop is Fern & Fade (fictional). Read `docs/brief.md` before starting work and `docs/decisions.md` before changing architecture.

## Stack

- Next.js (App Router, TypeScript), one app: dashboard, demo page, tool endpoints, webhooks
- Vapi for the voice loop (browser web calls in v1)
- Postgres on Neon, raw SQL migrations via dbmate in `db/migrations/`
- Kysely for typed queries
- Evals in TypeScript under `evals/`

## Structure

```
docs/            brief, decisions, research
db/migrations/   plain .sql migrations
db/seed.sql      Fern & Fade shop, stylists, services, hours
src/app/         dashboard, demo page, api/tools, api/webhooks
src/agent/       versioned system prompt + tool schemas
src/db/          kysely client and queries
src/lib/         time parsing, timezone helpers, post-call extraction
evals/           scenarios, runner, judge
```

## Rules

- **Consult services are never bookable.** Booking endpoints must reject any service with `requires_consult = true`, whatever the agent sends. Don't rely on the prompt for this.
- **The agent only offers slots that came from `check_availability`.** Never let it construct times on its own.
- **Double-booking is prevented in the database** with an exclusion constraint on `(stylist_id, time_range)`. Don't replace this with app-level checks.
- **All times are stored as `timestamptz`.** The shop's timezone (America/Los_Angeles) lives on the shop row. Convert at the edges.
- **Webhooks verify signatures and are idempotent.** Retries must not create duplicate rows.
- **Every call records the prompt version** used, so eval and production results can be compared across versions.
- Every table carries `shop_id`. Keep multi-tenancy in mind even though v1 has one shop.

## Conventions

- Tight inline comments that explain why, not what
- Keep handlers thin: validation in the route, logic in `src/db` or `src/lib`
- When making an architectural choice, add a short dated entry to `docs/decisions.md`
- Copy in the UI and README describes what the product does. Avoid "AI-powered" or promotional AI framing.

## Git

- Never add Co-Authored-By lines or any Claude attribution to commits
- Small, focused commits with plain descriptive messages

## Commands

Local Postgres runs in Docker on port 5433. `DATABASE_URL`, `TEST_DATABASE_URL` and `SHOP_ID` lives in `.env` (dbmate) and `.env.local` (Next); copy both from `.env.example`.

```
pnpm db:up          # start Postgres (docker compose)
pnpm db:migrate     # apply migrations, refresh db/schema.sql
pnpm db:seed        # load Fern & Fade
pnpm db:reset       # drop, migrate, seed
pnpm db:new <name>  # new migration file
pnpm db:types       # regenerate src/db/types.ts from the live schema (run after migrating)
pnpm dev            # Next dev server; GET /api/health checks the DB
pnpm typecheck      # next typegen + tsc
pnpm lint
pnpm test           # vitest; rebuilds the chairside_test DB from migrations + seed each run
```

Evals: to be added.
