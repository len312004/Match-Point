import { createClient } from 'npm:@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const jsonResponse = (body: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return jsonResponse({ error: 'Method not allowed.' }, 405);

  const accessToken = request.headers.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!accessToken) return jsonResponse({ error: 'Sign in before deleting your account.' }, 401);

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !serviceRoleKey) {
    console.error('Account deletion is missing its Supabase server configuration.');
    return jsonResponse({ error: 'Account deletion is not configured.' }, 500);
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  try {
    const { data: { user }, error: userError } = await admin.auth.getUser(accessToken);
    if (userError || !user) return jsonResponse({ error: 'Your session is invalid. Sign in again.' }, 401);

    const avatarPath = user.user_metadata?.avatar_path;
    if (avatarPath === `${user.id}/avatar.jpg`) {
      const { error: avatarError } = await admin.storage
        .from('customer-avatars')
        .remove([avatarPath]);
      if (avatarError) {
        console.error('Unable to remove the customer profile photo before account deletion.', avatarError);
        return jsonResponse({ error: 'The profile photo could not be removed. Account was not deleted.' }, 500);
      }
    }

    const { error: deleteError } = await admin.auth.admin.deleteUser(user.id);
    if (deleteError) {
      console.error('Unable to delete the customer account.', deleteError);
      return jsonResponse({ error: 'Account could not be deleted. Please try again.' }, 500);
    }

    return jsonResponse({ deleted: true });
  } catch (error) {
    console.error('Unexpected error while deleting the customer account.', error);
    return jsonResponse({ error: 'Account could not be deleted. Please try again.' }, 500);
  }
});
