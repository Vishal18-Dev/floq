# floq customer QR ordering page

A customer scans the shop's QR, orders from their own phone, pays by UPI (or at
the counter), and watches their token until it is ready. No app, no login.

- **One file:** `index.html` (HTML, CSS and JS, no build step). Do not add a
  `package.json` here: `apps/*` is an npm workspace glob and a new package
  breaks the root `npm ci` unless the lockfile is updated too.
- **Served by the backend** at `order.floqapp.in/<store slug>`; the older
  `/o/<store slug>` links forward there (see `backend/src/server.ts`),
  so the page and the API share one origin. The page never takes an API host
  from the URL: a link that swapped the API could swap the UPI ID too.
- **Design:** "floq QR ordering screens" v2, approved Dec 14 2026: Kya khaoge?
  menu with live ticker, slide to pay, paper token chit with PAID stamp, lime
  ready screen, half-down shutter when ordering is paused, full or off.

## Flow and APIs (`/api/public`)

| Step | Call |
| --- | --- |
| Shop + whether it takes phone orders now (`qr.state`: OPEN, PAUSED, FULL, OFF) | `GET /stores/:slug` |
| Menu, with sold-out ("Khatam") items and Bestseller / Hot now stamps | `GET /stores/:slug/products` |
| Ticker lines | `GET /stores/:slug/ticker` |
| Place order (`payMode` UPI or COUNTER); UPI gets the exact amount (total + a few paise) and a `upi://pay` link with note `FLOQ-<token>` | `POST /stores/:slug/orders` |
| Track the token, tokens ahead, wait | `GET /orders/:id`, live via SSE `GET /orders/:id/stream` (5 s polling fallback) |

A QR order waits outside the kitchen (status NEW) until its money is seen: the
owner app matches the UPI "money received" alert (`POST /api/orders/upi-alert`)
or the owner taps "Mark paid" / "Got cash" (`POST /api/orders/:id/qr-paid`).
Unpaid orders cancel themselves after the shop's expiry (10 min by default).

The page remembers the open order on the phone, so coming back from the UPI
app, reloading, or reopening the link shows the token again.

Placing an order also sets a random `floq_visitor` cookie, used only to count
returning customers (`backend/src/services/qrVisitors.ts`). Only looking at the
menu sets nothing.

## Try it locally

Start the backend (`npm run dev:backend`), turn on QR ordering for a store
(owner app: Settings > QR ordering, or `PATCH /api/stores/settings` with
`{ "qrEnabled": true }`), then open `http://localhost:4000/o/<store slug>`.
