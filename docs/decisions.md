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

## 2026-12-10: HMAC signatures on every Vapi request
Tool calls and webhooks both check Vapi's HMAC credential (sha256 over `{timestamp}.{body}`, hex, `x-signature` / `x-timestamp`) on the raw body, with a constant-time compare and a 5 minute window against replays. A missing secret rejects everything, so a misconfigured deploy fails closed. Vapi only attaches credentials to server URLs saved in its dashboard, not inline per-call config, so the assistant and tools have to be saved there.

## 2026-12-10: One tool endpoint, schemas shared with the agent
All tools go to `POST /api/tools` and dispatch by name. Argument schemas are zod in `src/agent/tools.ts`: the server validates with them, and the assistant's JSON Schema will be generated from the same objects. Calls in one request run sequentially so two bookings in a turn can't race each other.

## 2026-12-10: Expected tool failures are results, not errors
"Slot gone", "needs a consult" or a bad date come back in `result` as `{ ok: false, error, message }`, with the message written for the agent to act on. Vapi's `error` field is only for unexpected exceptions. Every response is a 200, because Vapi treats anything else as "no result".

## 2026-12-10: Calls are created by whichever message arrives first
A tool call, status update or end-of-call report can each be the first we hear of a call, so each upserts the `calls` row. The first prompt version recorded wins. It's read from the assistant's metadata; if it's missing the row says `unknown` rather than guessing.

## 2026-12-10: Outcome is the strongest action seen
Tools record outcomes as they succeed, ranked booked > consult booked > rescheduled > cancelled > callback queued. The end-of-call report sets `no_outcome` if nothing was captured, and queues a `no_booking` callback when we have a number to call. Telling "question answered" apart from "no outcome" needs the post-call extraction, which comes later.

## 2026-12-10: Webhooks claimed in the ledger, inside the same transaction
Each handled webhook inserts `(provider, dedupe_key)` into `webhook_events` in the transaction that applies it. A repeat is a no-op, and a failure rolls back the claim so Vapi's retry is processed. End-of-call reports dedupe per call; status updates per call and status.

## 2026-12-10: Shop from env in v1
Routes take the shop from `SHOP_ID`, in one function (`currentShopId`). With real phone numbers it'll come from the dialed number.

## 2026-12-10: No price quotes for consult services
For color correction and extensions the agent explains that pricing depends on the consult and offers the free consult (or a callback). It never quotes a figure, not even "usually starts around". A wrong number said on the phone becomes the caller's expectation, and the owner is the one who has to walk it back.

## 2026-12-10: Prompt versions are frozen files
Each prompt lives in `src/agent/prompts/vN.ts` and is never edited after release; a change is a new version, and `CURRENT_PROMPT` points at the live one. The version rides on the assistant's metadata and lands on every call row. The version names the template: shop facts (hours, prices, who does what) are filled in from the database when the assistant is built, so the prompt can't disagree with what the tools enforce.

## 2026-12-10: Today's date comes from Vapi at call time
The assistant is saved once, so the date can't be baked in. The prompt uses Vapi's Liquid date filter in the shop's timezone, including a YYYY-MM-DD form for tool arguments, so "next Tuesday" resolves against the shop's calendar rather than UTC.

## 2026-12-10: Claude Sonnet 5.5 at temperature 0.3
Consult detection is a judgment call on loosely worded requests, so the default is Sonnet. Haiku 5.5 would cut latency; the evals will show whether it holds the consult rule. Low temperature because following the rules consistently matters more than variety.

## 2026-12-10: The agent says it's automated
The first message says "I'm the shop's automated receptionist", and the prompt tells it to answer plainly if asked. Callers should know who they're talking to, and it sets expectations for the occasional mishearing.

## 2026-12-10: Tool JSON Schema generated from the zod schemas
`z.toJSONSchema` turns the same schemas the server validates into the tool parameters on the assistant, so a new argument or a changed requirement can't be added in one place and missed in the other. Tools are defined inline on the saved assistant so they version with the prompt.
