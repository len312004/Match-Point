import { createClient } from 'npm:@supabase/supabase-js@2';

export type JsonRecord = Record<string, unknown>;

export const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const getAllowedOrigins = () =>
  (Deno.env.get('BOOKING_ALLOWED_ORIGINS') ?? Deno.env.get('ADMIN_ALLOWED_ORIGINS') ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

export const corsHeadersFor = (origin: string) => ({
  'Access-Control-Allow-Origin': origin,
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Max-Age': '86400',
  Vary: 'Origin',
});

export const jsonResponse = (body: JsonRecord, status = 200, headers: HeadersInit = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...headers, 'Content-Type': 'application/json' },
  });

export const getServiceClient = () => {
  const url = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !serviceRoleKey) throw new Error('Supabase server configuration is incomplete.');
  return createClient(url, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
};

export const getAuthenticatedUser = async (request: Request) => {
  const url = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const accessToken = request.headers.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!url || !anonKey || !accessToken) return null;

  const client = createClient(url, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: { user }, error } = await client.auth.getUser(accessToken);
  if (error || !user) return null;
  return { user, accessToken, url, anonKey };
};

export const payMongoAuthorization = (secretKey: string) =>
  `Basic ${btoa(`${secretKey}:`)}`;

const constantTimeEqual = (left: string, right: string) => {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
};

const toHex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

export const verifyPayMongoSignature = async (
  rawBody: string,
  signatureHeader: string | null,
  webhookSecret: string,
) => {
  if (!signatureHeader) return false;
  const fields = new Map(
    signatureHeader.split(/[;,]/).map((part) => {
      const separator = part.indexOf('=');
      return separator < 0
        ? ['', '']
        : [part.slice(0, separator).trim(), part.slice(separator + 1).trim()];
    }),
  );
  const timestamp = fields.get('t');
  const directSignature = signatureHeader.trim().replace(/^sha256=/i, '');
  const signatures = [fields.get('te'), fields.get('li'), fields.get('signature')]
    .filter((value): value is string => Boolean(value));
  if (/^[a-f\d]{64}$/i.test(directSignature)) signatures.push(directSignature);
  if (!signatures.length) return false;

  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(webhookSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const messages = timestamp
    ? [`${timestamp}.${rawBody}`, rawBody]
    : [rawBody];
  for (const message of messages) {
    const digest = toHex(new Uint8Array(await crypto.subtle.sign(
      'HMAC',
      key,
      new TextEncoder().encode(message),
    )));
    if (signatures.some((signature) => constantTimeEqual(signature.toLowerCase(), digest))) {
      return true;
    }
  }
  return false;
};
