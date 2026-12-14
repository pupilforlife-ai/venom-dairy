import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import CrumbingTab, { type CrumbingBatch } from './CrumbingTab';

const context = vi.hoisted(() => ({
  productionRounds: [{ id: 'source', milkLotId: 'milk-test', milkLotCode: 'TEST',
    shiftNumber: 1, roundNumber: 2, type: 'D', status: 'packed',
    cuttingType: 'SPP pieces', sppRecordedWeight: 52.05, remainingBalance: 13.673 }],
  milkLots: [], intermediateLots: [],
}));
vi.mock('../store/AppContext', () => ({ useApp: () => context }));
vi.mock('../components/Toast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
// Expose the real new-batch source dropdown in an SSR harness; no browser or writes.
vi.mock('../components/Modal', () => ({ Modal: ({ title, children }: any) =>
  title === 'Create New SPP Batch' ? <section>{children}</section> : null }));

const batch = (balanceWeightKg?: number): CrumbingBatch => ({
  id: 'crumbing-test', type: 'SPP', sourceBatchId: 'source', sourceBatchCode: 'TEST/S1/R2/D',
  batchCode: 'TEST-spp-001', status: 'scheduled', sourceWeightKg: 52.05,
  traysCrumbed: 0, traysFried: 0, traysRemaining: 0, traysPacked: 0,
  createdAt: '2026-12-14T07:00:00Z', balanceWeightKg,
});
const render = (batches: CrumbingBatch[] = []) => renderToStaticMarkup(
  <CrumbingTab crumbingBatches={batches} setCrumbingBatches={async () => { throw Error('Rendering must not write'); }} selectedMilkLotId="milk-test" />,
);

describe('SPP new-batch dropdown for a packed paneer source', () => {
  it('shows S1/R2 and its unused 52.05 kg without changing the round', () => {
    const before = JSON.stringify(context.productionRounds);
    expect(render()).toContain('TEST/S1/R2/D - 52.05 kg SPP available');
    expect(JSON.stringify(context.productionRounds)).toBe(before);
  });
  it('still hides sources reserved by an unfinished SPP batch or fully consumed', () => {
    expect(render([batch()])).not.toContain('<option value="source">');
    expect(render([batch(0)])).not.toContain('<option value="source">');
  });
  it('offers only the recorded SPP remainder for another batch', () => {
    const html = render([batch(4.5)]);
    expect(html).toContain('TEST/S1/R2/D - 4.50 kg SPP available');
    expect(html).not.toContain('52.05 kg SPP available');
  });
});
