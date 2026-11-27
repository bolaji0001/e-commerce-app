alter table orders add column if not exists stripe_session_id text unique;
alter table orders add column if not exists paid_at timestamptz;