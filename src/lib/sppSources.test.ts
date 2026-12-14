import { describe, expect, it } from 'vitest';
import { isAvailableSppSource } from './sppSources';

const source = {
  milkLotId: 'milk-test', type: 'D', cuttingType: 'SPP pieces',
  status: 'packed', sppRecordedWeight: 52.05,
} as const;

describe('SPP source selection', () => {
  it.each(['cut', 'frozen', 'chiller_storage', 'packed', 'handed_over'] as const)(
    'retains 52.05 kg of unused SPP when the source round is %s', status => {
      expect(isAvailableSppSource({ ...source, status }, 'milk-test', 52.05)).toBe(true);
    },
  );

  it('uses the available SPP balance, not the original weight or paneer packing balance', () => {
    expect(isAvailableSppSource(source, 'milk-test', 4.5)).toBe(true);
    expect(isAvailableSppSource(source, 'milk-test', 0)).toBe(false);
    expect(isAvailableSppSource(source, 'milk-test', 0.01)).toBe(false);
  });

  it('does not offer another milk lot or unconfirmed SPP cutting', () => {
    expect(isAvailableSppSource(source, 'other-lot', 52.05)).toBe(false);
    expect(isAvailableSppSource({ ...source, sppRecordedWeight: undefined }, 'milk-test', 52.05)).toBe(false);
    expect(isAvailableSppSource({ ...source, cuttingType: '400g cubes' }, 'milk-test', 52.05)).toBe(false);
  });

  it.each(['scheduled', 'in_production', 'spp_pending', 'cancelled', 'spoiled', 'spoilage_pending'] as const)(
    'does not offer an unfinished or withdrawn round at %s', status => {
      expect(isAvailableSppSource({ ...source, status }, 'milk-test', 52.05)).toBe(false);
    },
  );
});
