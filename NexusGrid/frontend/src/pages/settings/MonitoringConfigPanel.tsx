import NumberInput from '@/components/common/NumberInput';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Loader2, Save, Clock, AlertTriangle, Archive, RefreshCw, Power, UserRoundSearch } from 'lucide-react';
import { monitoringApi } from '@/lib/api';
import { cn } from '@/lib/utils';
import type { MonitoringConfig, MonitoringConfigUpdateRequest } from '@/types';
import toast from 'react-hot-toast';
import { useState, useEffect } from 'react';

function errDetail(err: unknown, fallback: string): string {
  const data = (err as { response?: { data?: Record<string, unknown> } })?.response?.data;
  if (!data) return fallback;
  if (typeof data.detail === 'string') return data.detail;
  const first = Object.values(data)[0];
  if (typeof first === 'string') return first;
  if (Array.isArray(first) && typeof first[0] === 'string') return first[0];
  return fallback;
}

function SettingCard({
  icon: Icon,
  label,
  description,
  children,
}: {
  icon: React.ElementType;
  label: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <div className="card p-5 space-y-4">
      <div className="flex items-start gap-3">
        <div className="w-9 h-9 rounded-lg bg-brand-100 dark:bg-brand-900/40 flex items-center justify-center shrink-0">
          <Icon className="w-4.5 h-4.5 text-brand-600 dark:text-brand-400" />
        </div>
        <div>
          <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-100">{label}</h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{description}</p>
        </div>
      </div>
      <div className="pl-12">{children}</div>
    </div>
  );
}

export default function MonitoringConfigPanel() {
  const qc = useQueryClient();

  const { data: config, isLoading, isError, refetch } = useQuery<MonitoringConfig>({
    queryKey: ['monitoring-config'],
    queryFn: () => monitoringApi.getConfig().then((r) => r.data),
  });

  const [offlineThreshold, setOfflineThreshold] = useState<number>(15);
  const [maxLogRetentionDays, setMaxLogRetentionDays] = useState<number>(90);
  const [trackActivity, setTrackActivity] = useState(false);
  const [activityDays, setActivityDays] = useState<number>(30);
  const [remoteActions, setRemoteActions] = useState(false);

  useEffect(() => {
    if (config) {
      setOfflineThreshold(config.offline_detection_threshold_minutes);
      setMaxLogRetentionDays(config.max_log_retention_days);
      setTrackActivity(config.track_activity);
      setActivityDays(config.activity_retention_days);
      setRemoteActions(config.remote_actions_enabled);
    }
  }, [config]);

  const mutation = useMutation({
    mutationFn: (data: MonitoringConfigUpdateRequest) => monitoringApi.updateConfig(data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['monitoring-config'] });
      toast.success('Monitoring configuration saved.');
    },
    onError: (err: unknown) => {
      toast.error(errDetail(err, 'Failed to save monitoring configuration.'));
    },
  });

  const hasChanges = config && (
    offlineThreshold !== config.offline_detection_threshold_minutes ||
    maxLogRetentionDays !== config.max_log_retention_days ||
    trackActivity !== config.track_activity ||
    activityDays !== config.activity_retention_days ||
    remoteActions !== config.remote_actions_enabled
  );

  const handleSave = () => {
    mutation.mutate({
      offline_detection_threshold_minutes: offlineThreshold,
      max_log_retention_days: maxLogRetentionDays,
      track_activity: trackActivity,
      activity_retention_days: activityDays,
      remote_actions_enabled: remoteActions,
    });
  };

  if (isLoading) {
    return (
      <div className="p-12 flex flex-col items-center gap-3 text-slate-500">
        <Loader2 className="w-6 h-6 animate-spin" />
        <p className="text-sm">Loading monitoring configuration…</p>
      </div>
    );
  }

  if (isError) {
    return (
      <div className="p-12 flex flex-col items-center gap-3 text-slate-500">
        <AlertTriangle className="w-6 h-6 text-red-500" />
        <p className="text-sm text-red-600 dark:text-red-400">Failed to load configuration.</p>
        <button type="button" className="btn-secondary" onClick={() => refetch()}>
          <RefreshCw className="w-4 h-4" /> Retry
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <SettingCard
        icon={Clock}
        label="Reporting interval"
        description="Each computer's agent reports once a minute. This is fixed in the agent; set the offline threshold below to decide when a silent computer counts as off."
      >
        <p className="text-sm text-slate-600 dark:text-slate-400">Every 1 minute</p>
      </SettingCard>

      <SettingCard
        icon={AlertTriangle}
        label="Offline Detection Threshold"
        description="Minutes without a report before a computer is shown as not reporting."
      >
        <label className="block">
          <span className="text-xs font-medium text-slate-600 dark:text-slate-400">Threshold (minutes)</span>
          <NumberInput className="input mt-1 w-32" min={2} max={1440} value={offlineThreshold} onChange={setOfflineThreshold} />
        </label>
      </SettingCard>

      <SettingCard
        icon={Archive}
        label="Max Log Retention"
        description="Monitoring logs older than this many days are automatically purged from the system."
      >
        <label className="block">
          <span className="text-xs font-medium text-slate-600 dark:text-slate-400">Retention (days)</span>
          <NumberInput className="input mt-1 w-32" min={7} max={3650} value={maxLogRetentionDays} onChange={setMaxLogRetentionDays} />
        </label>
      </SettingCard>

      <SettingCard
        icon={UserRoundSearch}
        label="Sign-in and app history"
        description="Records who signs in on each lab computer, when, and which apps they run. Visible to administrators and the lab's assistants."
      >
        <div className="space-y-3">
          <label className="flex items-center gap-2 text-sm cursor-pointer">
            <input type="checkbox" checked={trackActivity} onChange={(e) => setTrackActivity(e.target.checked)} /> Record it
          </label>
          {trackActivity && (
            <p className="text-xs text-amber-700 dark:text-amber-400">This is personal data. Tell students and staff before switching it on, and check that your institution allows it.</p>
          )}
          <label className="block">
            <span className="text-xs font-medium text-slate-600 dark:text-slate-400">Delete after (days)</span>
            <NumberInput className="input mt-1 w-32" min={1} max={365} value={activityDays} onChange={setActivityDays} />
          </label>
        </div>
      </SettingCard>

      <SettingCard
        icon={Power}
        label="Remote actions"
        description="Message, lock, log off, restart, shut down and clear temporary files. Off here means off for everyone, including actions still waiting."
      >
        <label className="flex items-center gap-2 text-sm cursor-pointer">
          <input type="checkbox" checked={remoteActions} onChange={(e) => setRemoteActions(e.target.checked)} /> Allow remote actions
        </label>
        <p className="text-xs text-slate-500 mt-2">Administrators can run them anywhere. Assistants need permission, given under People &amp; access → Role.</p>
      </SettingCard>

      {/* Save bar */}
      <div className="flex justify-end pt-2">
        <button
          type="button"
          className={cn('btn-primary', !hasChanges && 'opacity-50 cursor-not-allowed')}
          disabled={!hasChanges || mutation.isPending}
          onClick={handleSave}
        >
          {mutation.isPending ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <Save className="w-4 h-4" />
          )}
          Save Changes
        </button>
      </div>
    </div>
  );
}