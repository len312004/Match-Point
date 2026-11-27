import {
  getServiceClient,
  isRecord,
  jsonResponse,
  payMongoAuthorization,
  verifyPayMongoSignature,
} from '../_shared/paymongo.ts';

const issueAutomaticRefund = async (
  serviceClient: ReturnType<typeof getServiceClient>,
  attemptId: string,
  paymentId: string,
  amountCents: number,
  secretKey: string,
  reference: string,
  paymentType: 'booking' | 'product',
) => {
  const saveRefundFunction = paymentType === 'product'
    ? 'save_customer_product_payment_refund'
    : 'save_booking_payment_refund';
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
            notes: `Payment could not be completed: ${reference}`,
          },
        },
      }),
    });
  } catch (error) {
    console.error('Automatic refund request outcome is uncertain.', error);
    const { error: saveError } = await serviceClient.rpc(saveRefundFunction, {
      p_attempt_id: attemptId,
      p_refund_id: null,
      p_refund_status: 'review_required',
      p_refund_link: null,
      p_refund_error: 'PayMongo response was not received. Check the PayMongo dashboard.',
    });
    if (saveError) console.error('Unable to save the automatic refund state.', saveError);
    return;
  }

  const body: unknown = await response.json().catch(() => null);
  const refundObject = isRecord(body) && isRecord(body.data) ? body.data : null;
  const attributes = refundObject && isRecord(refundObject.attributes) ? refundObject.attributes : null;
  if (!response.ok || !refundObject || typeof refundObject.id !== 'string' || !attributes) {
    const providerMessage = isRecord(body)
      && Array.isArray(body.errors)
      && isRecord(body.errors[0])
      && typeof body.errors[0].detail === 'string'
      ? body.errors[0].detail
      : 'PayMongo rejected the automatic refund request.';
    const { error: saveError } = await serviceClient.rpc(saveRefundFunction, {
      p_attempt_id: attemptId,
      p_refund_id: null,
      p_refund_status: 'failed',
      p_refund_link: null,
      p_refund_error: providerMessage.slice(0, 500),
    });
    if (saveError) console.error('Unable to save the failed automatic refund state.', saveError);
    console.error('PayMongo rejected an automatic refund.', { status: response.status, providerMessage });
    return;
  }

  const status = typeof attributes.status === 'string' ? attributes.status.toLowerCase() : '';
  const refundStatus = status === 'succeeded' ? 'succeeded' : status === 'failed' ? 'failed' : 'processing';
  const { error: saveError } = await serviceClient.rpc(saveRefundFunction, {
    p_attempt_id: attemptId,
    p_refund_id: refundObject.id,
    p_refund_status: refundStatus,
    p_refund_link: typeof attributes.transfer_link === 'string' ? attributes.transfer_link : null,
    p_refund_error: null,
  });
  if (saveError) console.error('Unable to save the automatic refund result.', saveError);
};

