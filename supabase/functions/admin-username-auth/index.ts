import { createClient } from 'npm:@supabase/supabase-js@2';

type JsonRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const allowedOrigins = (Deno.env.get('ADMIN_ALLOWED_ORIGINS') ?? '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

const corsHeadersFor = (origin: string) => ({
  'Access-Control-Allow-Origin': origin,
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Max-Age': '86400',
  Vary: 'Origin',
});

const jsonResponse = (body: JsonRecord, status = 200, headers: HeadersInit = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...headers, 'Content-Type': 'application/json' },
  });

Deno.serve(async (request) => {
  const origin = request.headers.get('origin') ?? '';
  const originAllowed = allowedOrigins.includes(origin);
  const corsHeaders = originAllowed ? corsHeadersFor(origin) : {};

  if (request.method === 'OPTIONS') {
    return originAllowed
      ? new Response('ok', { headers: corsHeaders })
      : new Response('Forbidden', { status: 403 });
  }
  if (request.method !== 'POST') return jsonResponse({ error: 'Method not allowed.' }, 405, corsHeaders);
  if (!originAllowed) return jsonResponse({ error: 'Origin is not allowed.' }, 403);

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const adminEmail = Deno.env.get('ADMIN_AUTH_EMAIL')?.trim().toLowerCase();
  const configuredAdminName = Deno.env.get('ADMIN_LOGIN_NAME')?.trim().toLowerCase() || adminEmail;
  if (!supabaseUrl || !anonKey || !serviceRoleKey || !configuredAdminName || !adminEmail) {
    console.error('Administrator username login is missing its server configuration.');
    return jsonResponse({ error: 'Administrator login is not configured.' }, 500, corsHeaders);
  }

  const contentLength = Number(request.headers.get('content-length') ?? 0);
  if (contentLength > 2048) return jsonResponse({ error: 'Request is too large.' }, 413, corsHeaders);

  let payload: unknown;
  try {
    const body = await request.text();
    if (body.length > 2048) return jsonResponse({ error: 'Request is too large.' }, 413, corsHeaders);
    payload = JSON.parse(body);
  } catch {
    return jsonResponse({ error: 'Invalid request.' }, 400, corsHeaders);
  }

  if (!isRecord(payload)) return jsonResponse({ error: 'Invalid request.' }, 400, corsHeaders);
  const action = payload.action;
  const adminName = typeof payload.adminName === 'string'
    ? payload.adminName.trim().toLowerCase()
    : '';
  if (adminName.length > 254) return jsonResponse({ error: 'Invalid request.' }, 400, corsHeaders);
  const isConfiguredAdmin = adminName === configuredAdminName || adminName === adminEmail;

  const auth = createClient(supabaseUrl, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const adminAuth = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  try {
    if (action === 'verify') {
      const accessToken = request.headers.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
      if (!accessToken) return jsonResponse({ authorized: false }, 200, corsHeaders);

      const { data: { user }, error } = await auth.auth.getUser(accessToken);
      return jsonResponse({
        authorized: !error
          && user?.email?.trim().toLowerCase() === adminEmail
          && user.app_metadata?.role === 'admin',
      }, 200, corsHeaders);
    }

    if (action === 'recover') {
      if (isConfiguredAdmin) {
        const { error } = await auth.auth.resetPasswordForEmail(adminEmail, {
          redirectTo: `${origin}/reset-password`,
        });
        if (error) {
          console.error('Administrator password recovery failed.', error);
          return jsonResponse({ error: 'Password recovery is unavailable.' }, 502, corsHeaders);
        }
      }
      return jsonResponse({ sent: true }, 200, corsHeaders);
    }

    if (action !== 'login') return jsonResponse({ error: 'Invalid request.' }, 400, corsHeaders);
    const password = typeof payload.password === 'string' ? payload.password : '';
    if (!isConfiguredAdmin || !password || password.length > 256) {
      return jsonResponse({ error: 'Invalid admin name or password.' }, 401, corsHeaders);
    }

    const { data, error } = await auth.auth.signInWithPassword({
      email: adminEmail,
      password,
    });
    if (error || data.user?.email?.trim().toLowerCase() !== adminEmail || !data.session) {
      return jsonResponse({ error: 'Invalid admin name or password.' }, 401, corsHeaders);
    }

    const { data: existingUser, error: existingUserError } = await adminAuth.auth.admin.getUserById(data.user.id);
    if (existingUserError || !existingUser.user) {
      console.error('Administrator role provisioning failed.', existingUserError);
      return jsonResponse({ error: 'Administrator access is unavailable.' }, 500, corsHeaders);
    }

    if (existingUser.user.app_metadata?.role !== 'admin') {
      const { error: roleError } = await adminAuth.auth.admin.updateUserById(data.user.id, {
        app_metadata: { ...existingUser.user.app_metadata, role: 'admin' },
      });
      if (roleError) {
        console.error('Administrator role provisioning failed.', roleError);
        return jsonResponse({ error: 'Administrator access is unavailable.' }, 500, corsHeaders);
      }
    }

    const { data: adminSession, error: adminSessionError } = await auth.auth.refreshSession({
      refresh_token: data.session.refresh_token,
    });
    if (adminSessionError || !adminSession.session || adminSession.user?.app_metadata?.role !== 'admin') {
      console.error('Administrator session issuance failed.', adminSessionError);
      return jsonResponse({ error: 'Administrator access is unavailable.' }, 500, corsHeaders);
    }

    return jsonResponse({
      access_token: adminSession.session.access_token,
      refresh_token: adminSession.session.refresh_token,
    }, 200, corsHeaders);
  } catch (error) {
    console.error('Administrator username authentication failed.', error);
    return jsonResponse({ error: 'Administrator authentication is unavailable.' }, 500, corsHeaders);
  }
});
