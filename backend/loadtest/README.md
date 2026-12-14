# floq beta load test

Simulates the three beta shops against a throwaway local backend and then checks the
data: every bill reached the server exactly once, totals, tokens, bill numbers, stock
and dues all add up.

| Shop | What it does in the test |
|---|---|
| Organic store (RETAIL) | 2 phones, packs + loose goods, 20% credit (khata) bills, half the bills shared as PDF, part payments |
| Chaat shop (FOOD) | 2 phones in the evening rush, kitchen screen moving orders through the queue |
| University canteen (FOOD) | 4 billing phones (2 on bad 4G that drops ~7% of requests), kitchen screen on live updates, 10% bills shared as PDF; 2 phones lose signal for a third of the rush and sync when they're back |

Extra scenarios: `long-offline` (one phone offline for N sales, then syncs) and
`ceiling` (phones billing non-stop until the server slows down).

## Run it

```bash
npm run build                                   # repo root
backend/loadtest/render-like.sh up              # Docker: API 0.5 CPU/512 MB, Postgres 0.1 CPU/256 MB (≈ Render starter + basic-256mb)
cd backend
npx tsx loadtest/floq-loadtest.ts --minutes 8                    # all three shops at once
npx tsx loadtest/floq-loadtest.ts --minutes 5 --scale 3          # 3x the rush
npx tsx loadtest/floq-loadtest.ts --scenario long-offline --count 300
npx tsx loadtest/floq-loadtest.ts --scenario ceiling
../backend/loadtest/render-like.sh down
```

Options: `--rtt 80` (phone to server round trip, ms), `--sync-batch 0` (sync the way the
app did before batching), `--old-tokens` (offline tokens the way the app did before:
`#OFF-101` on every phone), `--out report.json`.

It refuses to run against anything but localhost unless `LOADTEST_ALLOW_REMOTE=1`
(for a staging server), and refuses hosts that look like production. Restart the API
container between many runs: PIN login is limited to 10 per number per 15 minutes.

## Results, 14 Dec 2026 (Render-like limits)

| Run | Bills | Lost | Double | Notes |
|---|---|---|---|---|
| 8 min, 1x, before fixes | 680 (canteen 65/min) | 0 | 0 | 46 duplicate offline tokens in the canteen |
| 5 min, 3x, after fixes | 1,160 (canteen 176/min) | 0* | 0 | 0 duplicate tokens; totals, stock, dues and reports all match |
| 300 sales offline, before fixes | 300 | **300 stuck on the phone** | 0 | sync rejects more than 100 at once, forever |
| 300 sales offline, after fixes | 300 | 0 | 0 | 6 batches of 50, ~0.8 s each |

\* One sale on a bad-4G phone failed 4 taps in a row; the cashier gave up, so it never
reached the server (see "flaky network" in the PR).

Server time per bill (POST /orders) p95: 14 ms at 1x, 54 ms at 3x. Tap-to-token as the
cashier feels it (including 4G round trips and retries) p95: ~260 ms.

Ceiling with phones billing non-stop: about 450-650 bills/min on the 0.1 CPU database,
1,700-3,000 bills/min with a 1 CPU database. The database is the bottleneck; past ~16
non-stop phones the 20-connection pool runs out and requests fail after 5 s.
