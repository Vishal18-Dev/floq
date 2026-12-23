# floq admin dashboard

floq's own page for running the business: subscription payments to approve, shops that
need a call, the shop list and a few numbers. One static file, `index.html`, served by the
backend at `/admin`. Data comes from `/api/dashboard`. It works on a laptop (sortable table) and a phone (cards).

It has three pages:

- **Today:** subscription payments to approve and shops that need a call.
- **Shops:** add, edit and delete shops; add, edit, block and remove the people who log in; give free days.
- **Metrics:** floq's own revenue and usage, with a CSV download.

It never shows a shop's customers or their dues, and sales appear only as a total across all shops.
Shops marked **Test shop** are left out of the call list and every number. A deleted shop that had made a
bill or paid leaves its dates and totals behind (`deleted_shops`, no name or phone), so past revenue stays right.

## Turning on sign-in

Sign-in is Google, limited to the emails you list. Until both values are set, nobody can sign in.

1. In Google Cloud Console, go to **APIs & Services > Credentials** and create an **OAuth client ID**
   of type **Web application**. Under **Authorized JavaScript origins** add `https://admin.floqapp.in`
   (and any other address the backend is served from). No redirect URI is needed.
2. In Render, open the backend's **Environment** page and set:
   - `ADMIN_GOOGLE_CLIENT_ID`: the client ID from step 1
   - `ADMIN_EMAILS`: the Google emails that may sign in, separated by commas
3. Open `https://admin.floqapp.in` (`https://floq.onrender.com/admin` also works, if it is an authorized origin too).

Removing an email from `ADMIN_EMAILS` locks it out as soon as the backend restarts.
A sign-in lasts 14 days.
