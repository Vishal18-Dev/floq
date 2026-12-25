-- Automatic renewal over UPI AutoPay, collected by Razorpay.

-- One row per approval a shop was asked for. id is Razorpay's subscription id.
CREATE TABLE IF NOT EXISTS autopay_mandates (
  id text primary key,
  store_id text not null references stores(id),
  plan text not null,
  tier text not null,
  amount numeric(10, 2) not null,
  status text not null,
  status_at bigint not null, -- when Razorpay sent this status, as events can arrive out of order
  link text not null,
  link_expires_at text not null,
  created_at text not null
);
CREATE INDEX IF NOT EXISTS idx_autopay_store ON autopay_mandates (store_id);

-- Razorpay wants a plan made once per period and amount.
CREATE TABLE IF NOT EXISTS autopay_plans (
  id text primary key,
  razorpay_plan_id text not null
);
