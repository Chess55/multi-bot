import inspector from 'node:inspector';

export interface HeapAllocationSite {
  label: string;
  mb: number;
}

/**
 * Sample live JS allocations for a few seconds and return the allocation
 * sites holding the most memory. Admin diagnostics only.
 */
export async function sampleLiveAllocations(
  durationMs = 10_000,
): Promise<{ durationMs: number; totalMb: number; top: HeapAllocationSite[] }> {
  const session = new inspector.Session();
  session.connect();
  const post = <T = any>(method: string, params?: any): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      session.post(method, params || {}, (err, result) => {
        if (err) reject(err);
        else resolve(result as T);
      });
    });

  try {
    await post('HeapProfiler.startSampling', {
      samplingInterval: 32_768,
      includeObjectsCollectedByMajorGC: false,
      includeObjectsCollectedByMinorGC: false,
    });
    await new Promise((resolve) => setTimeout(resolve, durationMs));
    const { profile } = await post<{ profile: any }>('HeapProfiler.stopSampling');

    const totals = new Map<string, number>();
    let total = 0;
    const walk = (node: any) => {
      if (!node) return;
      const size = Number(node.selfSize) || 0;
      if (size > 0) {
        const cf = node.callFrame || {};
        const rawUrl = String(cf.url || '');
        const url = rawUrl.replace(/^file:\/\//, '').replace(/^.*\/multi-bot\//, '');
        const label = `${cf.functionName || '(anonymous)'} @ ${url}:${(cf.lineNumber ?? 0) + 1}`;
        totals.set(label, (totals.get(label) || 0) + size);
        total += size;
      }
      for (const child of node.children || []) walk(child);
    };
    walk(profile?.head);

    const top = [...totals.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 30)
      .map(([label, bytes]) => ({
        label,
        mb: Math.round((bytes / 1048576) * 100) / 100,
      }));

    return { durationMs, totalMb: Math.round((total / 1048576) * 100) / 100, top };
  } finally {
    session.disconnect();
  }
}
