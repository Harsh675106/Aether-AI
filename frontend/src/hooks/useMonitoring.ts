import { useEffect, useMemo } from "react";

import { retainMonitoring, useMonitoringStore } from "@/stores/monitoringStore";

/** Live monitoring events from the backend WebSocket plus local voice events (shared connection). */
export function useMonitoring() {
  const events = useMonitoringStore((state) => state.events);

  useEffect(() => retainMonitoring(), []);

  return useMemo(() => ({ events }), [events]);
}
