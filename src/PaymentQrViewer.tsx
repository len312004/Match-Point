import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import './PaymentQrViewer.css';

type PaymentQrViewerProps = {
  src: string;
  label: string;
  imageClassName?: string;
};

function PaymentQrViewer({ src, label, imageClassName }: PaymentQrViewerProps) {
  const [isOpen, setIsOpen] = useState(false);

  useEffect(() => {
    if (!isOpen) return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setIsOpen(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen]);

  return (
    <>
      <button
        type="button"
        className="payment-qr-viewer-trigger"
        aria-label={`Enlarge ${label} payment QR code`}
        onClick={() => setIsOpen(true)}
      >
        <img className={imageClassName} src={src} alt={`${label} payment QR code`} />
      </button>
      {isOpen && (
        <div
          className="payment-qr-viewer-backdrop"
          role="presentation"
          onClick={(event) => { if (event.target === event.currentTarget) setIsOpen(false); }}
        >
          <section className="payment-qr-viewer-dialog" role="dialog" aria-modal="true" aria-label={`${label} payment QR code`}>
            <button type="button" className="payment-qr-viewer-close" aria-label="Close enlarged QR code" onClick={() => setIsOpen(false)}>
              <X size={20} />
            </button>
            <img src={src} alt={`Enlarged ${label} payment QR code`} />
            <p>Scan this QR code to pay</p>
          </section>
        </div>
      )}
    </>
  );
}

export default PaymentQrViewer;
