import { createClient } from 'npm:@supabase/supabase-js@2';
import {
  corsHeadersFor,
  getAllowedOrigins,
  getAuthenticatedUser,
  isRecord,
  jsonResponse,
  payMongoAuthorization,
} from '../_shared/paymongo.ts';

const allowedOrigins = getAllowedOrigins();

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

  const contentLength = Number(request.headers.get('content-length') ?? 0);
  if (contentLength > 4096) return jsonResponse({ error: 'Request is too large.' }, 413, corsHeaders);

  let payload: unknown;
  try {
    const body = await request.text();
    if (body.length > 4096) return jsonResponse({ error: 'Request is too large.' }, 413, corsHeaders);
    payload = JSON.parse(body);
  } catch {
    return jsonResponse({ error: 'Invalid request.' }, 400, corsHeaders);
  }
  if (!isRecord(payload)) {
    return jsonResponse({ error: 'The booking details are invalid.' }, 400, corsHeaders);
  }

  const attemptId = typeof payload.attemptId === 'string' ? payload.attemptId : '';
  if (attemptId.trim()) {
    return jsonResponse({ error: 'Online checkout is disabled. Use the venue payment instructions and upload proof.' }, 410, corsHeaders);
  }
  const isPaymentRequest = attemptId.length > 0;
  const holdId = typeof payload.holdId === 'string' ? payload.holdId.trim() : '';
  const rawCustomer = isRecord(payload.customer) ? payload.customer : null;
  const customer = rawCustomer
    && typeof rawCustomer.name === 'string'
    && typeof rawCustomer.email === 'string'
    && typeof rawCustomer.phone === 'string'
    && typeof rawCustomer.expectedAmountCents === 'number'
    && Number.isSafeInteger(rawCustomer.expectedAmountCents)
    && rawCustomer.expectedAmountCents > 0
    && (rawCustomer.notes === undefined || typeof rawCustomer.notes === 'string')
    ? {
      name: rawCustomer.name,
      email: rawCustomer.email,
      phone: rawCustomer.phone,
      notes: typeof rawCustomer.notes === 'string' ? rawCustomer.notes : '',
      expectedAmountCents: rawCustomer.expectedAmountCents,
    }
    : null;
  if ((isPaymentRequest && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(attemptId))
    || (!isPaymentRequest && (holdId.length === 0 || holdId.length > 100 || !customer))) {
    return jsonResponse({ error: 'The booking details are invalid.' }, 400, corsHeaders);
  }

  const auth = await getAuthenticatedUser(request);
  if (!auth) return jsonResponse({ error: 'Sign in before starting a booking payment.' }, 401, corsHeaders);

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const secretKey = Deno.env.get('PAYMONGO_SECRET_KEY');
  if (!supabaseUrl || !serviceRoleKey) {
    console.error('PayMongo booking checkout is missing server configuration.');
    return jsonResponse({ error: 'Secure payment is not configured. Please contact the venue.' }, 503, corsHeaders);
  }
  if (isPaymentRequest && !secretKey) {
    console.error('PayMongo booking checkout is missing the server secret key.');
    return jsonResponse({ error: 'Secure payment is not configured. Please contact the venue.' }, 503, corsHeaders);
  }

  const userClient = createClient(supabaseUrl, auth.anonKey, {
    global: { headers: { Authorization: `Bearer ${auth.accessToken}` } },
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const serviceClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  try {
    let attemptData: unknown;
    let prepareError: { message: string } | null;
    if (isPaymentRequest) {
      const result = await userClient.rpc('prepare_approved_customer_booking_payment', {
        p_attempt_id: attemptId,
      });
      attemptData = result.data;
      prepareError = result.error;
    } else {
      if (!customer) return jsonResponse({ error: 'The booking details are invalid.' }, 400, corsHeaders);
      const result = await userClient.rpc('prepare_customer_booking_payment', {
        p_hold_id: holdId,
        p_customer: {
          name: customer.name.trim(),
          email: customer.email.trim(),
          phone: customer.phone.trim(),
          notes: customer.notes.trim(),
          expectedAmountCents: customer.expectedAmountCents,
        },
      });
      attemptData = result.data;
      prepareError = result.error;
    }
    if (prepareError) {
      return jsonResponse({ error: prepareError.message }, 409, corsHeaders);
    }
    if (!isRecord(attemptData)
      || typeof attemptData.attemptId !== 'string'
      || typeof attemptData.reference !== 'string'
      || typeof attemptData.expectedAmountCents !== 'number') {
      console.error('Booking payment preparation returned an invalid response.');
      return jsonResponse({ error: 'Secure checkout could not be prepared.' }, 500, corsHeaders);
    }
    if (isPaymentRequest && attemptData.status === 'expired') {
      return jsonResponse({ error: 'The payment window expired. Contact the venue to request approval again.' }, 409, corsHeaders);
    }

    if (!isPaymentRequest) {
      const { data: requestData, error: deferError } = await userClient.rpc(
        'defer_customer_booking_for_approval',
        { p_attempt_id: attemptData.attemptId },
      );
      if (deferError) return jsonResponse({ error: deferError.message }, 409, corsHeaders);
      if (!isRecord(requestData) || typeof requestData.reference !== 'string') {
        console.error('Booking approval request returned an invalid response.');
        return jsonResponse({ error: 'The booking request could not be submitted.' }, 500, corsHeaders);
      }
      return jsonResponse({
        attemptId: attemptData.attemptId,
        requestReference: requestData.reference,
        expectedAmountCents: requestData.expectedAmountCents,
        status: requestData.status,
      }, 200, corsHeaders);
    }

    if (typeof attemptData.checkoutUrl === 'string') {
      return jsonResponse({
        attemptId: attemptData.attemptId,
        reference: attemptData.reference,
        checkoutUrl: attemptData.checkoutUrl,
        expectedAmountCents: attemptData.expectedAmountCents,
      }, 200, corsHeaders);
    }

    const successUrl = new URL('/payment-return', origin);
    successUrl.searchParams.set('attempt', attemptData.attemptId);
    const cancelUrl = new URL(successUrl);
    cancelUrl.searchParams.set('cancelled', '1');

    let payMongoResponse: Response;
    try {
      payMongoResponse = await fetch('https://api.paymongo.com/v2/checkout_sessions', {
        method: 'POST',
        headers: {
          Authorization: payMongoAuthorization(secretKey!),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          data: {
            attributes: {
              line_items: [{
                name: `Court booking - ${attemptData.reference}`,
                amount: attemptData.expectedAmountCents,
                currency: 'PHP',
                quantity: 1,
              }],
              payment_method_types: ['gcash'],
              success_url: successUrl.toString(),
              cancel_url: cancelUrl.toString(),
              reference_number: attemptData.attemptId,
              send_email_receipt: true,
              metadata: {
                attempt_id: attemptData.attemptId,
                booking_reference: attemptData.reference,
                user_id: auth.user.id,
              },
            },
          },
        }),
      });
    } catch (requestError) {
      const { error: failError } = await serviceClient.rpc('fail_customer_booking_checkout', {
        p_attempt_id: attemptData.attemptId,
      });
      if (failError) console.error('Unable to close a failed booking checkout attempt.', failError);
      console.error('PayMongo checkout request failed.', requestError);
      return jsonResponse({ error: 'PayMongo could not start checkout. Please try again.' }, 502, corsHeaders);
    }

    const responseBody = await payMongoResponse.json().catch(() => null);
    const checkoutSession = isRecord(responseBody) && isRecord(responseBody.data)
      ? responseBody.data
      : null;
    const attributes = checkoutSession && isRecord(checkoutSession.attributes)
      ? checkoutSession.attributes
      : null;
    const sessionId = checkoutSession && typeof checkoutSession.id === 'string'
      ? checkoutSession.id
      : '';
    const checkoutUrl = attributes && typeof attributes.checkout_url === 'string'
      ? attributes.checkout_url
      : '';

    if (!payMongoResponse.ok || !sessionId || !checkoutUrl) {
      const { error: failError } = await serviceClient.rpc('fail_customer_booking_checkout', {
        p_attempt_id: attemptData.attemptId,
      });
      if (failError) console.error('Unable to close a failed booking checkout attempt.', failError);
      console.error('PayMongo rejected booking checkout creation.', {
        status: payMongoResponse.status,
        response: responseBody,
      });
      return jsonResponse({ error: 'PayMongo could not start checkout. Please try again.' }, 502, corsHeaders);
    }

    const { error: finishError } = await serviceClient.rpc('finish_customer_booking_checkout', {
      p_attempt_id: attemptData.attemptId,
      p_session_id: sessionId,
      p_checkout_url: checkoutUrl,
    });
    if (finishError) {
      console.error('PayMongo created a checkout session that could not be linked to its booking.', {
        attemptId: attemptData.attemptId,
        sessionId,
        error: finishError,
      });
      return jsonResponse({ error: 'Secure checkout could not be linked. Please contact the venue before paying.' }, 500, corsHeaders);
    }

    return jsonResponse({
      attemptId: attemptData.attemptId,
      reference: attemptData.reference,
      checkoutUrl,
      expectedAmountCents: attemptData.expectedAmountCents,
    }, 200, corsHeaders);
  } catch (error) {
    console.error('Unable to prepare PayMongo booking checkout.', error);
    return jsonResponse({ error: 'Secure checkout could not be prepared. Please try again.' }, 500, corsHeaders);
  }
});
