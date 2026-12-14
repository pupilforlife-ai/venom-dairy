import type { ProductionRound } from '../data/mockData';

type SppSourceRound = Pick<ProductionRound, 'milkLotId' | 'type' | 'cuttingType' | 'status' | 'sppRecordedWeight'>;

export function isAvailableSppSource(round: SppSourceRound, milkLotId: string, availableKg: number): boolean {
  // The round's packing/storage stage also describes its non-SPP portion.
  // It must not hide separately recorded SPP that is still available.
  return round.milkLotId === milkLotId &&
    (round.type === 'C/S' || round.type === 'D') &&
    round.cuttingType === 'SPP pieces' &&
    ['cut', 'frozen', 'chiller_storage', 'packed', 'handed_over'].includes(round.status) &&
    (round.sppRecordedWeight || 0) > 0 &&
    availableKg > 0.01;
}
