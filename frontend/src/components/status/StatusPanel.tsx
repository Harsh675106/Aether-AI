import { useEffect } from "react";
import { motion } from "framer-motion";
import { Cpu, HardDrive, MemoryStick, Timer, BrainCircuit } from "lucide-react";

import { useSystemSnapshot } from "@/hooks/useSystemSnapshot";
import { useServiceStatusStore } from "@/stores/serviceStatusStore";

const SERVICE_REFRESH_MS = 30_000;
const SHORT_LABELS: Record<string, string> = {
  api: "API",
  llm: "LLM",
  voice: "Voice",
  search: "Search",
};

function formatBytes(bytes: number) {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(unit >= 3 ? 1 : 0)} ${units[unit]}`;
}

function formatUptime(seconds: number) {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return days ? `${days}d ${hours}h` : `${hours}h ${minutes}m`;
}

function Meter({ value }: { value: number }) {
  const clamped = Math.max(0, Math.min(100, value));
  const tone = clamped > 85 ? "from-rose-400 to-orange-400" : clamped > 65 ? "from-amber-300 to-orange-400" : "from-cyan-300 to-sky-500";
  return (
    <div className="h-[3px] w-14 overflow-hidden rounded-full bg-white/10">
      <motion.div
        className={`h-full rounded-full bg-gradient-to-r ${tone}`}
        animate={{ width: `${clamped}%` }}
        transition={{ duration: 0.6, ease: "easeOut" }}
      />
    </div>
  );
}

export function StatusPanel() {
  const { data, isLoading, isError } = useSystemSnapshot();
  const services = useServiceStatusStore((state) => state.services);
  const refresh = useServiceStatusStore((state) => state.refresh);

  useEffect(() => {
    const timer = window.setInterval(() => void refresh(), SERVICE_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const stats = data
    ? [
        { key: "cpu", icon: Cpu, label: "CPU", value: `${data.cpu_percent.toFixed(0)}%`, meter: data.cpu_percent, detail: `${data.cpu_cores} logical cores` },
        { key: "ram", icon: MemoryStick, label: "RAM", value: `${data.ram_percent.toFixed(0)}%`, meter: data.ram_percent, detail: `${formatBytes(data.ram_used_bytes)} / ${formatBytes(data.ram_total_bytes)}` },
        { key: "disk", icon: HardDrive, label: "Disk", value: `${data.disk_percent.toFixed(0)}%`, meter: data.disk_percent, detail: `${formatBytes(data.disk_used_bytes)} / ${formatBytes(data.disk_total_bytes)}` },
        { key: "uptime", icon: Timer, label: "Uptime", value: formatUptime(data.uptime_seconds), meter: null, detail: data.hostname },
      ]
    : [];

  return (
    <motion.div
      initial={{ opacity: 0, y: -14 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.7, ease: "easeOut" }}
      className="status-panel aether-panel pointer-events-auto flex min-w-0 items-center gap-1 rounded-full px-2 py-1.5"
    >
      {stats.length === 0 ? (
        <div className="flex items-center gap-2 px-3 py-1 text-[11px] uppercase tracking-[0.3em] text-sky-100/70">
          <span className="aether-status-dot" data-state={isError ? "fail" : "pending"} />
          {isError ? "Telemetry offline" : isLoading ? "Loading telemetry" : "Waiting for telemetry"}
        </div>
      ) : (
        stats.map((item) => {
          const Icon = item.icon;
          return (
            <div
              key={item.key}
              className="group relative hidden items-center gap-2 rounded-full px-3 py-1 transition hover:bg-white/5 sm:flex"
              title={item.detail}
            >
              <Icon className="h-3.5 w-3.5 text-cyan-300/80" />
              <div className="flex flex-col gap-1">
                <div className="flex items-baseline gap-1.5">
                  <span className="text-[9px] uppercase tracking-[0.3em] text-sky-100/50">{item.label}</span>
                  <span className="font-mono text-[12px] text-white">{item.value}</span>
                </div>
                {item.meter !== null && <Meter value={item.meter} />}
              </div>
            </div>
          );
        })
      )}

      {data && (
        <div className="hidden items-center gap-2 rounded-full border-l border-white/10 px-3 py-1 xl:flex" title={data.gpu ? `GPU: ${data.gpu}` : "Model in use"}>
          <BrainCircuit className="h-3.5 w-3.5 text-orange-300/90" />
          <span className="max-w-[11rem] truncate font-mono text-[11px] text-sky-50/90">{data.model}</span>
        </div>
      )}

      <div className="flex items-center gap-1 border-l border-white/10 pl-2">
        {services
          .filter((service) => service.id !== "core")
          .map((service) => (
            <button
              key={service.id}
              type="button"
              onClick={() => void refresh()}
              className="flex items-center gap-1.5 rounded-full px-2 py-1 text-[10px] uppercase tracking-[0.2em] text-sky-100/75 transition hover:bg-white/5 hover:text-white"
              title={`${service.label}: ${service.detail} (click to re-check)`}
            >
              <span className="aether-status-dot" data-state={service.state} />
              {SHORT_LABELS[service.id] ?? service.id}
            </button>
          ))}
      </div>
    </motion.div>
  );
}
