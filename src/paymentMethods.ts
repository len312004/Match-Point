export const DEFAULT_GCASH_QR_IMAGE = '/gcash-qr.jpg';

export type PaymentMethod = {
  id: number;
  label: string;
  accountName: string;
  accountNumber: string;
  note: string;
  qrImage?: string;
};

export const withDefaultGcashQr = <T extends PaymentMethod>(methods: T[]): T[] =>
  methods.map((method) => {
    if (!/g[\s-]?cash/i.test(method.label)) return method;

    return {
      ...method,
      qrImage: method.qrImage || DEFAULT_GCASH_QR_IMAGE,
      accountName: method.accountName === 'Go8 Technology Inc' ? '' : method.accountName,
      accountNumber: method.accountNumber === '0917 123 4567' ? '' : method.accountNumber,
      note: ['Pay exact amount. Send screenshot as proof of payment.', 'Pay the exact amount. Send your payment screenshot as proof.'].includes(method.note)
        ? 'Scan the GCash QR code to pay the exact amount, then upload your payment screenshot.'
        : method.note,
    };
  });
