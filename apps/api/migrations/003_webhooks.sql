-- 003_webhooks.sql
-- Supports the Stripe webhook (Day 9).
--
-- 1. stripe_events: remembers every Stripe event we have processed.
--    Stripe can send the same event more than once, so before doing any
--    work we try to insert the event id here. The PRIMARY KEY makes the
--    insert fail for duplicates, which is how we avoid double processing.
--
-- 2. orders.stripe_payment_intent_id: Stripe's id for the actual payment.
--    We need it to issue a refund if an item sold out.
--
-- 3. orders.status check: allow the new statuses 'paid' and 'refunded'.

create table if not exists stripe_events (
  id          text primary key,           -- Stripe event id, e.g. evt_123
  type        text not null,              -- e.g. checkout.session.completed
  received_at timestamptz not null default now()
);

alter table orders
  add column if not exists stripe_payment_intent_id text;

-- Drop any existing CHECK constraint that mentions "status"
-- (we don't know its auto-generated name), then add the new one.
do $$
declare
  c record;
begin
  for c in
    select conname
      from pg_constraint
     where conrelid = 'orders'::regclass
       and contype = 'c'
       and pg_get_constraintdef(oid) ilike '%status%'
  loop
    execute format('alter table orders drop constraint %I', c.conname);
  end loop;
end $$;

alter table orders
  add constraint orders_status_check
  check (status in ('pending', 'paid', 'refunded', 'cancelled'));