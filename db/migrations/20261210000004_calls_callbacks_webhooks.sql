-- migrate:up

create table calls (
  id             uuid primary key default gen_random_uuid(),
  shop_id        uuid not null references shops(id),
  vapi_call_id   text not null,
  prompt_version text not null,   -- every call records which prompt ran it, so evals and prod compare across versions
  started_at     timestamptz,
  ended_at       timestamptz,
  ended_reason   text,
  outcome        text check (outcome in ('booked', 'rescheduled', 'cancelled', 'consult_booked', 'callback_queued', 'question_answered', 'no_outcome')),
  summary        text,
  transcript     jsonb,
  caller_name    text,
  caller_phone   text,
  client_id      uuid,
  cost_cents     int,
  created_at     timestamptz not null default now(),
  unique (vapi_call_id),
  unique (shop_id, id),
  foreign key (shop_id, client_id) references clients(shop_id, id)
);

create index calls_shop_started_idx on calls (shop_id, started_at desc);

alter table appointments
  add foreign key (shop_id, call_id) references calls(shop_id, id);

create table callbacks (
  id           uuid primary key default gen_random_uuid(),
  shop_id      uuid not null references shops(id),
  call_id      uuid,
  client_id    uuid,
  caller_name  text,
  caller_phone text,
  reason       text not null check (reason in ('consult_declined', 'no_booking', 'other')),
  service_id   uuid,             -- the consult service asked about, when there is one
  details      text not null,
  status       text not null default 'open' check (status in ('open', 'done')),
  created_at   timestamptz not null default now(),
  resolved_at  timestamptz,
  check ((status = 'done') = (resolved_at is not null)),
  -- one queue entry per call and reason, so a retried webhook or tool call can't duplicate it
  unique (call_id, reason),
  foreign key (shop_id, call_id) references calls(shop_id, id),
  foreign key (shop_id, client_id) references clients(shop_id, id),
  foreign key (shop_id, service_id) references services(shop_id, id)
);

create index callbacks_open_idx on callbacks (shop_id, created_at) where status = 'open';

-- Idempotency ledger for inbound webhooks: insert the key first, skip if it already exists.
create table webhook_events (
  id          uuid primary key default gen_random_uuid(),
  shop_id     uuid not null references shops(id),
  provider    text not null,
  dedupe_key  text not null,
  event_type  text not null,
  payload     jsonb not null,
  received_at timestamptz not null default now(),
  unique (provider, dedupe_key)
);

-- migrate:down

drop table webhook_events;
drop table callbacks;
alter table appointments drop constraint appointments_shop_id_call_id_fkey;
drop table calls;
