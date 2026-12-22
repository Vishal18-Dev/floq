# floq admin dashboard

floq's own page for running the business: subscription payments to approve, shops that
need a call, the shop list and a few numbers. One static file, `index.html`, served by the
backend at `/admin`. Data comes from `/api/dashboard`. It works on a laptop (sortable table) and a phone (cards).

It shows shops only. It never shows a shop's customers, their dues or its sales amounts.

## Turning on sign-in

Sign-in is Google, limited to the emails you list. Until both values are set, nobody can sign in.

1. In Google Cloud Console, go to **APIs & Services > Credentials** and create an **OAuth client ID**
   of type **Web application**. Under **Authorized JavaScript origins** add `https://floq.onrender.com`
   (and any other address the backend is served from). No redirect URI is needed.
2. In Render, open the backend's **Environment** page and set:
   - `ADMIN_GOOGLE_CLIENT_ID`: the client ID from step 1
   - `ADMIN_EMAILS`: the Google emails that may sign in, separated by commas
3. Open `https://floq.onrender.com/admin`.

Removing an email from `ADMIN_EMAILS` locks it out as soon as the backend restarts.
A sign-in lasts 14 days.
