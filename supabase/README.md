# Supabase setup

The app uses Supabase Auth, Postgres, Storage, and Edge Functions. Apply the migrations before deploying the frontend:

1. Link this project to Supabase with `npx supabase link --project-ref <project-ref>`.
2. Apply all migrations in `migrations/` in order, or run `npx supabase db push`.
3. Deploy the Edge Functions with `npx supabase functions deploy admin-username-auth` and `npx supabase functions deploy delete-customer-account`.

The shared-data migration creates tables for courts, venue settings, special dates, bookings, booking holds, open plays, loyalty memberships, and payment proof storage. It applies row-level security so customers can only access their own private records; public booking availability omits customer details. Production starts without imported browser-local records. Admin sign-in sets the trusted `app_metadata.role=admin` claim through the server-side admin function; customers cannot set this claim.

Customer image uploads are limited to payment proofs in the private `match-point-payment-proofs` bucket (JPG, PNG, or WebP, up to 2 MB). Customer profile-photo uploads are disabled; existing avatar files are not automatically deleted. Payment screenshots can be edited or AI-generated, so the venue must verify the reference and amount in its official payment account rather than relying on an image detector. Account deletion requires a valid signed-in customer session and removes any older avatar before deleting the Auth user. Booking records remain available to the venue with their customer owner reference cleared.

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
