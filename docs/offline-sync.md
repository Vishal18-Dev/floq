# FLOQ Offline Synchronization & Ticket Stability

## 1. Ticket Numbering Architecture (Customer-Visible & Final)

### Guiding Principle
> **A customer-visible queue or ticket number must NEVER change after synchronization.**

### Exact Behavior Breakdown

1. **Local Ticket Generation**:
   - When a device is offline and processes a sale, it assigns a customer-visible ticket number using a local counter ([storage.ts](file:///Users/vishalrao/Developer/floq/apps/vendor/src/services/storage.ts)): e.g. `#OFF-101`, `#OFF-102`.
   - This ticket number is immediately displayed on the POS screen and printed on customer receipts.
2. **Server Preservation on Synchronization**:
   - Every offline order carries a globally unique `clientOrderId` (UUID) and the generated `ticketNumber` (`#OFF-101`).
   - When connection is restored and `POST /api/sync` runs, `orderEngine.createOrder()` accepts and **preserves the exact client ticket number `#OFF-101`**.
   - The server inserts `#OFF-101` directly into `orders` and `queue_tickets` tables.
   - **Result**: What the customer saw on their receipt (`#OFF-101`) matches what appears on the server, the kitchen display, and realtime event streams!

---

## 2. Multi-Device Offline Model

| Property | Behavior |
| :--- | :--- |
| **Order Identity** | Assigned UUID `clientOrderId` (e.g. `offline_1771286400_abc12`). |
| **Sync Identity** | Uniquely identified by `client_order_id` in database table `orders` (`UNIQUE(store_id, client_order_id)`). |
| **Ticket Identity** | Device-scoped or local sequence ticket number (e.g. `#OFF-101`). Preserved on server upon sync. |
| **Queue Ordering** | On sync, server registers ticket into `queue_tickets`. Orders are ordered by `created_at` timestamp. |
| **Conflict Handling** | Duplicate sync requests for the same `clientOrderId` return existing order (`200 OK`) without creating duplicate records or incrementing sequences. |
| **Vendor View** | Vendor POS displays offline indicator, pending sync badge, and preserved local ticket number. |
| **Customer View** | Customer receives receipt with ticket `#OFF-101`, which remains unchanged throughout the order lifecycle. |

### Technical Concurrency Guarantee
Even if two devices (Device A and Device B) belonging to the same store create orders offline simultaneously, both assign distinct UUIDs. Upon reconnecting, the server ingests both records safely without sequence gaps or database primary key collisions.

---

## 3. Shop (retail) bills

Cash, UPI, credit and wholesale bills all work without internet. The phone builds the bill (`apps/vendor/src/services/offlineBills.ts`), queues it, and sends it to `POST /api/sync/retail`, which runs it through the same `createOrder()` as an online bill: stock, dues, ledger, bill number.

- **Never billed twice.** A bill keeps one id from the first tap. If the first try did reach the server, the synced copy is recognised and skipped.
- **Price is what the customer paid.** Lines carry the price charged, so a later price change does not rewrite the sale.
- **Bill numbers come from the server only**, in the order bills arrive. An offline bill has no number and can't be sent to the customer until it is synced.
- **Dated at the sale**, up to 7 days back. Older bills are dated when they arrive.
- **Shown while waiting:** stock, dues and today's total on that phone = last server copy + bills in its queue. Other phones see the bills after sync.
- **Refused bills stay on the phone:** `MANAGER_REQUIRED` (credit or wholesale, but a staff login is on the phone) and `SUBSCRIPTION_REQUIRED` (sold after the plan ended).
- **Deleted meanwhile:** a deleted product stays on the bill by name; a removed credit account is opened again.
- `/api/sync/retail` is a separate path on purpose: a server too old to know shop bills answers 404 and the bills wait, instead of being saved without stock or dues.
- **GST invoices:** a bill made offline gets its invoice and number when it syncs. For a shop that adds GST on top of shop orders, the phone adds it (`gstOnTop` in `retail.ts`) and sends it as `taxAdded`. The total the customer paid always stands: if rates or GST settings changed before the sync, the invoice is worked back out of that total.
- **Needs internet:** taking a dues payment, adding a credit customer, fixing the stock count, adding stock, sending or cancelling a bill. Payments and counts first send any waiting bills.
- New fields on `RetailCharge` travel with a queued bill by themselves; `backend/src/api/routes/sync.ts` still has to read them.
