# Chairside

Phone receptionist for small independent salons. It books, reschedules and cancels appointments against real stylist availability, and recognizes requests that need a consult (color correction, extensions, big color changes) instead of booking them.

The demo shop is Fern & Fade, a fictional 3-chair salon. See `docs/brief.md` for the product brief and `docs/decisions.md` for the reasoning behind the architecture.

## Running locally

Requires Node 24, pnpm and Docker.

```
cp .env.example .env
cp .env.example .env.local
pnpm install
pnpm db:up
pnpm db:migrate && pnpm db:seed
pnpm dev
```
