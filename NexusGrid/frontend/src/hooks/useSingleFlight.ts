import { useCallback, useRef } from 'react';

/**
 * Run an async action at most once at a time. A disabled button only takes effect after React
 * re-renders, so two clicks a few milliseconds apart used to submit twice (two faults, two restarts).
 */
export default function useSingleFlight() {
  const busy = useRef(false);
  return useCallback((action: () => Promise<unknown>) => {
    if (busy.current) return;
    busy.current = true;
    action().catch(() => undefined).finally(() => { busy.current = false; });
  }, []);
}
