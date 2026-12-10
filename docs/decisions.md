# Decisions

Short entries. What I chose, and why.

## 2026-12-09: Salons, not dentists
Dental booking is the default voice agent demo, and healthcare drags in compliance questions that aren't the interesting part. Salons have a real scheduling problem (stylist x service duration x buffer) and owners who physically can't answer the phone.

## 2026-12-09: Lead with consult detection
Plenty of agents can book a slot. Knowing when not to book is the harder judgment call and more useful to the owner.

## 2026-12-09: Enforce consult rules on the server
The prompt helps the agent recognize consult requests, but the booking endpoints reject `requires_consult` services no matter what. Prompts can be talked around. Constraints can't.

## 2026-12-09: Offer a consult slot instead of only a callback
A free 15 minute consult keeps the caller moving forward on the same call. The callback queue is the fallback if they decline.

## 2026-12-09: Fictional shop, seeded config
Fern & Fade is made up so the data can be shaped to cover edge cases. No owner settings UI in v1, since editing hours isn't what this project is about.

## 2026-12-09: Browser calls first, ask for name and number
Web calls are cheaper and recruiters can try the agent in one click. The tradeoff is no caller ID, so the agent asks.

## 2026-12-09: One Next.js app
Vapi runs the voice loop, so the backend is just tool endpoints, webhooks and a dashboard. Route handlers cover it. A separate service would add setup without adding anything.

## 2026-12-09: Raw SQL migrations + Kysely
The interesting Postgres pieces (exclusion constraints on `tstzrange`, availability functions, RLS) are hard to express in ORM schema DSLs. Plain SQL keeps the schema readable, and Kysely keeps queries typed.

## 2026-12-09: Neon, so evals get their own branch
Each eval run gets a fresh database branch: run the scenarios, assert on real rows, throw the branch away.

## 2026-12-10: Docker Postgres for local dev
Day-to-day dev runs against Postgres 16 in Docker on port 5433, so there's no account needed to get started and it works offline. Same major version as Neon, so the exclusion constraints and range types behave the same. Neon comes in with the evals, where branching is the point.

## 2026-12-10: Buffer lives inside the booked range
Each appointment stores `blocked_until` (end + shop buffer), and the exclusion constraint runs on `[starts_at, blocked_until)`. So the database enforces the 10 minute gap as well as preventing overlap, and the app can't forget it. `blocked_until` is stored rather than derived because `timestamptz + interval` isn't immutable and can't back a generated column.

## 2026-12-10: Consult rule enforced by a trigger too
The booking endpoints reject `requires_consult` services, and a trigger on `appointments` rejects them again. Endpoints are the first line; the trigger covers any other code path that writes the table, including future ones.

## 2026-12-10: Stylist must offer the service, via foreign key
`appointments (stylist_id, service_id)` references `stylist_services`, so "Jordan does balayage" can't be written. For consult-only services the link records who does the consult, which the trigger above keeps from becoming a booking.

## 2026-12-10: Availability is shop hours ∩ stylist hours
Both are stored as wall-clock `time` per ISO weekday in the shop's timezone. Stylist schedules are staggered in the seed (Jordan off Saturday, Priya starting at noon Tuesday) so evals have real gaps to hit.

## 2026-12-10: Generated Kysely types
`kysely-codegen` writes `src/db/types.ts` from the live schema. The migrations stay the single source of truth and the types can't drift.

## 2026-12-10: Idempotency keys in the schema
Appointments carry an optional `idempotency_key` (the tool-call id), callbacks are unique per `(call_id, reason)`, and webhooks go through a `webhook_events` ledger keyed on `(provider, dedupe_key)`. Retries hit a unique constraint instead of creating rows.
