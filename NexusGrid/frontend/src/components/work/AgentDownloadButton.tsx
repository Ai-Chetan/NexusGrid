import { useState } from 'react';
import { Download, Loader2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { apiError, monitoringApi } from '@/lib/api';
import { triggerDownload } from '@/lib/csv';
import { cn } from '@/lib/utils';

/** Downloads the agent installer folder (zip). Unzip on the computer and run install_monitoring.bat / .sh. */
export default function AgentDownloadButton({ className }: { className?: string }) {
  const [busy, setBusy] = useState(false);
  const download = async () => {
    if (busy) return;
    setBusy(true);
    try {
      triggerDownload(await monitoringApi.downloadAgentPackage(), 'nexusgrid-agent.zip');
      toast.success('Unzip it on the computer and run install_monitoring.bat (Windows, as administrator) or install_monitoring.sh (Linux, as root).', { duration: 8000 });
    } catch (e) {
      toast.error(apiError(e, 'Could not download the agent'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" className={cn('btn-secondary', className)} onClick={download} disabled={busy}>
      {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />} Download agent
    </button>
  );
}
