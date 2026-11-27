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
  if (!originAllowed) return jsonResponse({ error: 'Origin is not allowed.' }, 403, corsHeaders);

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
  if (!isRecord(payload)) return jsonResponse({ error: 'The payment details are invalid.' }, 400, corsHeaders);
  const productType = payload.productType;
  const attemptId = typeof payload.attemptId === 'string' ? payload.attemptId : '';
  if (attemptId.trim()) {
    return jsonResponse({ error: 'Online checkout is disabled. Use the venue payment instructions and upload proof.' }, 410, corsHeaders);
  }
  const isPaymentRequest = attemptId.length > 0;
  if (
    typeof productType !== 'string'
    || !['open_play', 'loyalty_membership'].includes(productType)
    || (isPaymentRequest
      ? !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(attemptId)
      : !isRecord(payload.details)
        || typeof payload.expectedAmountCents !== 'number'
        || !Number.isSafeInteger(payload.expectedAmountCents)
        || payload.expectedAmountCents < 1
        || (payload.holdId !== null && payload.holdId !== undefined && typeof payload.holdId !== 'string'))
  ) {
    return jsonResponse({ error: 'The payment details are invalid.' }, 400, corsHeaders);
  }
  const rawDetails = isRecord(payload.details) ? payload.details : null;
  const details = rawDetails
    && typeof rawDetails.name === 'string'
    && typeof rawDetails.email === 'string'
    && typeof rawDetails.phone === 'string'
    && (rawDetails.notes === undefined || typeof rawDetails.notes === 'string')
    ? {
      name: rawDetails.name,
      email: rawDetails.email,
      phone: rawDetails.phone,
      notes: typeof rawDetails.notes === 'string' ? rawDetails.notes : '',
    }
    : null;
  if (!isPaymentRequest && !details) {
    return jsonResponse({ error: 'The customer details are invalid.' }, 400, corsHeaders);
  }

  const auth = await getAuthenticatedUser(request);
  if (!auth) return jsonResponse({ error: 'Sign in before starting a payment.' }, 401, corsHeaders);

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const secretKey = Deno.env.get('PAYMONGO_SECRET_KEY');
  if (!supabaseUrl || !serviceRoleKey) {
    console.error('PayMongo product checkout is missing server configuration.');
    return jsonResponse({ error: 'Secure payment is not configured. Please contact the venue.' }, 503, corsHeaders);
  }
  if (isPaymentRequest && !secretKey) {
    console.error('PayMongo product checkout is missing the server secret key.');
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
    if (!isPaymentRequest) {
      const { data: existingRequest, error: existingError } = await userClient.rpc(
        'find_customer_product_payment_request',
        {
          p_product_type: productType,
          p_hold_id: typeof payload.holdId === 'string' ? payload.holdId : null,
        },
      );
      if (existingError) return jsonResponse({ error: existingError.message }, 409, corsHeaders);
      if (isRecord(existingRequest) && typeof existingRequest.reference === 'string') {
        return jsonResponse({
          attemptId: existingRequest.attemptId,
          requestReference: existingRequest.reference,
          status: existingRequest.status,
          expectedAmountCents: existingRequest.expectedAmountCents,
        }, 200, corsHeaders);
      }
    }

    let attemptData: unknown;
    let prepareError: { message: string } | null;
    if (isPaymentRequest) {
      const result = await userClient.rpc('prepare_approved_customer_product_payment', {
        p_product_type: productType,
        p_attempt_id: attemptId,
      });
      attemptData = result.data;
      prepareError = result.error;
    } else {
      if (!details) return jsonResponse({ error: 'The customer details are invalid.' }, 400, corsHeaders);
      const result = await userClient.rpc('prepare_customer_product_payment', {
        p_product_type: productType,
        p_hold_id: typeof payload.holdId === 'string' ? payload.holdId : null,
        p_details: {
          name: details.name.trim(),
          email: details.email.trim(),
          phone: details.phone.trim(),
          notes: details.notes.trim(),
        },
        p_client_expected_amount_cents: payload.expectedAmountCents,
      });
      attemptData = result.data;
      prepareError = result.error;
    }
    if (prepareError) return jsonResponse({ error: prepareError.message }, 409, corsHeaders);
    if (
      !isRecord(attemptData)
      || typeof attemptData.attemptId !== 'string'
      || typeof attemptData.reference !== 'string'
      || typeof attemptData.expectedAmountCents !== 'number'
    ) {
      console.error('Product payment preparation returned an invalid response.');
      return jsonResponse({ error: 'Secure checkout could not be prepared.' }, 500, corsHeaders);
    }
    if (isPaymentRequest && attemptData.status === 'expired') {
      return jsonResponse({ error: 'The payment window expired. Contact the venue to request approval again.' }, 409, corsHeaders);
    }

    if (!isPaymentRequest) {
      const { data: requestData, error: deferError } = await userClient.rpc(
        'defer_customer_product_for_approval',
        { p_attempt_id: attemptData.attemptId },
      );
      if (deferError) return jsonResponse({ error: deferError.message }, 409, corsHeaders);
      if (!isRecord(requestData) || typeof requestData.reference !== 'string') {
        console.error('Product approval request returned an invalid response.');
        return jsonResponse({ error: 'The request could not be submitted.' }, 500, corsHeaders);
      }
      return jsonResponse({
        attemptId: requestData.attemptId,
        requestReference: requestData.reference,
        status: requestData.status,
        expectedAmountCents: requestData.expectedAmountCents,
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
    successUrl.searchParams.set('type', 'product');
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
                name: `${productType === 'open_play' ? 'Open play' : 'Loyalty membership'} - ${attemptData.reference}`,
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
                payment_type: 'product',
                product_type: productType,
                payment_reference: attemptData.reference,
                user_id: auth.user.id,
              },
            },
          },
        }),
      });
    } catch (requestError) {
      const { error: failError } = await serviceClient.rpc('fail_customer_product_checkout', {
        p_attempt_id: attemptData.attemptId,
      });
      if (failError) console.error('Unable to close a failed product checkout attempt.', failError);
      console.error('PayMongo product checkout request failed.', requestError);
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
      const { error: failError } = await serviceClient.rpc('fail_customer_product_checkout', {
        p_attempt_id: attemptData.attemptId,
      });
      if (failError) console.error('Unable to close a rejected product checkout attempt.', failError);
      console.error('PayMongo rejected product checkout creation.', {
        status: payMongoResponse.status,
        response: responseBody,
      });
      return jsonResponse({ error: 'PayMongo could not start checkout. Please try again.' }, 502, corsHeaders);
    }

    const { error: finishError } = await serviceClient.rpc('finish_customer_product_checkout', {
      p_attempt_id: attemptData.attemptId,
      p_session_id: sessionId,
      p_checkout_url: checkoutUrl,
    });
    if (finishError) {
      console.error('PayMongo created a product checkout that could not be linked.', {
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
    console.error('Unable to prepare PayMongo product checkout.', error);
    return jsonResponse({ error: 'Secure checkout could not be prepared. Please try again.' }, 500, corsHeaders);
  }
});
