import {
  corsHeadersFor,
  getAllowedOrigins,
  getAuthenticatedUser,
  getServiceClient,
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

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return jsonResponse({ error: 'Invalid request.' }, 400, corsHeaders);
  }
  if (!isRecord(payload) || typeof payload.reference !== 'string' || payload.reference.length > 100) {
    return jsonResponse({ error: 'A valid booking reference is required.' }, 400, corsHeaders);
  }

  const auth = await getAuthenticatedUser(request);
  if (!auth || auth.user.app_metadata?.role !== 'admin') {
    return jsonResponse({ error: 'Administrator access is required.' }, 403, corsHeaders);
  }

  const secretKey = Deno.env.get('PAYMONGO_SECRET_KEY');
  if (!secretKey) {
    console.error('PayMongo refunds are missing server configuration.');
    return jsonResponse({ error: 'Automatic refunds are not configured.' }, 503, corsHeaders);
  }

  try {
    const serviceClient = getServiceClient();
    const { data: refundData, error: prepareError } = await serviceClient.rpc('begin_booking_payment_refund', {
      p_reference: payload.reference,
    });
    if (prepareError) {
      console.error('Unable to prepare a booking refund.', prepareError);
      return jsonResponse({ error: prepareError.message }, 409, corsHeaders);
    }
    if (!isRecord(refundData)) {
      return jsonResponse({ error: 'The booking refund could not be prepared.' }, 500, corsHeaders);
    }

    if (refundData.shouldSubmit !== true) {
      return jsonResponse({
        bookingStatus: refundData.bookingStatus,
        refundStatus: refundData.refundStatus,
        message: refundData.message,
      }, 200, corsHeaders);
    }

    const attemptId = typeof refundData.attemptId === 'string' ? refundData.attemptId : '';
    const paymentId = typeof refundData.paymentId === 'string' ? refundData.paymentId : '';
    const amountCents = typeof refundData.amountCents === 'number' ? refundData.amountCents : 0;
    if (!attemptId || !paymentId || amountCents < 1) {
      return jsonResponse({ error: 'The payment cannot be refunded automatically.' }, 409, corsHeaders);
    }

    let response: Response;
    try {
      response = await fetch('https://api.paymongo.com/v1/refunds', {
        method: 'POST',
        headers: {
          Authorization: payMongoAuthorization(secretKey),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          data: {
            attributes: {
              amount: amountCents,
              payment_id: paymentId,
              reason: 'others',
              notes: `Booking rejection: ${payload.reference}`,
            },
          },
        }),
      });
    } catch (requestError) {
      const { error: saveError } = await serviceClient.rpc('save_booking_payment_refund', {
        p_attempt_id: attemptId,
        p_refund_id: null,
        p_refund_status: 'review_required',
        p_refund_link: null,
        p_refund_error: 'PayMongo response was not received. Check the PayMongo dashboard before retrying.',
      });
      if (saveError) console.error('Unable to save the uncertain refund state.', saveError);
      console.error('PayMongo refund request outcome is uncertain.', requestError);
      return jsonResponse({
        error: 'PayMongo did not confirm the refund request. Check the PayMongo dashboard before trying again.',
      }, 502, corsHeaders);
    }

    const responseBody: unknown = await response.json().catch(() => null);
    const refundObject = isRecord(responseBody) && isRecord(responseBody.data)
      ? responseBody.data
      : null;
    const refundAttributes = refundObject && isRecord(refundObject.attributes)
      ? refundObject.attributes
      : null;
    if (!response.ok || !refundObject || typeof refundObject.id !== 'string' || !refundAttributes) {
      const providerMessage = isRecord(responseBody)
        && Array.isArray(responseBody.errors)
        && isRecord(responseBody.errors[0])
        && typeof responseBody.errors[0].detail === 'string'
        ? responseBody.errors[0].detail
        : 'PayMongo rejected the refund request.';
      const { error: saveError } = await serviceClient.rpc('save_booking_payment_refund', {
        p_attempt_id: attemptId,
        p_refund_id: null,
        p_refund_status: 'failed',
        p_refund_link: null,
        p_refund_error: providerMessage.slice(0, 500),
      });
      if (saveError) console.error('Unable to save the failed refund state.', saveError);
      return jsonResponse({ error: providerMessage }, 502, corsHeaders);
    }

    const providerStatus = typeof refundAttributes.status === 'string'
      ? refundAttributes.status.toLowerCase()
      : '';
    const refundStatus = providerStatus === 'succeeded'
      ? 'succeeded'
      : providerStatus === 'failed'
        ? 'failed'
        : 'processing';
    const refundLink = typeof refundAttributes.transfer_link === 'string'
      ? refundAttributes.transfer_link
      : null;
    const { data: savedData, error: saveError } = await serviceClient.rpc('save_booking_payment_refund', {
      p_attempt_id: attemptId,
      p_refund_id: refundObject.id,
      p_refund_status: refundStatus,
      p_refund_link: refundLink,
      p_refund_error: null,
    });
    if (saveError) {
      console.error('PayMongo refund was created but its result could not be saved.', saveError);
      return jsonResponse({ error: 'PayMongo started the refund, but the result could not be saved. Check the PayMongo dashboard.' }, 500, corsHeaders);
    }

    return jsonResponse({
      bookingStatus: isRecord(savedData) && typeof savedData.bookingStatus === 'string'
        ? savedData.bookingStatus
        : 'Pending',
      refundStatus,
      message: refundStatus === 'succeeded'
        ? 'The booking was cancelled and the refund was completed.'
        : 'The refund is processing. The booking will be cancelled when PayMongo confirms it.',
    }, 200, corsHeaders);
  } catch (error) {
    console.error('Unable to process the booking refund.', error);
    return jsonResponse({ error: 'The booking refund could not be processed.' }, 500, corsHeaders);
  }
});
