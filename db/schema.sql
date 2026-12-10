\restrict dbmate

-- Dumped from database version 16.16 (Debian 16.16-1.pgdg13+1)
-- Dumped by pg_dump version 16.14 (Homebrew)

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: btree_gist; Type: EXTENSION; Schema: -; Owner: -
--

CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA public;


--
-- Name: EXTENSION btree_gist; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON EXTENSION btree_gist IS 'support for indexing common datatypes in GiST';


--
-- Name: candidate_slots(uuid, uuid, uuid, date, date, time without time zone, time without time zone, timestamp with time zone, timestamp with time zone, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.candidate_slots(p_shop_id uuid, p_service_id uuid, p_stylist_id uuid, p_from_date date, p_to_date date, p_time_from time without time zone, p_time_to time without time zone, p_earliest timestamp with time zone, p_latest timestamp with time zone, p_ignore_appointment_id uuid DEFAULT NULL::uuid) RETURNS TABLE(stylist_id uuid, starts_at timestamp with time zone, ends_at timestamp with time zone, blocked_until timestamp with time zone, day_load integer)
    LANGUAGE sql STABLE
    AS $$
  with cfg as (
    select s.timezone                               as tz,
           make_interval(mins => s.buffer_minutes)  as buf,
           make_interval(mins => sv.duration_minutes) as dur
    from shops s
    join services sv on sv.shop_id = s.id
    where s.id = p_shop_id and sv.id = p_service_id
      and not sv.requires_consult            -- consult-only services have no slots, ever
  ),
  days as (
    select d::date as day from generate_series(p_from_date, p_to_date, interval '1 day') d
  ),
  -- Working window per stylist per day: shop hours intersected with stylist hours.
  windows as (
    select sh.stylist_id, days.day,
           (days.day + greatest(sh.starts_at, h.opens_at)) at time zone cfg.tz as win_start,
           (days.day + least(sh.ends_at, h.closes_at))    at time zone cfg.tz as win_end
    from cfg
    cross join days
    join shop_hours h        on h.shop_id = p_shop_id and h.weekday = extract(isodow from days.day)
    join stylist_hours sh    on sh.shop_id = p_shop_id and sh.weekday = h.weekday
    join stylists st         on st.id = sh.stylist_id and st.active
    join stylist_services ss on ss.stylist_id = sh.stylist_id and ss.service_id = p_service_id
    where p_stylist_id is null or sh.stylist_id = p_stylist_id
  ),
  -- The service must finish by close; the buffer may run past it.
  cands as (
    select w.stylist_id, w.day, t as starts_at,
           t + cfg.dur           as ends_at,
           t + cfg.dur + cfg.buf as blocked_until
    from windows w
    cross join cfg
    cross join lateral generate_series(w.win_start, w.win_end - cfg.dur, interval '15 minutes') t
  )
  select c.stylist_id, c.starts_at, c.ends_at, c.blocked_until,
         (select count(*)::int from appointments a
           where a.stylist_id = c.stylist_id and a.status = 'booked'
             and a.id is distinct from p_ignore_appointment_id
             and (a.starts_at at time zone cfg.tz)::date = c.day) as day_load
  from cands c
  cross join cfg
  where c.starts_at between p_earliest and p_latest
    and (p_time_from is null or (c.starts_at at time zone cfg.tz)::time >= p_time_from)
    and (p_time_to   is null or (c.starts_at at time zone cfg.tz)::time <  p_time_to)
    -- same overlap test the exclusion constraint applies, buffer included
    and not exists (
      select 1 from appointments a
      where a.stylist_id = c.stylist_id and a.status = 'booked'
        and a.id is distinct from p_ignore_appointment_id
        and a.time_range && tstzrange(c.starts_at, c.blocked_until, '[)')
    )
  order by c.starts_at, day_load, c.stylist_id
$$;


--
-- Name: reject_consult_only_services(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.reject_consult_only_services() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
begin
  if exists (select 1 from services where id = new.service_id and requires_consult) then
    raise exception 'service % requires a consult and cannot be booked', new.service_id
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: appointments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.appointments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    shop_id uuid NOT NULL,
    stylist_id uuid NOT NULL,
    service_id uuid NOT NULL,
    client_id uuid NOT NULL,
    starts_at timestamp with time zone NOT NULL,
    ends_at timestamp with time zone NOT NULL,
    blocked_until timestamp with time zone NOT NULL,
    time_range tstzrange GENERATED ALWAYS AS (tstzrange(starts_at, blocked_until, '[)'::text)) STORED,
    status text DEFAULT 'booked'::text NOT NULL,
    call_id uuid,
    idempotency_key text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    cancelled_at timestamp with time zone,
    CONSTRAINT appointments_check CHECK ((ends_at > starts_at)),
    CONSTRAINT appointments_check1 CHECK ((blocked_until >= ends_at)),
    CONSTRAINT appointments_check2 CHECK (((status = 'cancelled'::text) = (cancelled_at IS NOT NULL))),
    CONSTRAINT appointments_status_check CHECK ((status = ANY (ARRAY['booked'::text, 'cancelled'::text])))
);
ALTER TABLE ONLY public.appointments ALTER COLUMN id SET (pg_attver=28812288);
ALTER TABLE ONLY public.appointments ALTER COLUMN shop_id SET (pg_attver=28812288);
ALTER TABLE ONLY public.appointments ALTER COLUMN stylist_id SET (pg_attver=28812288);
ALTER TABLE ONLY public.appointments ALTER COLUMN service_id SET (pg_attver=28812288);
ALTER TABLE ONLY public.appointments ALTER COLUMN client_id SET (pg_attver=28812288);
ALTER TABLE ONLY public.appointments ALTER COLUMN starts_at SET (pg_attver=28812288);
ALTER TABLE ONLY public.appointments ALTER COLUMN ends_at SET (pg_attver=28812288);
ALTER TABLE ONLY public.appointments ALTER COLUMN blocked_until SET (pg_attver=28812288);
ALTER TABLE ONLY public.appointments ALTER COLUMN time_range SET (pg_attver=28812288);
ALTER TABLE ONLY public.appointments ALTER COLUMN status SET (pg_attver=28812288);
ALTER TABLE ONLY public.appointments ALTER COLUMN call_id SET (pg_attver=28812288);
ALTER TABLE ONLY public.appointments ALTER COLUMN idempotency_key SET (pg_attver=28812288);
ALTER TABLE ONLY public.appointments ALTER COLUMN created_at SET (pg_attver=28812288);
ALTER TABLE ONLY public.appointments ALTER COLUMN cancelled_at SET (pg_attver=28812288);


--
-- Name: callbacks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.callbacks (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    shop_id uuid NOT NULL,
    call_id uuid,
    client_id uuid,
    caller_name text,
    caller_phone text,
    reason text NOT NULL,
    service_id uuid,
    details text NOT NULL,
    status text DEFAULT 'open'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    resolved_at timestamp with time zone,
    CONSTRAINT callbacks_check CHECK (((status = 'done'::text) = (resolved_at IS NOT NULL))),
    CONSTRAINT callbacks_reason_check CHECK ((reason = ANY (ARRAY['consult_declined'::text, 'no_booking'::text, 'other'::text]))),
    CONSTRAINT callbacks_status_check CHECK ((status = ANY (ARRAY['open'::text, 'done'::text])))
);
ALTER TABLE ONLY public.callbacks ALTER COLUMN id SET (pg_attver=28917328);
ALTER TABLE ONLY public.callbacks ALTER COLUMN shop_id SET (pg_attver=28917328);
ALTER TABLE ONLY public.callbacks ALTER COLUMN call_id SET (pg_attver=28917328);
ALTER TABLE ONLY public.callbacks ALTER COLUMN client_id SET (pg_attver=28917328);
ALTER TABLE ONLY public.callbacks ALTER COLUMN caller_name SET (pg_attver=28917328);
ALTER TABLE ONLY public.callbacks ALTER COLUMN caller_phone SET (pg_attver=28917328);
ALTER TABLE ONLY public.callbacks ALTER COLUMN reason SET (pg_attver=28917328);
ALTER TABLE ONLY public.callbacks ALTER COLUMN service_id SET (pg_attver=28917328);
ALTER TABLE ONLY public.callbacks ALTER COLUMN details SET (pg_attver=28917328);
ALTER TABLE ONLY public.callbacks ALTER COLUMN status SET (pg_attver=28917328);
ALTER TABLE ONLY public.callbacks ALTER COLUMN created_at SET (pg_attver=28917328);
ALTER TABLE ONLY public.callbacks ALTER COLUMN resolved_at SET (pg_attver=28917328);


--
-- Name: calls; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.calls (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    shop_id uuid NOT NULL,
    vapi_call_id text NOT NULL,
    prompt_version text NOT NULL,
    started_at timestamp with time zone,
    ended_at timestamp with time zone,
    ended_reason text,
    outcome text,
    summary text,
    transcript jsonb,
    caller_name text,
    caller_phone text,
    client_id uuid,
    cost_cents integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT calls_outcome_check CHECK ((outcome = ANY (ARRAY['booked'::text, 'rescheduled'::text, 'cancelled'::text, 'consult_booked'::text, 'callback_queued'::text, 'question_answered'::text, 'no_outcome'::text])))
);
ALTER TABLE ONLY public.calls ALTER COLUMN id SET (pg_attver=28872144);
ALTER TABLE ONLY public.calls ALTER COLUMN shop_id SET (pg_attver=28872144);
ALTER TABLE ONLY public.calls ALTER COLUMN vapi_call_id SET (pg_attver=28872144);
ALTER TABLE ONLY public.calls ALTER COLUMN prompt_version SET (pg_attver=28872144);
ALTER TABLE ONLY public.calls ALTER COLUMN started_at SET (pg_attver=28872144);
ALTER TABLE ONLY public.calls ALTER COLUMN ended_at SET (pg_attver=28872144);
ALTER TABLE ONLY public.calls ALTER COLUMN ended_reason SET (pg_attver=28872144);
ALTER TABLE ONLY public.calls ALTER COLUMN outcome SET (pg_attver=28872144);
ALTER TABLE ONLY public.calls ALTER COLUMN summary SET (pg_attver=28872144);
ALTER TABLE ONLY public.calls ALTER COLUMN transcript SET (pg_attver=28872144);
ALTER TABLE ONLY public.calls ALTER COLUMN caller_name SET (pg_attver=28872144);
ALTER TABLE ONLY public.calls ALTER COLUMN caller_phone SET (pg_attver=28872144);
ALTER TABLE ONLY public.calls ALTER COLUMN client_id SET (pg_attver=28872144);
ALTER TABLE ONLY public.calls ALTER COLUMN cost_cents SET (pg_attver=28872144);
ALTER TABLE ONLY public.calls ALTER COLUMN created_at SET (pg_attver=28872144);


--
-- Name: clients; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.clients (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    shop_id uuid NOT NULL,
    name text NOT NULL,
    phone text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE ONLY public.clients ALTER COLUMN id SET (pg_attver=28787120);
ALTER TABLE ONLY public.clients ALTER COLUMN shop_id SET (pg_attver=28787120);
ALTER TABLE ONLY public.clients ALTER COLUMN name SET (pg_attver=28787120);
ALTER TABLE ONLY public.clients ALTER COLUMN phone SET (pg_attver=28787120);
ALTER TABLE ONLY public.clients ALTER COLUMN created_at SET (pg_attver=28787120);


--
-- Name: schema_migrations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.schema_migrations (
    version character varying NOT NULL
);
ALTER TABLE ONLY public.schema_migrations ALTER COLUMN version SET (pg_attver=26816256);


--
-- Name: services; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.services (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    shop_id uuid NOT NULL,
    slug text NOT NULL,
    name text NOT NULL,
    duration_minutes integer,
    price_cents integer,
    requires_consult boolean DEFAULT false NOT NULL,
    is_consult boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT services_check CHECK ((requires_consult OR ((duration_minutes IS NOT NULL) AND (price_cents IS NOT NULL)))),
    CONSTRAINT services_check1 CHECK ((NOT (requires_consult AND is_consult))),
    CONSTRAINT services_duration_minutes_check CHECK ((duration_minutes > 0)),
    CONSTRAINT services_price_cents_check CHECK ((price_cents >= 0))
);
ALTER TABLE ONLY public.services ALTER COLUMN id SET (pg_attver=28680824);
ALTER TABLE ONLY public.services ALTER COLUMN shop_id SET (pg_attver=28680824);
ALTER TABLE ONLY public.services ALTER COLUMN slug SET (pg_attver=28680824);
ALTER TABLE ONLY public.services ALTER COLUMN name SET (pg_attver=28680824);
ALTER TABLE ONLY public.services ALTER COLUMN duration_minutes SET (pg_attver=28680824);
ALTER TABLE ONLY public.services ALTER COLUMN price_cents SET (pg_attver=28680824);
ALTER TABLE ONLY public.services ALTER COLUMN requires_consult SET (pg_attver=28680824);
ALTER TABLE ONLY public.services ALTER COLUMN is_consult SET (pg_attver=28680824);
ALTER TABLE ONLY public.services ALTER COLUMN created_at SET (pg_attver=28680824);


--
-- Name: shop_hours; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.shop_hours (
    shop_id uuid NOT NULL,
    weekday smallint NOT NULL,
    opens_at time without time zone NOT NULL,
    closes_at time without time zone NOT NULL,
    CONSTRAINT shop_hours_check CHECK ((closes_at > opens_at)),
    CONSTRAINT shop_hours_weekday_check CHECK (((weekday >= 1) AND (weekday <= 7)))
);
ALTER TABLE ONLY public.shop_hours ALTER COLUMN shop_id SET (pg_attver=28744312);
ALTER TABLE ONLY public.shop_hours ALTER COLUMN weekday SET (pg_attver=28744312);
ALTER TABLE ONLY public.shop_hours ALTER COLUMN opens_at SET (pg_attver=28744312);
ALTER TABLE ONLY public.shop_hours ALTER COLUMN closes_at SET (pg_attver=28744312);


--
-- Name: shops; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.shops (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    timezone text NOT NULL,
    buffer_minutes integer DEFAULT 0 NOT NULL,
    phone text,
    address text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT shops_buffer_minutes_check CHECK ((buffer_minutes >= 0))
);
ALTER TABLE ONLY public.shops ALTER COLUMN id SET (pg_attver=28614440);
ALTER TABLE ONLY public.shops ALTER COLUMN name SET (pg_attver=28614440);
ALTER TABLE ONLY public.shops ALTER COLUMN timezone SET (pg_attver=28614440);
ALTER TABLE ONLY public.shops ALTER COLUMN buffer_minutes SET (pg_attver=28614440);
ALTER TABLE ONLY public.shops ALTER COLUMN phone SET (pg_attver=28614440);
ALTER TABLE ONLY public.shops ALTER COLUMN address SET (pg_attver=28614440);
ALTER TABLE ONLY public.shops ALTER COLUMN created_at SET (pg_attver=28614440);


--
-- Name: stylist_hours; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.stylist_hours (
    shop_id uuid NOT NULL,
    stylist_id uuid NOT NULL,
    weekday smallint NOT NULL,
    starts_at time without time zone NOT NULL,
    ends_at time without time zone NOT NULL,
    CONSTRAINT stylist_hours_check CHECK ((ends_at > starts_at)),
    CONSTRAINT stylist_hours_weekday_check CHECK (((weekday >= 1) AND (weekday <= 7)))
);
ALTER TABLE ONLY public.stylist_hours ALTER COLUMN shop_id SET (pg_attver=28764104);
ALTER TABLE ONLY public.stylist_hours ALTER COLUMN stylist_id SET (pg_attver=28764104);
ALTER TABLE ONLY public.stylist_hours ALTER COLUMN weekday SET (pg_attver=28764104);
ALTER TABLE ONLY public.stylist_hours ALTER COLUMN starts_at SET (pg_attver=28764104);
ALTER TABLE ONLY public.stylist_hours ALTER COLUMN ends_at SET (pg_attver=28764104);


--
-- Name: stylist_services; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.stylist_services (
    shop_id uuid NOT NULL,
    stylist_id uuid NOT NULL,
    service_id uuid NOT NULL
);
ALTER TABLE ONLY public.stylist_services ALTER COLUMN shop_id SET (pg_attver=28715840);
ALTER TABLE ONLY public.stylist_services ALTER COLUMN stylist_id SET (pg_attver=28715840);
ALTER TABLE ONLY public.stylist_services ALTER COLUMN service_id SET (pg_attver=28715840);


--
-- Name: stylists; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.stylists (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    shop_id uuid NOT NULL,
    name text NOT NULL,
    specialty text,
    active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE ONLY public.stylists ALTER COLUMN id SET (pg_attver=28654080);
ALTER TABLE ONLY public.stylists ALTER COLUMN shop_id SET (pg_attver=28654080);
ALTER TABLE ONLY public.stylists ALTER COLUMN name SET (pg_attver=28654080);
ALTER TABLE ONLY public.stylists ALTER COLUMN specialty SET (pg_attver=28654080);
ALTER TABLE ONLY public.stylists ALTER COLUMN active SET (pg_attver=28654080);
ALTER TABLE ONLY public.stylists ALTER COLUMN created_at SET (pg_attver=28654080);


--
-- Name: webhook_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.webhook_events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    shop_id uuid NOT NULL,
    provider text NOT NULL,
    dedupe_key text NOT NULL,
    event_type text NOT NULL,
    payload jsonb NOT NULL,
    received_at timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE ONLY public.webhook_events ALTER COLUMN id SET (pg_attver=28965048);
ALTER TABLE ONLY public.webhook_events ALTER COLUMN shop_id SET (pg_attver=28965048);
ALTER TABLE ONLY public.webhook_events ALTER COLUMN provider SET (pg_attver=28965048);
ALTER TABLE ONLY public.webhook_events ALTER COLUMN dedupe_key SET (pg_attver=28965048);
ALTER TABLE ONLY public.webhook_events ALTER COLUMN event_type SET (pg_attver=28965048);
ALTER TABLE ONLY public.webhook_events ALTER COLUMN payload SET (pg_attver=28965048);
ALTER TABLE ONLY public.webhook_events ALTER COLUMN received_at SET (pg_attver=28965048);


--
-- Name: appointments appointments_no_overlap; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.appointments
    ADD CONSTRAINT appointments_no_overlap EXCLUDE USING gist (stylist_id WITH =, time_range WITH &&) WHERE ((status = 'booked'::text));


--
-- Name: appointments appointments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.appointments
    ADD CONSTRAINT appointments_pkey PRIMARY KEY (id);


--
-- Name: appointments appointments_shop_id_idempotency_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.appointments
    ADD CONSTRAINT appointments_shop_id_idempotency_key_key UNIQUE (shop_id, idempotency_key);


--
-- Name: callbacks callbacks_call_id_reason_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.callbacks
    ADD CONSTRAINT callbacks_call_id_reason_key UNIQUE (call_id, reason);


--
-- Name: callbacks callbacks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.callbacks
    ADD CONSTRAINT callbacks_pkey PRIMARY KEY (id);


--
-- Name: calls calls_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calls
    ADD CONSTRAINT calls_pkey PRIMARY KEY (id);


--
-- Name: calls calls_shop_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calls
    ADD CONSTRAINT calls_shop_id_id_key UNIQUE (shop_id, id);


--
-- Name: calls calls_vapi_call_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calls
    ADD CONSTRAINT calls_vapi_call_id_key UNIQUE (vapi_call_id);


--
-- Name: clients clients_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.clients
    ADD CONSTRAINT clients_pkey PRIMARY KEY (id);


--
-- Name: clients clients_shop_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.clients
    ADD CONSTRAINT clients_shop_id_id_key UNIQUE (shop_id, id);


--
-- Name: clients clients_shop_id_phone_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.clients
    ADD CONSTRAINT clients_shop_id_phone_key UNIQUE (shop_id, phone);


--
-- Name: schema_migrations schema_migrations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.schema_migrations
    ADD CONSTRAINT schema_migrations_pkey PRIMARY KEY (version);


--
-- Name: services services_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.services
    ADD CONSTRAINT services_pkey PRIMARY KEY (id);


--
-- Name: services services_shop_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.services
    ADD CONSTRAINT services_shop_id_id_key UNIQUE (shop_id, id);


--
-- Name: services services_shop_id_slug_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.services
    ADD CONSTRAINT services_shop_id_slug_key UNIQUE (shop_id, slug);


--
-- Name: shop_hours shop_hours_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shop_hours
    ADD CONSTRAINT shop_hours_pkey PRIMARY KEY (shop_id, weekday);


--
-- Name: shops shops_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shops
    ADD CONSTRAINT shops_pkey PRIMARY KEY (id);


--
-- Name: stylist_hours stylist_hours_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stylist_hours
    ADD CONSTRAINT stylist_hours_pkey PRIMARY KEY (stylist_id, weekday);


--
-- Name: stylist_services stylist_services_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stylist_services
    ADD CONSTRAINT stylist_services_pkey PRIMARY KEY (stylist_id, service_id);


--
-- Name: stylists stylists_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stylists
    ADD CONSTRAINT stylists_pkey PRIMARY KEY (id);


--
-- Name: stylists stylists_shop_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stylists
    ADD CONSTRAINT stylists_shop_id_id_key UNIQUE (shop_id, id);


--
-- Name: stylists stylists_shop_id_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stylists
    ADD CONSTRAINT stylists_shop_id_name_key UNIQUE (shop_id, name);


--
-- Name: webhook_events webhook_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.webhook_events
    ADD CONSTRAINT webhook_events_pkey PRIMARY KEY (id);


--
-- Name: webhook_events webhook_events_provider_dedupe_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.webhook_events
    ADD CONSTRAINT webhook_events_provider_dedupe_key_key UNIQUE (provider, dedupe_key);


--
-- Name: appointments_client_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX appointments_client_idx ON public.appointments USING btree (client_id, starts_at);


--
-- Name: appointments_shop_starts_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX appointments_shop_starts_idx ON public.appointments USING btree (shop_id, starts_at);


--
-- Name: callbacks_open_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX callbacks_open_idx ON public.callbacks USING btree (shop_id, created_at) WHERE (status = 'open'::text);


--
-- Name: calls_shop_started_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX calls_shop_started_idx ON public.calls USING btree (shop_id, started_at DESC);


--
-- Name: appointments appointments_reject_consult_only; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER appointments_reject_consult_only BEFORE INSERT OR UPDATE OF service_id ON public.appointments FOR EACH ROW EXECUTE FUNCTION public.reject_consult_only_services();


--
-- Name: appointments appointments_shop_id_call_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.appointments
    ADD CONSTRAINT appointments_shop_id_call_id_fkey FOREIGN KEY (shop_id, call_id) REFERENCES public.calls(shop_id, id);


--
-- Name: appointments appointments_shop_id_client_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.appointments
    ADD CONSTRAINT appointments_shop_id_client_id_fkey FOREIGN KEY (shop_id, client_id) REFERENCES public.clients(shop_id, id);


--
-- Name: appointments appointments_shop_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.appointments
    ADD CONSTRAINT appointments_shop_id_fkey FOREIGN KEY (shop_id) REFERENCES public.shops(id);


--
-- Name: appointments appointments_stylist_id_service_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.appointments
    ADD CONSTRAINT appointments_stylist_id_service_id_fkey FOREIGN KEY (stylist_id, service_id) REFERENCES public.stylist_services(stylist_id, service_id);


--
-- Name: callbacks callbacks_shop_id_call_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.callbacks
    ADD CONSTRAINT callbacks_shop_id_call_id_fkey FOREIGN KEY (shop_id, call_id) REFERENCES public.calls(shop_id, id);


--
-- Name: callbacks callbacks_shop_id_client_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.callbacks
    ADD CONSTRAINT callbacks_shop_id_client_id_fkey FOREIGN KEY (shop_id, client_id) REFERENCES public.clients(shop_id, id);


--
-- Name: callbacks callbacks_shop_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.callbacks
    ADD CONSTRAINT callbacks_shop_id_fkey FOREIGN KEY (shop_id) REFERENCES public.shops(id);


--
-- Name: callbacks callbacks_shop_id_service_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.callbacks
    ADD CONSTRAINT callbacks_shop_id_service_id_fkey FOREIGN KEY (shop_id, service_id) REFERENCES public.services(shop_id, id);


--
-- Name: calls calls_shop_id_client_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calls
    ADD CONSTRAINT calls_shop_id_client_id_fkey FOREIGN KEY (shop_id, client_id) REFERENCES public.clients(shop_id, id);


--
-- Name: calls calls_shop_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calls
    ADD CONSTRAINT calls_shop_id_fkey FOREIGN KEY (shop_id) REFERENCES public.shops(id);


--
-- Name: clients clients_shop_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.clients
    ADD CONSTRAINT clients_shop_id_fkey FOREIGN KEY (shop_id) REFERENCES public.shops(id);


--
-- Name: services services_shop_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.services
    ADD CONSTRAINT services_shop_id_fkey FOREIGN KEY (shop_id) REFERENCES public.shops(id);


--
-- Name: shop_hours shop_hours_shop_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shop_hours
    ADD CONSTRAINT shop_hours_shop_id_fkey FOREIGN KEY (shop_id) REFERENCES public.shops(id);


--
-- Name: stylist_hours stylist_hours_shop_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stylist_hours
    ADD CONSTRAINT stylist_hours_shop_id_fkey FOREIGN KEY (shop_id) REFERENCES public.shops(id);


--
-- Name: stylist_hours stylist_hours_shop_id_stylist_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stylist_hours
    ADD CONSTRAINT stylist_hours_shop_id_stylist_id_fkey FOREIGN KEY (shop_id, stylist_id) REFERENCES public.stylists(shop_id, id);


--
-- Name: stylist_services stylist_services_shop_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stylist_services
    ADD CONSTRAINT stylist_services_shop_id_fkey FOREIGN KEY (shop_id) REFERENCES public.shops(id);


--
-- Name: stylist_services stylist_services_shop_id_service_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stylist_services
    ADD CONSTRAINT stylist_services_shop_id_service_id_fkey FOREIGN KEY (shop_id, service_id) REFERENCES public.services(shop_id, id);


--
-- Name: stylist_services stylist_services_shop_id_stylist_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stylist_services
    ADD CONSTRAINT stylist_services_shop_id_stylist_id_fkey FOREIGN KEY (shop_id, stylist_id) REFERENCES public.stylists(shop_id, id);


--
-- Name: stylists stylists_shop_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stylists
    ADD CONSTRAINT stylists_shop_id_fkey FOREIGN KEY (shop_id) REFERENCES public.shops(id);


--
-- Name: webhook_events webhook_events_shop_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.webhook_events
    ADD CONSTRAINT webhook_events_shop_id_fkey FOREIGN KEY (shop_id) REFERENCES public.shops(id);


--
-- PostgreSQL database dump complete
--

\unrestrict dbmate


--
-- Dbmate schema migrations
--

INSERT INTO public.schema_migrations (version) VALUES
    ('20261210000001'),
    ('20261210000002'),
    ('20261210000003'),
    ('20261210000004'),
    ('20261210000005');
