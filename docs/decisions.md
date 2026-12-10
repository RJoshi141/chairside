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

## 2026-12-10: Availability is one SQL function, shared by booking
`candidate_slots()` generates every bookable start (15 minute grid, hours intersection, buffer, lead time, horizon) and Postgres does the timezone conversion. `book` and `reschedule` call the same function for the requested day and only accept a start it returns. That's how "the agent only offers slots from `check_availability`" holds on the server: an invented time simply isn't in the set. The exclusion constraint still settles races.

## 2026-12-10: Booking policy as constants
15 minute grid, 1 hour minimum lead, 60 day horizon, 3 options per availability check, searches of at most 14 days. They live in `src/lib/policy.ts` rather than on the shop row because there's no settings UI in v1.

## 2026-12-10: "Anyone" goes to the least-booked stylist
When several stylists are free at the same start, the one with the fewest bookings that day gets offered. Spreads work across chairs instead of filling one stylist first.

## 2026-12-10: Options spread across the window
Availability returns up to 3 openings picked from equal thirds of the span of openings, so the agent says "10, 12:45 or 3:30" rather than three back-to-back times.

## 2026-12-10: Phone number is the lookup key, and gates changes
No caller ID in v1, so clients are keyed by normalized E.164 phone. Reschedule and cancel take the phone along with the appointment id and only act if they match, so the agent can't touch someone else's appointment with a guessed or misheard id. The name on file isn't overwritten by later calls.

## 2026-12-10: Separate test database
Tests rebuild `chairside_test` from migrations and seed on every run and never touch the dev database. Files run serially against it.
