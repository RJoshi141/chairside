# Chairside brief

## The problem

Small salons don't have a front desk. The owner is also a stylist, so when the phone rings mid-cut it goes to voicemail. Callbacks happen hours later, and by then some of those clients have booked somewhere else.

The bookings that do come in by phone aren't all equal either. A trim is easy. A caller who wants to go from box-dye black to platinum needs a stylist to look at their hair first, and booking them straight into a 3 hour slot sets everyone up for a bad day.

## What Chairside does

Chairside answers the phone for the salon. It books, reschedules and cancels appointments against real stylist availability, answers basic questions, and knows when a request needs a consult instead of a booking.

## Headline: consult detection

Some requests can't be priced or timed over the phone: color correction, extensions, and big color changes. Callers rarely use those words. They say "my last salon messed up my color" or "I want to go really blonde."

Chairside handles this in two layers:

1. **The service catalog is the source of truth.** Services marked `requires_consult` can't be booked. The booking endpoints reject them on the server, so the agent can't book one even if it tries.
2. **The agent recognizes consult requests in plain language.** When a request sounds like one of these, the agent explains why a consult is needed and offers a free 15 minute consult slot. If the caller doesn't want one, the request lands in the owner's callback queue with the details.

Success means the agent catches consult requests in however callers phrase them, and never books one as a regular appointment.

## Users

**Owner-stylist:** runs a 2 to 6 chair salon with no front desk. Wants fewer missed bookings and no surprise 3 hour color jobs.

**Caller:** a new or returning client who'd rather call than use a booking link. Usually knows roughly what they want and when.

## Demo shop: Fern & Fade

A fictional 3 chair salon. Open Tue to Sat, 10am to 7pm, Pacific time. 10 minute buffer between appointments.

| Stylist | Specialty |
|---|---|
| Maya | Color, balayage |
| Jordan | Short cuts, fades |
| Priya | Curly hair, extensions |

| Service | Duration | Price | Consult |
|---|---|---|---|
| Men's cut | 30 min | $45 | |
| Fade | 45 min | $50 | |
| Women's cut | 60 min | $75 | |
| Curly cut | 75 min | $90 | |
| Blowout | 45 min | $55 | |
| Single-process color | 90 min | $120 | |
| Balayage | 180 min | $250 | |
| Free consult | 15 min | $0 | |
| Color correction | varies | quoted | required |
| Extensions | varies | quoted | required |

## Caller flows

- **Book:** service, stylist (specific or "anyone"), time, read back, confirm
- **Reschedule / cancel:** look up by name and phone number
- **Questions:** prices, hours, location
- **Consult:** detect, explain, offer a consult slot, or queue a callback

v1 runs as a browser call, so there's no caller ID. The agent asks for name and phone number.

## Owner dashboard

- **Today:** bookings by stylist
- **Calls:** every call with a summary, outcome and transcript
- **Callback queue:** consult requests and calls that ended without a booking

## Non-goals for v1

Payments and deposits, SMS reminders, multi-location, an owner settings UI (shop config is seeded), real phone numbers, custom voices.

## Success metrics

- Consult detection accuracy across eval scenarios (target: catch rate 95%+, zero consult services booked)
- Booking success rate on standard requests
- Share of calls ending with a captured outcome
- Time to first response (p50)
- Cost per call

## Open questions

- Do callers accept a consult, or does it feel like a brush-off? Test the wording in evals.
- How much should the agent quote for consult services ("color correction usually starts around $200")? Helpful, but risky if it's wrong.