Deno.serve(async (request) => {
  if (request.method !== 'POST') return jsonResponse({ error: 'Method not allowed.' }, 405);

  const webhookSecret = Deno.env.get('PAYMONGO_WEBHOOK_SECRET');
  const secretKey = Deno.env.get('PAYMONGO_SECRET_KEY');
  if (!webhookSecret || !secretKey) {
    console.error('PayMongo webhook is missing server configuration.');
    return jsonResponse({ error: 'Webhook configuration is incomplete.' }, 503);
  }

  const rawBody = await request.text();
  if (rawBody.length > 1_000_000) return jsonResponse({ error: 'Webhook payload is too large.' }, 413);
  const signature = request.headers.get('x-paymongo-signature')
    ?? request.headers.get('paymongo-signature');
  if (!await verifyPayMongoSignature(rawBody, signature, webhookSecret)) {
    return jsonResponse({ error: 'Invalid webhook signature.' }, 401);
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return jsonResponse({ error: 'Invalid webhook payload.' }, 400);
  }
  if (!isRecord(payload) || !isRecord(payload.data)) {
    return jsonResponse({ error: 'Invalid webhook payload.' }, 400);
  }

  const event = payload.data;
  if (event.type !== 'checkout_session.payment.paid' && event.type !== 'refund.updated') {
    return jsonResponse({ received: true });
  }
  if (!isRecord(event.data)) return jsonResponse({ error: 'Invalid webhook event data.' }, 400);

  try {
    const serviceClient = getServiceClient();
    if (event.type === 'checkout_session.payment.paid') {
      const session = event.data;
      const attributes = isRecord(session.attributes) ? session.attributes : null;
      const payments = attributes && Array.isArray(attributes.payments) ? attributes.payments : [];
      const paidPayment = payments.find((payment) =>
        isRecord(payment)
        && isRecord(payment.attributes)
        && payment.attributes.status === 'paid'
      );
      if (!attributes || !isRecord(paidPayment) || !isRecord(paidPayment.attributes)) {
        return jsonResponse({ error: 'The paid checkout session has no confirmed payment.' }, 400);
      }

      const attemptId = isRecord(attributes.metadata) && typeof attributes.metadata.attempt_id === 'string'
        ? attributes.metadata.attempt_id
        : typeof attributes.reference_number === 'string'
          ? attributes.reference_number
          : '';
      const paymentId = typeof paidPayment.id === 'string' ? paidPayment.id : '';
      const paymentAttributes = paidPayment.attributes;
      const amountCents = typeof paymentAttributes.amount === 'number'
        ? paymentAttributes.amount
        : Number(paymentAttributes.amount);
      const currency = typeof paymentAttributes.currency === 'string'
        ? paymentAttributes.currency
        : '';
      const paymentMethod = isRecord(paymentAttributes.source) && typeof paymentAttributes.source.type === 'string'
        ? paymentAttributes.source.type
        : 'gcash';
      const sessionId = typeof session.id === 'string' ? session.id : '';
      const productPayment = isRecord(attributes.metadata) && attributes.metadata.payment_type === 'product';
      if (!attemptId || !paymentId || !Number.isSafeInteger(amountCents) || !sessionId) {
        return jsonResponse({ error: 'The payment confirmation is incomplete.' }, 400);
      }

      const completeFunction = productPayment
        ? 'complete_customer_product_payment'
        : 'complete_customer_booking_payment';
      const { data: result, error } = await serviceClient.rpc(completeFunction, {
        p_attempt_id: attemptId,
        p_session_id: sessionId,
        p_payment_id: paymentId,
        p_paid_amount_cents: amountCents,
        p_currency: currency,
        p_payment_method: paymentMethod,
      });
      if (error) {
        console.error('PayMongo payment could not be applied to its request.', error);
        return jsonResponse({ error: 'The payment confirmation could not be processed.' }, 500);
      }
      if (isRecord(result) && result.shouldRefund === true) {
        await issueAutomaticRefund(
          serviceClient,
          attemptId,
          paymentId,
          amountCents,
          secretKey,
          typeof attributes.reference_number === 'string' ? attributes.reference_number : attemptId,
          productPayment ? 'product' : 'booking',
        );
      }
      return jsonResponse({ received: true });
    }

    const refund = event.data;
    const attributes = isRecord(refund.attributes) ? refund.attributes : null;
    const refundId = typeof refund.id === 'string' ? refund.id : '';
    if (!attributes || !refundId || typeof attributes.status !== 'string') {
      return jsonResponse({ error: 'The refund event is incomplete.' }, 400);
    }
    const { data: productAttemptData, error: productLookupError } = await serviceClient.rpc(
      'get_customer_product_refund_attempt',
      { p_refund_id: refundId },
    );
    if (productLookupError) {
      console.error('Unable to match the PayMongo product refund event.', productLookupError);
      return jsonResponse({ error: 'The refund event could not be matched.' }, 500);
    }
    if (isRecord(productAttemptData) && typeof productAttemptData.attemptId === 'string') {
      const providerStatus = attributes.status.toLowerCase();
      const refundStatus = providerStatus === 'succeeded'
        ? 'succeeded'
        : providerStatus === 'failed'
          ? 'failed'
          : 'processing';
      const { error: saveProductError } = await serviceClient.rpc('save_customer_product_payment_refund', {
        p_attempt_id: productAttemptData.attemptId,
        p_refund_id: refundId,
        p_refund_status: refundStatus,
        p_refund_link: typeof attributes.transfer_link === 'string' ? attributes.transfer_link : null,
        p_refund_error: null,
      });
      if (saveProductError) {
        console.error('Unable to update a PayMongo product refund event.', saveProductError);
        return jsonResponse({ error: 'The refund event could not be saved.' }, 500);
      }
      return jsonResponse({ received: true });
    }

    const { data: attemptData, error: lookupError } = await serviceClient.rpc(
      'get_booking_payment_refund_attempt',
      { p_refund_id: refundId },
    );
    if (lookupError) {
      console.error('Unable to match the PayMongo refund event.', lookupError);
      return jsonResponse({ error: 'The refund event could not be matched.' }, 500);
    }
    if (!isRecord(attemptData) || typeof attemptData.attemptId !== 'string') {
      return jsonResponse({ received: true });
    }

    const providerStatus = attributes.status.toLowerCase();
    const refundStatus = providerStatus === 'succeeded'
      ? 'succeeded'
      : providerStatus === 'failed'
        ? 'failed'
        : 'processing';
    const { error: saveError } = await serviceClient.rpc('save_booking_payment_refund', {
      p_attempt_id: attemptData.attemptId,
      p_refund_id: refundId,
      p_refund_status: refundStatus,
      p_refund_link: typeof attributes.transfer_link === 'string' ? attributes.transfer_link : null,
      p_refund_error: null,
    });
    if (saveError) {
      console.error('Unable to update a PayMongo refund event.', saveError);
      return jsonResponse({ error: 'The refund event could not be saved.' }, 500);
    }
    return jsonResponse({ received: true });
  } catch (error) {
    console.error('Unable to process a PayMongo webhook.', error);
    return jsonResponse({ error: 'The webhook event could not be processed.' }, 500);
  }
});
