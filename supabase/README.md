# Supabase setup

The app uses Supabase Auth, Postgres, Storage, and Edge Functions. Apply the migrations before deploying the frontend:

1. Link this project to Supabase with `npx supabase link --project-ref <project-ref>`.
2. Apply all migrations in `migrations/` in order, or run `npx supabase db push`.
3. Deploy `admin-username-auth`, `delete-customer-account`, `create-booking-checkout`, and `create-product-checkout`. Deploy `refund-booking`, `refund-product-payment`, and `paymongo-webhook` only if legacy PayMongo payments still need support.

The shared-data migrations create tables for courts, venue settings, special dates, bookings, court and product payment attempts, open plays, loyalty memberships, and legacy payment proof storage. They apply row-level security so customers can only access their own private records; public booking availability omits customer details. Production starts without imported browser-local records. Admin sign-in sets the trusted `app_metadata.role=admin` claim through the server-side admin function; customers cannot set this claim.

Court bookings, open-play registrations, and loyalty memberships use approval-first manual payments. A customer submits a request without being charged. After approval, the customer pays directly using the venue's payment details or QR code and uploads proof within 24 hours. Approval holds booking/open-play capacity for 24 hours; submitted proof keeps that hold while the venue reviews it. The administrator must verify the transfer in the venue account before marking it paid. Returning rejected proof gives the customer another 24-hour window. Rejected unpaid requests need no refund. Payments transferred outside Courtflow cannot be refunded by the app; the venue must arrange those refunds manually. PayMongo checkout and automated refunds are retained only for legacy payments and requests.

The private `match-point-payment-proofs` bucket stores customer-uploaded proof images. The app accepts JPG, PNG, or WebP images up to 2 MB; uploaded screenshots are not treated as confirmation of receipt. Customer profile-photo uploads are disabled; existing avatar files are not automatically deleted. Account deletion requires a valid signed-in customer session and removes any older avatar before deleting the Auth user. Booking records remain available to the venue with their customer owner reference cleared.

## PayMongo payments

The current customer payment flow does not use PayMongo. Apply the migrations and deploy the request functions so customers can submit approval requests; the proof-submission and admin-verification RPCs are installed by the migrations. Keep the PayMongo integration only if the venue still needs to process legacy PayMongo payments and refunds:

1. For legacy PayMongo processing, set `PAYMONGO_SECRET_KEY` to a PayMongo **secret** key and `PAYMONGO_WEBHOOK_SECRET` to the webhook secret generated for that webhook. Keep both server-side; never add them to `VITE_` variables or source control.
2. Set `BOOKING_ALLOWED_ORIGINS` to the exact local and production origins allowed to call the payment/refund functions.
3. Deploy `create-booking-checkout`, `refund-booking`, `create-product-checkout`, `refund-product-payment`, and `paymongo-webhook` only if retaining legacy PayMongo processing. New approved requests must use manual venue payment instructions, not PayMongo checkout.
4. For legacy payments, configure the webhook URL as `https://<project-ref>.supabase.co/functions/v1/paymongo-webhook` and subscribe to `checkout_session.payment.paid` and `refund.updated`.
5. Before enabling the manual flow, test request submission, approval, capacity holds, proof upload, admin verification, proof return/re-upload, expiry and reapproval for all three products. Confirm that bookings and registrations are not created and memberships are not activated until an administrator verifies the transfer. Separately test legacy PayMongo refunds if those records remain in use.

For example, set secrets from PowerShell after replacing the placeholders with values from the PayMongo and Supabase dashboards:

```powershell
npx supabase secrets set PAYMONGO_SECRET_KEY="sk_test_REPLACE_ME" PAYMONGO_WEBHOOK_SECRET="whsk_REPLACE_ME" BOOKING_ALLOWED_ORIGINS="http://localhost:5173,https://your-production-domain.example"
```

For legacy PayMongo test payments, use the PayMongo test dashboard and a test webhook secret. Replace them with live credentials and a separate live-mode webhook secret only when needed; PayMongo recommends separate test and live webhook endpoints. GCash must be enabled for the merchant account. The current manual payment flow does not require PayMongo credentials. Legacy refund outcomes that PayMongo does not confirm are surfaced for administrator review and must be checked in the PayMongo dashboard before retrying.

## Password recovery and administrator access

Password reset links redirect to `/reset-password`. Add the local and production URLs for this route to Supabase Dashboard → Authentication → URL Configuration → Redirect URLs.

The administrator signs in with an admin name (or the mapped account email) and password at `/` or `/admin-login`. The name is mapped server-side to one existing Supabase Auth email; the email and any privileged key are never sent to the browser. Only that mapped account can access the dashboard. The login function assigns the protected `app_metadata.role=admin` claim after verifying the configured email, and refreshes the session so database policies can use that claim. The form does not create public administrator accounts.

1. Create the administrator's Auth account in Supabase Dashboard → Authentication → Users. Use a strong password and confirm the account.
2. Configure the account email used for the server-side mapping and the exact allowed browser origins as Edge Function secrets. `ADMIN_LOGIN_NAME` is optional; if omitted, the account email can be used as the login name:

```powershell
npx supabase secrets set ADMIN_LOGIN_NAME="venue-admin" ADMIN_AUTH_EMAIL="admin@example.com" ADMIN_ALLOWED_ORIGINS="http://localhost:5173,https://your-production-domain.example"
```

Replace the example values with your chosen admin name, the email used in step 1, and your actual local/production origins. The admin function also requires Supabase's server-side `SUPABASE_SERVICE_ROLE_KEY` to assign the protected role claim. Supabase provides this secret to Edge Functions; never expose or copy it into a `VITE_` variable.

The administrator enters only the configured admin name and password on the login screen. Forgot-password requests use that name and send recovery instructions to the mapped email. Never expose privileged Supabase keys in the browser.

## Production data

The frontend must be configured with the project URL and anon/publishable key in `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`. Do not put a service-role key in frontend environment variables. Court, venue, payment, and loyalty settings must be entered by the administrator after the migrations are applied. Existing browser `localStorage` data is not automatically imported.

Before opening customer bookings in production, verify the production site URL and password-reset redirect in Supabase Auth settings, configure the exact CORS origins above, and deploy the Edge Functions. Add a host-specific SPA fallback so routes such as `/explore`, `/court/...`, and `/my-bookings` resolve to `index.html`.

## Netlify deployment

The root `netlify.toml` builds the Vite app with `npm run build`, publishes `dist`, and enables the SPA fallback. In Netlify site environment variables, set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` to the Match Point project values. After Netlify assigns the site URL, add that exact origin to `ADMIN_ALLOWED_ORIGINS` and add the site's auth callback and `/reset-password` URLs to Supabase Auth's Redirect URLs.
