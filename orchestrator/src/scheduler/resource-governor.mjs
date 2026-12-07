import os from 'node:os';
import { ArbiterError } from '../ledger/db.mjs';

/**
 * Host Resource Governor bounding parallel worker concurrency by available RAM, CPU cores, and hard caps.
 */
export class ResourceGovernor {
  constructor({
    minFreeRamMb = 1024,
    ramPerWorkerMb = 512,
    reserveCpuCores = 1,
    totalRamMbFn = null,
    freeRamMbFn = null,
    cpuCountFn = null,
  } = {}) {
    this.minFreeRamMb = Math.max(128, Number(minFreeRamMb) || 1024);
    this.ramPerWorkerMb = Math.max(64, Number(ramPerWorkerMb) || 512);
    this.reserveCpuCores = Math.max(0, Number(reserveCpuCores) || 0);
    this.totalRamMbFn = totalRamMbFn || (() => Math.floor(os.totalmem() / (1024 * 1024)));
    this.freeRamMbFn = freeRamMbFn || (() => Math.floor(os.freemem() / (1024 * 1024)));
    this.cpuCountFn = cpuCountFn || (() => (os.cpus() || []).length || 4);
  }

  computeAvailableSlots({ requestedMax = null } = {}) {
    const rawFree = Number(this.freeRamMbFn());
    const rawTotal = Number(this.totalRamMbFn());
    const rawCpus = Number(this.cpuCountFn());
    if (!Number.isFinite(rawFree) || rawFree < 0 || !Number.isFinite(rawCpus) || rawCpus < 1) {
      return { allowedSlots: 0, freeRamMb: 0, totalRamMb: 0, cpus: 0, byRam: 0, byCpu: 0, pressured: true };
    }
    const freeRamMb = Math.floor(rawFree);
    const totalRamMb = Number.isFinite(rawTotal) && rawTotal >= freeRamMb ? Math.floor(rawTotal) : freeRamMb;
    const cpus = Math.floor(rawCpus);

    const usableRamMb = Math.max(0, freeRamMb - this.minFreeRamMb);
    const byRam = Math.floor(usableRamMb / this.ramPerWorkerMb);
    const byCpu = Math.max(1, Math.floor(cpus - this.reserveCpuCores));
    // Fail-closed pressured (0 slots) if free RAM < 256MB.
    const rawSlots = freeRamMb < 256 ? 0 : Math.min(byRam, byCpu);
    const req = requestedMax !== null && requestedMax !== undefined ? Number(requestedMax) : null;
    const capped = req !== null && Number.isFinite(req) && req > 0 ? Math.min(rawSlots, Math.floor(req)) : rawSlots;

    return {
      allowedSlots: capped,
      freeRamMb,
      totalRamMb,
      cpus,
      byRam,
      byCpu,
      pressured: capped === 0,
    };
  }

  assertDispatchCapacity(activeCount = 0) {
    const status = this.computeAvailableSlots();
    if (activeCount >= status.allowedSlots) {
      throw new ArbiterError(
        'ERR_RESOURCE_PRESSURE',
        429,
        `Host resource limit reached (${activeCount}/${status.allowedSlots} slots; free RAM=${status.freeRamMb}MB).`,
        status
      );
    }
    return status;
  }
}
