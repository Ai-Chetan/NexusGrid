import { Suspense, lazy, useCallback, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ScanLine } from 'lucide-react';
import toast from 'react-hot-toast';
import { layoutApi } from '@/lib/api';
import { cn } from '@/lib/utils';

// The camera/QR decoder (jsQR) is only downloaded when someone opens the scanner.
const QrScannerModal = lazy(() => import('@/components/common/QrScannerModal'));

/** Scan a machine's QR code and open its page. The server resolves the code within the user's labs. */
export default function ScanButton({ className, compact, onDone }: { className?: string; compact?: boolean; onDone?: () => void }) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);

  const onCode = useCallback(async (code: string) => {
    try {
      const system = await layoutApi.lookupSystem(code);
      if (system.layout_item_id == null) throw new Error('unplaced');
      setOpen(false);
      onDone?.();
      navigate(`/app/system/${system.layout_item_id}`);
    } catch {
      toast.error('No machine with that code in your labs.');
    }
  }, [navigate, onDone]);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={cn(compact ? 'w-9 h-9 flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800' : 'sidebar-link w-full', className)}
        title="Scan a machine's QR code"
        aria-label="Scan QR code"
      >
        <ScanLine className="w-4.5 h-4.5 shrink-0" />
        {!compact && <span className="flex-1 text-left">Scan QR</span>}
      </button>
      {open && (
        <Suspense fallback={null}>
          <QrScannerModal open onClose={() => setOpen(false)} onCodeDetected={onCode} />
        </Suspense>
      )}
    </>
  );
}
