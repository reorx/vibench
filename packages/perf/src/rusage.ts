export interface Usage {
  cpuMs: number;
  pageReads: number;
  diskBytes: number | null;
  runnableMs: number | null;
}

// Only the Bun Server on macOS has these counters. Keep the library and the two buffers for all samples.
function macCounters() {
  const { dlopen, ptr } = require('bun:ffi');
  const { symbols } = dlopen('/usr/lib/libSystem.B.dylib', {
    proc_pid_rusage: { args: ['i32', 'i32', 'ptr'], returns: 'i32' },
    mach_timebase_info: { args: ['ptr'], returns: 'i32' },
  });
  const scale = new Uint32Array(2);
  if (symbols.mach_timebase_info(ptr(scale)) !== 0 || !scale[1]) return;
  const ms = scale[0]! / scale[1] / 1e6;
  // sys/resource.h, rusage_info_v4: 16-byte UUID then 35 uint64_t fields. Times are Mach ticks.
  const info = new BigUint64Array(37);
  return () => {
    if (symbols.proc_pid_rusage(process.pid, 4, ptr(info)) !== 0) return;
    return {
      cpuMs: Number(info[2]! + info[3]!) * ms,
      diskBytes: Number(info[18]!),
      writtenBytes: Number(info[19]!),
      footprint: Number(info[9]!),
      runnableMs: Number(info[36]!) * ms,
    };
  };
}
const counters = process.platform === 'darwin' && process.versions.bun ? macCounters() : undefined;

export function usage(): Usage & { writtenBytes?: number; footprint?: number } {
  const { userCPUTime, systemCPUTime, majorPageFault } = process.resourceUsage();
  const native = counters?.();
  return {
    pageReads: majorPageFault,
    cpuMs: native?.cpuMs ?? (userCPUTime + systemCPUTime) / 1000,
    diskBytes: native?.diskBytes ?? null,
    writtenBytes: native?.writtenBytes,
    footprint: native?.footprint,
    runnableMs: native?.runnableMs ?? null,
  };
}
