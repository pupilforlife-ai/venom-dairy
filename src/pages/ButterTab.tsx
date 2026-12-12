import {useRef as useSaveOperationRef} from 'react';
import type {StateMutation} from '../lib/persistStateRecords';
import type {RecordEdit} from '../traceability/server/commit';
import { useRef, useState } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { Plus, Package, CheckCircle2 } from 'lucide-react';
import { useApp } from '../store/AppContext';
import { useToast } from '../components/Toast';
import { Modal } from '../components/Modal';
import { getButterBatchCode, getCreamBatchCode, getDateBatchCode, ProductionRound } from '../data/mockData';
import { parseAdditiveQuantity } from '../lib/additiveQuantity';
import { normalizeExternalCreamBalance } from '../lib/externalCreamBalance';
import { calculateYieldPercent } from '../lib/yieldCalculations';
import { calculateButterBlendRecipe } from '../lib/butterBlendRecipe';
import { getAllowedButterPackingSkus } from '../lib/butterPacking';
import { ButterPackingActions } from '../components/ButterPackingActions';
import { ButterPoolLossAction } from '../components/ButterPoolLossAction';
import { butterLossRecords, butterLossReasonLabels } from '../lib/butterLoss';
import { getPendingGheeButter, type ButterOutputRequest } from '../lib/lateButterReconciliation';
import { hasRecordedDirectButterOutput } from '../lib/gheeButterAllocation';

type ButterStatus = 
  | 'scheduled'
  | 'churning'
  | 'churned'
  | 'sent_to_ghee'
  | 'packed_as_pubb'
  | 'blending'
  | 'pubbb_pool'
  | 'psbbb_pool'
  | 'bb05_pool'
  | 'packed'
  | 'handed_over';

const butterStatusLabels: Record<ButterStatus, string> = {
  scheduled: 'Scheduled',
  churning: 'Churning',
  churned: 'Churned (Butter)',
  sent_to_ghee: 'Sent to Ghee',
  packed_as_pubb: 'Packed as PUBB',
  blending: 'Blending',
  pubbb_pool: 'PUBBB Pool',
  psbbb_pool: 'PSBBB Pool',
  bb05_pool: 'BB05 Pool',
  packed: 'Packed',
  handed_over: 'Handed Over',
};

const butterStatusColors: Record<ButterStatus, string> = {
  scheduled: 'bg-slate-400',
  churning: 'bg-blue-500',
  churned: 'bg-blue-600',
  sent_to_ghee: 'bg-orange-500',
  packed_as_pubb: 'bg-emerald-500',
  blending: 'bg-purple-500',
  pubbb_pool: 'bg-indigo-500',
  psbbb_pool: 'bg-pink-500',
  bb05_pool: 'bg-rose-500',
  packed: 'bg-emerald-600',
  handed_over: 'bg-emerald-700',
};

type ButterPoolView = {
  id: string;
  kind: 'direct' | 'blended';
  origin: 'internal' | 'external' | 'mixed';
  batchId: string;
  sourceLabel: string;
  poolSku: 'PUBB' | 'PUBBB' | 'PSBBB' | 'BB05';
  rounds: ProductionRound[];
  totalProduced: number;
  availableBalance: number;
};

const blendedButterStatuses = ['pubbb_pool', 'psbbb_pool', 'bb05_pool'];

export default function ButterTab({ selectedMilkLotId }: { selectedMilkLotId: string }) {
  const pendingSaveHandlers = useSaveOperationRef(new Set<string>());
  const blendAttempt=useRef<{signature:string;request:StateMutation}|null>(null);
  const butterPackAttempt=useRef<{signature:string;request:StateMutation}|null>(null);
  const { productionRounds, milkLots, creamLots, butterLotClosures, closeButterLot, updateProductionRound, addProductionRound, updateMilkLot, updateCreamLot, recordButterLoss, recordButterOutput, commitProductionRecords } = useApp();
  const { showToast } = useToast();
  const currentRole = typeof window === 'undefined' ? '' : window.localStorage.getItem('vejoy_user_role')?.toLowerCase() || '';
  const currentActor = typeof window === 'undefined' ? currentRole || 'User' : window.localStorage.getItem('vejoy_user_username') || currentRole || 'User';
  const canCloseButterLot = currentRole === 'owner' || currentRole === 'admin';

  const [showNewRoundModal, setShowNewRoundModal] = useState(false);
  const [showOutputModal, setShowOutputModal] = useState(false);
  const [recordingOutput, setRecordingOutput] = useState(false);
  const outputAttempt = useRef<ButterOutputRequest | null>(null);
  const savingOutput = useRef(false);
  const [showBlendingModal, setShowBlendingModal] = useState(false);
  const [showPackingModal, setShowPackingModal] = useState(false);
  const [selectedRound, setSelectedRound] = useState<string | null>(null);
  const [selectedPoolId, setSelectedPoolId] = useState<string | null>(null);
  const [selectedButterSourceLotKey, setSelectedButterSourceLotKey] = useState<string | null>(null);
  const [butterLotToCloseKey, setButterLotToCloseKey] = useState<string | null>(null);
  const [confirmButterLotClosure, setConfirmButterLotClosure] = useState(false);
  const [activeSection, setActiveSection] = useState<'cream' | 'blending' | 'packing'>('cream');
  const [creamSourceTab, setCreamSourceTab] = useState<'internal' | 'external'>('internal');
  const [blendingSourceTab, setBlendingSourceTab] = useState<'internal' | 'external'>('internal');
  const [packingSourceTab, setPackingSourceTab] = useState<'internal' | 'external'>('internal');

  // Forms
  const [newRound, setNewRound] = useState({
    roundDate: new Date().toISOString().slice(0, 10),
    milkLotId: '',
    roundNumber: 1,
    creamSource: 'internal' as 'internal' | 'external',
    creamLotId: '',
    inputQuantity: '',
    team: '',
  });

  const [outputForm, setOutputForm] = useState({
    butterOutput: 0,
    buttermilkOutput: 0,
  });

  const [blendingForm, setBlendingForm] = useState({
    internalButterPoolId: '',
    externalButterPoolId: '',
    internalButterQuantity: 0,
    externalButterQuantity: 0,
    isSalted: false,
  });

  const [packingForm, setPackingForm] = useState({
    sku: '',
    quantity: 0,
    unit: 'balls' as 'balls' | 'bricks',
  });
  const inputCreamQuantity = parseAdditiveQuantity(newRound.inputQuantity);
  const blendRecipe = calculateButterBlendRecipe(
    blendingForm.internalButterQuantity + blendingForm.externalButterQuantity,
    blendingForm.isSalted,
  );

  // Internal butter follows the selected milk lot. Purchased-cream butter is
  // standalone and remains visible regardless of which milk lot is selected.
  const butterRounds = productionRounds.filter(r =>
    r.type === 'Butter'
    && (r.creamSource === 'external' || r.milkLotId === selectedMilkLotId),
  );
  const churningRounds = butterRounds.filter(round => !round.blendedPoolId);
  const visibleChurningRounds = churningRounds.filter(round => round.creamSource === creamSourceTab);
  const getButterSourceLotKey = (round: ProductionRound) => round.creamSource === 'external'
    ? `external:${round.creamLotId || round.sourceBatchCode || round.id}`
    : `internal:${round.milkLotId || round.milkLotCode || round.id}`;
  const selectedSourceLotRounds = selectedButterSourceLotKey
    ? visibleChurningRounds.filter(round => getButterSourceLotKey(round) === selectedButterSourceLotKey)
    : [];
  const getRoundDate = (round: typeof butterRounds[number]) => round.roundDate || round.startTime.slice(0, 10);
  const formatRoundDate = (date: string) => new Date(`${date}T00:00:00`).toLocaleDateString();
  const groupedByDate = selectedSourceLotRounds.reduce((acc, round) => {
    const date = getRoundDate(round);
    if (!acc[date]) acc[date] = [];
    acc[date].push(round);
    return acc;
  }, {} as Record<string, typeof butterRounds>);
  const lotYieldTotals = Array.from(visibleChurningRounds.reduce((totals, round) => {
    const lotKey = getButterSourceLotKey(round);
    const current = totals.get(lotKey) || {
      lotKey,
      sourceType: round.creamSource === 'external' ? 'external' as const : 'internal' as const,
      sourceLotId: round.creamSource === 'external'
        ? round.creamLotId || round.sourceBatchCode || round.id
        : round.milkLotId || round.milkLotCode || round.id,
      lotLabel: round.creamSource === 'external'
        ? round.sourceBatchCode || round.creamLotId || 'Unknown cream lot'
        : round.milkLotCode || round.milkLotId || 'Unknown milk lot',
      rounds: [] as ProductionRound[],
      creamInputKg: 0,
      butterOutputKg: 0,
      buttermilkOutputKg: 0,
    };
    current.rounds.push(round);
    current.creamInputKg += Math.max(0, round.actualInput ?? round.plannedInput ?? 0);
    current.butterOutputKg += Math.max(0, round.butterOutput || 0);
    current.buttermilkOutputKg += Math.max(0, round.buttermilkOutput || 0);
    totals.set(lotKey, current);
    return totals;
  }, new Map<string, { lotKey: string; sourceType: 'internal' | 'external'; sourceLotId: string; lotLabel: string; rounds: ProductionRound[]; creamInputKg: number; butterOutputKg: number; buttermilkOutputKg: number }>() ).values());

  // Get available cream pools (internal cream from milk lots)
  const internalCreamPools = milkLots.filter(lot =>
    lot.id === selectedMilkLotId &&
    lot.creamPool
  );

  const externalCreamLots = [
    ...creamLots,
    ...milkLots.flatMap(lot => lot.creamLots || []),
  ].map(creamLot => normalizeExternalCreamBalance(creamLot, productionRounds));

  // Butter is reconciled at pool level. The cream → butter table remains the
  // audit trail for individual churning rounds, but blending and packing only
  // consume aggregated pools for a milk lot / purchased-cream lot.
  const directPoolMap = new Map<string, ProductionRound[]>();
  butterRounds
    .filter(hasRecordedDirectButterOutput)
    .forEach(round => {
      const sourceKey = round.creamSource === 'internal'
        ? `direct:internal:${round.milkLotId}`
        : `direct:external:${round.sourceBatchCode || round.creamLotId || round.id}`;
      directPoolMap.set(sourceKey, [...(directPoolMap.get(sourceKey) || []), round]);
    });

  const directButterPools: ButterPoolView[] = Array.from(directPoolMap.entries()).map(([id, rounds]) => {
    const first = rounds[0];
    const isInternal = first.creamSource === 'internal';
    const milkLot = milkLots.find(lot => lot.id === first.milkLotId);
    const sourceLabel = isInternal
      ? (milkLot?.creamPool?.batchId || getCreamBatchCode(first.milkLotCode))
      : (first.sourceBatchCode || first.creamLotId || 'Purchased cream');
    return {
      id,
      kind: 'direct',
      origin: isInternal ? 'internal' : 'external',
      batchId: isInternal
        ? (milkLot?.butterPool?.batchId || getButterBatchCode(first.milkLotCode))
        : `BUT-${(first.sourceBatchCode || first.creamLotId || 'EXTERNAL').replace(/^BUT-/, '')}`,
      sourceLabel,
      poolSku: 'PUBB',
      rounds,
      totalProduced: rounds.reduce((sum, round) => sum + (round.butterOutput || 0), 0),
      availableBalance: Math.max(0, rounds.reduce((sum, round) => sum + Math.max(0, round.remainingBalance ?? round.butterOutput ?? 0), 0)
        - (isInternal ? getPendingGheeButter(productionRounds, `milk:${first.milkLotId}`) : 0)),
    };
  });

  const blendedPoolMap = new Map<string, ProductionRound[]>();
  butterRounds
    .filter(round => blendedButterStatuses.includes(round.status) && (round.remainingBalance || 0) > 0)
    .forEach(round => {
      const poolId = round.blendedPoolId || `blended:${round.id}`;
      blendedPoolMap.set(poolId, [...(blendedPoolMap.get(poolId) || []), round]);
    });

  const blendedButterPools: ButterPoolView[] = Array.from(blendedPoolMap.entries()).map(([id, rounds]) => {
    const first = rounds[0];
    const hasInternal = rounds.some(round => (round.blendingInternalButterQuantity || 0) > 0);
    const hasExternal = rounds.some(round => (round.blendingExternalButterQuantity || 0) > 0);
    const poolSku = first.pool || (first.status === 'psbbb_pool' ? 'PSBBB' : first.status === 'bb05_pool' ? 'BB05' : 'PUBBB');
    return {
      id,
      kind: 'blended',
      origin: hasInternal && hasExternal ? 'mixed' : hasInternal ? 'internal' : 'external',
      batchId: first.batchCode || `${poolSku}-${getRoundDate(first)}`,
      sourceLabel: first.sourceBatchCode || 'Butter blend',
      poolSku,
      rounds,
      totalProduced: rounds.reduce((sum, round) => sum + (round.outputWeight || round.blendingInput || round.butterOutput || 0), 0),
      availableBalance: rounds.reduce((sum, round) => sum + Math.max(0, round.remainingBalance || 0), 0),
    };
  });

  const availableDirectPools = directButterPools.filter(pool => pool.availableBalance > 0);
  const availableBlendedPools = blendedButterPools.filter(pool => pool.availableBalance > 0);
  const sourceLotSummaries = lotYieldTotals.map(lot => {
    const representative = lot.rounds[0];
    const directPoolId = lot.sourceType === 'internal'
      ? `direct:internal:${representative.milkLotId}`
      : `direct:external:${representative.sourceBatchCode || representative.creamLotId || representative.id}`;
    const directPool = directButterPools.find(pool => pool.id === directPoolId);
    const directBatchId = directPool?.batchId || lot.lotLabel;
    const linkedBlendRounds = butterRounds.filter(round => {
      if (!round.blendedPoolId) return false;
      const linkedPoolId = lot.sourceType === 'internal'
        ? round.blendingInternalButterPoolId
        : round.blendingExternalButterPoolId;
      if (linkedPoolId) return linkedPoolId === directPoolId;
      return (round.sourceBatchCode || '').split(' + ').includes(directBatchId);
    });
    const pubbbButterKg = linkedBlendRounds.filter(round => round.pool === 'PUBBB')
      .reduce((sum, round) => sum + (lot.sourceType === 'internal'
        ? round.blendingInternalButterQuantity || 0
        : round.blendingExternalButterQuantity || 0), 0);
    const psbbbButterKg = linkedBlendRounds.filter(round => round.pool === 'PSBBB')
      .reduce((sum, round) => sum + (lot.sourceType === 'internal'
        ? round.blendingInternalButterQuantity || 0
        : round.blendingExternalButterQuantity || 0), 0);
    const packedSkus = Array.from(new Set(linkedBlendRounds.flatMap(round =>
      (round.packedSkus || []).map(pack => `${pack.sku}: ${pack.cases} cases${pack.loose ? ` + ${pack.loose} loose` : ''}`),
    )));
    const closureId = `${lot.sourceType}:${lot.sourceLotId}`;
    return {
      ...lot,
      directPoolId,
      directBatchId,
      pubbbButterKg,
      psbbbButterKg,
      packedSkus,
      closure: butterLotClosures.find(closure => closure.id === closureId),
    };
  });
  const selectedSourceLotSummary = sourceLotSummaries.find(lot => lot.lotKey === selectedButterSourceLotKey);
  const butterLotToClose = sourceLotSummaries.find(lot => lot.lotKey === butterLotToCloseKey);
  const visibleBlendingPools = (blendingSourceTab === 'internal'
    ? availableDirectPools.filter(pool => pool.origin === 'internal')
    : availableDirectPools.filter(pool => pool.origin === 'external'));
  const visiblePackingPools = [...availableDirectPools, ...availableBlendedPools].filter(pool =>
    packingSourceTab === 'internal' ? pool.origin === 'internal' || pool.origin === 'mixed' : pool.origin === 'external' || pool.origin === 'mixed',
  );
  const visibleButterLosses = butterLossRecords(butterRounds).filter(loss => {
    const sources = butterRounds.filter(round => loss.allocations.some(allocation => allocation.roundId === round.id));
    const internal = sources.some(round => (round.blendingInternalButterQuantity || 0) > 0);
    const external = sources.some(round => (round.blendingExternalButterQuantity || 0) > 0);
    return packingSourceTab === 'internal' ? internal : external || !internal;
  });

  // Handlers
  const openNewButterRound = (source: 'internal' | 'external' = creamSourceTab, creamLotId = '') => {
    setCreamSourceTab(source);
    setNewRound(current => ({
      ...current,
      creamSource: source,
      milkLotId: source === 'external' ? '' : current.milkLotId,
      creamLotId: creamLotId || (source === 'internal' ? current.milkLotId : ''),
    }));
    setShowNewRoundModal(true);
  };

  const handleCreateRound = async () => {
    if (pendingSaveHandlers.current.has('handleCreateRound')) return;
    pendingSaveHandlers.current.add('handleCreateRound');
    try {
    if (!newRound.roundDate || (newRound.creamSource === 'internal' && !newRound.milkLotId) || !newRound.creamLotId || inputCreamQuantity === null || inputCreamQuantity <= 0) {
      showToast('error', 'Please fill all required fields');
      return;
    }
    const sourceMilkLot = newRound.creamSource === 'internal'
      ? milkLots.find(milkLot => milkLot.id === newRound.milkLotId)
      : undefined;
    if (newRound.creamSource === 'internal' && !sourceMilkLot) {
      showToast('error', 'Milk lot not found');
      return;
    }
    const sourceLotId = newRound.creamSource === 'external' ? newRound.creamLotId : sourceMilkLot!.id;
    const closureId = `${newRound.creamSource}:${sourceLotId}`;
    if (butterLotClosures.some(closure => closure.id === closureId)) {
      showToast('error', 'This butter source lot is closed and cannot receive more churning entries. Ask an owner/admin to review it.');
      return;
    }
    // Record the measured input even when it exceeds the current estimate.
    // The round becomes the audit record and any mismatch remains visible as
    // an overdraw instead of preventing staff from logging production.
    if (newRound.creamSource === 'internal') {
      const milkLot = milkLots.find(m => m.id === newRound.creamLotId);
      if (!milkLot?.creamPool) {
        console.warn('Milk lot or cream pool not found:', { milkLotId: newRound.creamLotId, milkLot });
      }
    } else {
      const creamLot = externalCreamLots.find(cream => cream.id === newRound.creamLotId);
      if (!creamLot) {
        showToast('error', 'Select a valid purchased cream lot');
        return;
      }
      if (creamLots.some(cream => cream.id === creamLot.id)) {
        await updateCreamLot(creamLot.id, {
          consumed: creamLot.consumed + inputCreamQuantity,
          remaining: creamLot.remaining - inputCreamQuantity,
        });
      }
    }

    const externalCreamLot = newRound.creamSource === 'external'
      ? externalCreamLots.find(cream => cream.id === newRound.creamLotId)
      : undefined;
    const recordedCreamBalance = newRound.creamSource === 'external'
      ? externalCreamLot?.remaining
      : sourceMilkLot?.creamPool?.availableBalance;
    const creamOverdrawKg = recordedCreamBalance === undefined
      ? 0
      : Math.max(0, inputCreamQuantity - recordedCreamBalance);
    const sourceCream = newRound.creamSource === 'internal'
      ? getCreamBatchCode(sourceMilkLot!.lotCode)
      : externalCreamLot?.lotCode || newRound.creamLotId;
    const roundNumber = butterRounds
      .filter(round => getRoundDate(round) === newRound.roundDate && (
        newRound.creamSource === 'internal'
          ? round.creamSource !== 'external' && round.milkLotId === sourceMilkLot?.id
          : round.creamSource === 'external' && round.creamLotId === externalCreamLot?.id
      ))
      .reduce((max, round) => Math.max(max, round.roundNumber), 0) + 1;
    const batchCode = newRound.creamSource === 'internal'
      ? getDateBatchCode('BUT', newRound.roundDate)
      : `BUT-${sourceCream}`;
    const dateRoundId = `butter-${newRound.roundDate}-${newRound.creamSource === 'internal' ? sourceMilkLot!.id : externalCreamLot?.id || 'external'}`;
    await addProductionRound({
      // Empty milk-lot fields are intentional for purchased cream: its source
      // genealogy is the standalone cream lot recorded below.
      milkLotId: sourceMilkLot?.id || '',
      milkLotCode: sourceMilkLot?.lotCode || '',
      roundDate: newRound.roundDate,
      shiftId: dateRoundId,
      shiftNumber: 0,
      roundNumber,
      type: 'Butter',
      status: 'scheduled',
      team: newRound.team ? newRound.team.split(',').map(t => t.trim()).filter(Boolean) : [],
      plannedInput: inputCreamQuantity,
      actualInput: inputCreamQuantity,
      outputWeight: 0,
      startTime: new Date(`${newRound.roundDate}T12:00:00`).toISOString(),
      locked: false,
      batchCode,
      sourceBatchCode: sourceCream,
      creamSource: newRound.creamSource,
      creamLotId: newRound.creamLotId,
      creamOverdrawKg,
    });
    
    const creamMessage = newRound.creamSource === 'internal' 
      ? ` (cream pool: -${inputCreamQuantity} kg)`
      : '';
    showToast(creamOverdrawKg > 0 ? 'info' : 'success', creamOverdrawKg > 0
      ? `Butter round recorded. Input is ${creamOverdrawKg.toFixed(2)} kg above the recorded cream balance; flagged for review.`
      : `Butter round created: ${batchCode}/R${roundNumber}${creamMessage}`);
    setShowNewRoundModal(false);
    setNewRound({ roundDate: new Date().toISOString().slice(0, 10), milkLotId: '', roundNumber: 1, creamSource: 'internal', creamLotId: '', inputQuantity: '', team: '' });

    } catch (error) { showToast('error', error instanceof Error ? error.message : 'Save was not confirmed. Keep the form open and retry.'); } finally { pendingSaveHandlers.current.delete('handleCreateRound'); }
  };

  const handleStatusChange = async (roundId: string, newStatus: ButterStatus) => {
    if (pendingSaveHandlers.current.has('handleStatusChange')) return;
    pendingSaveHandlers.current.add('handleStatusChange');
    try {
    await updateProductionRound(roundId, { status: newStatus });
    showToast('success', `Status: ${butterStatusLabels[newStatus]}`);

    } catch (error) { showToast('error', error instanceof Error ? error.message : 'Save was not confirmed. Keep the form open and retry.'); } finally { pendingSaveHandlers.current.delete('handleStatusChange'); }
  };

  const handleRecordOutput = async () => {
    if (pendingSaveHandlers.current.has('handleRecordOutput')) return;
    pendingSaveHandlers.current.add('handleRecordOutput');
    try {
    if (savingOutput.current || !selectedRound) return;
    if (!Number.isFinite(outputForm.butterOutput) || outputForm.butterOutput <= 0 || !Number.isFinite(outputForm.buttermilkOutput) || outputForm.buttermilkOutput < 0) {
      showToast('error', 'Please enter valid output quantities'); return;
    }
    try {
      if (outputAttempt.current?.roundId !== selectedRound) outputAttempt.current = null;
      const request = outputAttempt.current || { operationId: uuidv4(), roundId: selectedRound, ...outputForm };
      if (request.butterOutput !== outputForm.butterOutput || request.buttermilkOutput !== outputForm.buttermilkOutput) {
        showToast('error', 'Retry the same quantities first so an uncertain save cannot be recorded twice.'); return;
      }
      outputAttempt.current = request; savingOutput.current = true; setRecordingOutput(true);
      const matchedKg = await recordButterOutput(request);
      showToast('success', `Butter output confirmed${matchedKg > 0 ? ` · ${matchedKg.toFixed(2)} kg matched to earlier ghee inputs` : ''}`);
      outputAttempt.current = null; setShowOutputModal(false); setOutputForm({ butterOutput: 0, buttermilkOutput: 0 });
    } catch (error) { showToast('error', error instanceof Error ? error.message : 'Butter output was not confirmed'); }
    finally { savingOutput.current = false; setRecordingOutput(false); }

    } catch (error) { showToast('error', error instanceof Error ? error.message : 'Save was not confirmed. Keep the form open and retry.'); } finally { pendingSaveHandlers.current.delete('handleRecordOutput'); }
  };

  const openBlending = (pool: ButterPoolView) => {
    setSelectedPoolId(pool.id);
    setBlendingForm({
      internalButterPoolId: pool.origin === 'internal' ? pool.id : '',
      externalButterPoolId: pool.origin === 'external' ? pool.id : '',
      internalButterQuantity: pool.origin === 'internal' ? pool.availableBalance : 0,
      externalButterQuantity: pool.origin === 'external' ? pool.availableBalance : 0,
      isSalted: false,
    });
    setShowBlendingModal(true);
  };

  const handleBlending = async () => {
    if (pendingSaveHandlers.current.has('handleBlending')) return;
    pendingSaveHandlers.current.add('handleBlending');
    try {
    const internalQuantity = blendingForm.internalButterQuantity || 0;
    const externalQuantity = blendingForm.externalButterQuantity || 0;
    const totalButter = internalQuantity + externalQuantity;
    if (totalButter <= 0) {
      showToast('error', 'Select an internal or external butter pool and enter its quantity');
      return;
    }
    const signature=JSON.stringify({internal:blendingForm.internalButterPoolId,external:blendingForm.externalButterPoolId,internalQuantity,externalQuantity,salted:blendingForm.isSalted});
    if(blendAttempt.current&&blendAttempt.current.signature!==signature)throw Error('Retry the earlier blend quantities first so an uncertain save cannot consume butter twice.');
    const recipe = calculateButterBlendRecipe(totalButter, blendingForm.isSalted);
    const poolStatus = blendingForm.isSalted ? 'psbbb_pool' : 'pubbb_pool';
    let request=blendAttempt.current?.request;
    if(!request){
    const internalPool = internalQuantity > 0 ? availableDirectPools.find(pool => pool.id === blendingForm.internalButterPoolId && pool.origin === 'internal') : undefined;
    const externalPool = externalQuantity > 0 ? availableDirectPools.find(pool => pool.id === blendingForm.externalButterPoolId && pool.origin === 'external') : undefined;
    if (internalQuantity > 0 && !internalPool) {
      showToast('error', 'Select a valid internal butter pool');
      return;
    }
    if (externalQuantity > 0 && !externalPool) {
      showToast('error', 'Select a valid external butter pool');
      return;
    }
    if (internalPool && internalQuantity > internalPool.availableBalance + 0.0001) {
      showToast('error', `Only ${internalPool.availableBalance.toFixed(2)} kg remains in the selected internal butter pool`);
      return;
    }
    if (externalPool && externalQuantity > externalPool.availableBalance + 0.0001) {
      showToast('error', `Only ${externalPool.availableBalance.toFixed(2)} kg remains in the selected external butter pool`);
      return;
    }


    const roundEdits:RecordEdit[]=[],milkEdits:RecordEdit[]=[];
    const consumePool = (pool: ButterPoolView | undefined, quantity: number) => {
      if (!pool || quantity <= 0) return;
      let remainingToConsume = quantity;
      for (const round of pool.rounds) {
        if (remainingToConsume <= 0) continue;
        const available = Math.max(0, round.remainingBalance ?? round.butterOutput ?? 0);
        const consumed = Math.min(available, remainingToConsume);
        if (consumed <= 0) continue;
        const nextRemaining = Math.max(0, available - consumed);
        roundEdits.push({id:round.id,before:round,after:{...round,
          destination: 'blending',
          status: nextRemaining > 0 ? round.status : 'blending',
          remainingBalance: nextRemaining,
        }});
        remainingToConsume -= consumed;
      }
    };
    consumePool(internalPool, internalQuantity);
    consumePool(externalPool, externalQuantity);

    const internalSource = internalPool?.rounds[0];
    const externalSource = externalPool?.rounds[0];
    const sourceRound = internalSource || externalSource;
    if (!sourceRound) return;
    const blendDate = new Date().toISOString().slice(0, 10);
    const blendPoolId = `blended:${poolStatus}:${Date.now()}`;
    const blendRoundNumber = butterRounds
      .filter(round => getRoundDate(round) === blendDate)
      .reduce((max, round) => Math.max(max, round.roundNumber), 0) + 1;
    const blendRound:ProductionRound={id:`pr-${uuidv4()}`,
      milkLotId: sourceRound.milkLotId,
      milkLotCode: sourceRound.milkLotCode,
      roundDate: blendDate,
      shiftId: `butter-pool-${blendPoolId}`,
      shiftNumber: 0,
      roundNumber: blendRoundNumber,
      type: 'Butter',
      status: poolStatus,
      team: [],
      plannedInput: totalButter,
      actualInput: totalButter,
      outputWeight: recipe.outputKg,
      startTime: new Date().toISOString(),
      locked: false,
      batchCode: getDateBatchCode(blendingForm.isSalted ? 'PSBBB' : 'PUBBB', blendDate),
      sourceBatchCode: [internalPool?.batchId, externalPool?.batchId].filter(Boolean).join(' + '),
      creamSource: internalPool && externalPool ? undefined : internalPool ? 'internal' : 'external',
      butterOutput: totalButter,
      remainingBalance: recipe.outputKg,
      replacerQuantity: recipe.replacerKg,
      blendRecipeFullRounds: recipe.fullRounds,
      blendPartialButterKg: recipe.partialButterKg,
      blendingInput: totalButter,
      blendingInternalButterPoolId: internalPool?.id,
      blendingExternalButterPoolId: externalPool?.id,
      blendingInternalButterQuantity: internalQuantity || undefined,
      blendingExternalButterQuantity: externalQuantity || undefined,
      saltQuantity: blendingForm.isSalted ? recipe.saltKg : undefined,
      isSalted: blendingForm.isSalted,
      pool: blendingForm.isSalted ? 'PSBBB' : 'PUBBB',
      blendedPoolId: blendPoolId,
      destination: 'blending',
    };
    roundEdits.push({id:blendRound.id,before:null,after:blendRound});

    if (internalSource) {
      const milkLot = milkLots.find(lot => lot.id === internalSource.milkLotId);
      if (milkLot?.butterPool) {
        milkEdits.push({id:milkLot.id,before:milkLot,after:{...milkLot,
          butterPool: {
            ...milkLot.butterPool,
            usedInBlending: (milkLot.butterPool.usedInBlending || 0) + internalQuantity,
            availableBalance: Math.max(0, milkLot.butterPool.availableBalance - internalQuantity),
          },
        }});
      }
    }
    request={id:uuidv4(),groups:[{key:'vejoy_productionRounds',records:roundEdits},...(milkEdits.length?[{key:'vejoy_milkLots',records:milkEdits}]:[])]};
    }
    blendAttempt.current={signature,request};
    try{await commitProductionRecords(request);}catch(error){if(!(error as {uncertain?:boolean}).uncertain)blendAttempt.current=null;throw error;}
    blendAttempt.current=null;

    const sourceSummary = [
      internalQuantity > 0 ? `${internalQuantity.toFixed(2)} kg internal butter` : '',
      externalQuantity > 0 ? `${externalQuantity.toFixed(2)} kg external butter` : '',
    ].filter(Boolean).join(' + ');
    const saltSummary = blendingForm.isSalted ? ` + ${(recipe.saltKg * 1000).toFixed(0)} g salt` : '';
    showToast('success', `Blended ${sourceSummary}${saltSummary} · ${poolStatus === 'psbbb_pool' ? 'PSBBB' : 'PUBBB'} pool created`);
    setShowBlendingModal(false);
    setSelectedPoolId(null);
    setBlendingForm({ internalButterPoolId: '', externalButterPoolId: '', internalButterQuantity: 0, externalButterQuantity: 0, isSalted: false });

    } catch (error) { showToast('error', error instanceof Error ? error.message : 'Save was not confirmed. Keep the form open and retry.'); } finally { pendingSaveHandlers.current.delete('handleBlending'); }
  };

  const handleCloseButterLot = async () => {
    if (pendingSaveHandlers.current.has('handleCloseButterLot')) return;
    pendingSaveHandlers.current.add('handleCloseButterLot');
    try {
    if (!canCloseButterLot) {
      showToast('error', 'Only an owner or admin can close a butter lot');
      return;
    }
    if (!confirmButterLotClosure || !butterLotToClose) {
      showToast('error', 'Review the lot details and confirm closure first');
      return;
    }
    if (butterLotToClose.closure) {
      showToast('error', 'This butter lot is already closed');
      return;
    }
    await closeButterLot({
      sourceType: butterLotToClose.sourceType,
      sourceLotId: butterLotToClose.sourceLotId,
      sourceLotCode: butterLotToClose.lotLabel,
      closedAt: new Date().toISOString(),
      closedBy: currentActor,
      reviewedCreamInputKg: butterLotToClose.creamInputKg,
      reviewedButterOutputKg: butterLotToClose.butterOutputKg,
      reviewedButtermilkOutputKg: butterLotToClose.buttermilkOutputKg,
    });
    showToast('success', `${butterLotToClose.lotLabel} butter lot closed. Remaining butter pools are still available for blending and packing.`);
    setButterLotToCloseKey(null);
    setConfirmButterLotClosure(false);
    setSelectedButterSourceLotKey(null);

    } catch (error) { showToast('error', error instanceof Error ? error.message : 'Save was not confirmed. Keep the form open and retry.'); } finally { pendingSaveHandlers.current.delete('handleCloseButterLot'); }
  };

  const openPacking = (pool: ButterPoolView, sku: 'PUBB' | 'PUBBB' | 'PSBBB' | 'BB05') => {
    setSelectedPoolId(pool.id);
    setPackingForm({ sku, quantity: 0, unit: sku === 'BB05' ? 'bricks' : 'balls' });
    setShowPackingModal(true);
  };

  const handlePack = async () => {
    if (pendingSaveHandlers.current.has('handlePack')) return;
    pendingSaveHandlers.current.add('handlePack');
    try {
    if (!selectedPoolId || packingForm.quantity <= 0) {
      showToast('error', 'Please enter valid quantity');
      return;
    }

    const signature=JSON.stringify({pool:selectedPoolId,...packingForm});
    if(butterPackAttempt.current&&butterPackAttempt.current.signature!==signature)throw Error('Retry the earlier packing quantities first so an uncertain save cannot be duplicated.');
    const summaryUnitsPerCase=packingForm.sku==='BB05'?30:36;
    let cases=Math.floor(packingForm.quantity/summaryUnitsPerCase),looseUnits=packingForm.quantity%summaryUnitsPerCase;
    let request=butterPackAttempt.current?.request;
    if(!request){
    const pool = [...availableDirectPools, ...availableBlendedPools].find(candidate => candidate.id === selectedPoolId);
    if (!pool) return;
    const directButterOutput = pool.kind === 'direct';
    if (!getAllowedButterPackingSkus(pool.kind, pool.poolSku).some(sku => sku === packingForm.sku)) {
      showToast('error', directButterOutput ? 'Direct butter output can only be packed into PUBB' : 'Select a packing format allowed for this butter pool');
      return;
    }
    if (pool.availableBalance <= 0) {
      showToast('error', 'This butter pool has no remaining balance to pack');
      return;
    }

    // Calculate weight based on SKU
    let weightPerUnit = 0;
    let unitsPerPacket = 0;
    let packetsPerCase = 0;

    if (packingForm.sku === 'PUBB' || packingForm.sku === 'PUBBB' || packingForm.sku === 'PSBBB') {
      weightPerUnit = 0.5; // 500g per ball
      unitsPerPacket = 12;
      packetsPerCase = 3;
    } else if (packingForm.sku === 'BB05') {
      weightPerUnit = 0.5; // 500g per brick
      unitsPerPacket = 1; // bricks are not packeted
      packetsPerCase = 30;
    }

    const totalWeight = packingForm.quantity * weightPerUnit;
    if (totalWeight > pool.availableBalance + 0.0001) {
      showToast('error', `Only ${pool.availableBalance.toFixed(2)} kg remains available to pack from this pool`);
      return;
    }
    const unitsPerCase = unitsPerPacket * packetsPerCase;
    cases = Math.floor(packingForm.quantity / unitsPerCase);
    // Store every unit outside a full case. The previous `% unitsPerPacket`
    // calculation silently discarded complete loose packets (for example,
    // 24 butter balls became 0 cases + 0 loose).
    looseUnits = packingForm.quantity - (cases * unitsPerCase);

    const packingDelta = totalWeight;
    let remainingToPack = packingDelta;
    const roundEdits:RecordEdit[]=[],milkEdits:RecordEdit[]=[];
    for (const [index, round] of pool.rounds.entries()) {
      if (remainingToPack <= 0) continue;
      const available = Math.max(0, round.remainingBalance ?? round.butterOutput ?? 0);
      const consumed = Math.min(available, remainingToPack);
      if (consumed <= 0) continue;
      const nextRemaining = Math.max(0, available - consumed);
      const isBlendedRound = pool.kind === 'blended';
      const isRepresentative = index === 0;
      roundEdits.push({id:round.id,before:round,after:{...round,
        ...(isRepresentative ? {
          packedSkus: [...(round.packedSkus || []), { sku: packingForm.sku, cases, loose: looseUnits }],
          packedButterWeight: (round.packedButterWeight || 0) + packingDelta,
        } : {}),
        remainingBalance: nextRemaining,
        status: nextRemaining > 0 ? (isBlendedRound ? round.status : 'packed_as_pubb') : 'packed',
      }});
      remainingToPack -= consumed;
    }

    const internalSource = pool.origin === 'internal' ? pool.rounds[0] : undefined;
    const milkLot = internalSource ? milkLots.find(lot => lot.id === internalSource.milkLotId) : undefined;
    if (directButterOutput && milkLot?.butterPool) {
      milkEdits.push({id:milkLot.id,before:milkLot,after:{...milkLot,
        butterPool: {
          ...milkLot.butterPool,
          packedAsPubb: Math.max(0, milkLot.butterPool.packedAsPubb + packingDelta),
          availableBalance: Math.max(0, milkLot.butterPool.availableBalance - packingDelta),
        },
      }});
    }
    request={id:uuidv4(),groups:[{key:'vejoy_productionRounds',records:roundEdits},...(milkEdits.length?[{key:'vejoy_milkLots',records:milkEdits}]:[])]};
    }
    butterPackAttempt.current={signature,request};
    try{await commitProductionRecords(request);}catch(error){if(!(error as {uncertain?:boolean}).uncertain)butterPackAttempt.current=null;throw error;}
    butterPackAttempt.current=null;

    showToast('success', `Packed: ${cases} cases + ${looseUnits} loose ${packingForm.unit}`);
    setShowPackingModal(false);
    setSelectedPoolId(null);
    setPackingForm({ sku: '', quantity: 0, unit: 'balls' });

    } catch (error) { showToast('error', error instanceof Error ? error.message : 'Save was not confirmed. Keep the form open and retry.'); } finally { pendingSaveHandlers.current.delete('handlePack'); }
  };

  const getActionButtons = (round: any) => {
    const buttons = [];

    if (hasRecordedDirectButterOutput(round) && ['scheduled', 'churning'].includes(round.status)) {
      return [<span key="output_saved" className="rounded bg-amber-50 px-2 py-1 text-xs font-semibold text-amber-900">Output recorded · {round.butterOutput.toFixed(2)} kg</span>];
    }

    if (round.status === 'scheduled') {
      buttons.push(
        <button
          key="churn"
          onClick={async () => { try { await handleStatusChange(round.id, 'churning'); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }}
          className="px-3 py-1.5 bg-blue-500 text-white rounded text-xs font-medium hover:bg-blue-600"
        >
          Start Churning
        </button>
      );
    } else if (round.status === 'churning') {
      buttons.push(
        <button
          key="record_output"
          onClick={() => {
            setSelectedRound(round.id);
            setShowOutputModal(true);
          }}
          className="px-3 py-1.5 bg-blue-600 text-white rounded text-xs font-medium hover:bg-blue-700"
        >
          Record Output
        </button>
      );
    } else if (round.status === 'packed') {
      buttons.push(
        <button
          key="handover"
          onClick={async () => { try { await handleStatusChange(round.id, 'handed_over'); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }}
          className="flex items-center gap-1 px-3 py-1.5 bg-emerald-700 text-white rounded text-xs font-medium hover:bg-emerald-800"
        >
          <CheckCircle2 className="w-3 h-3" /> Hand Over
        </button>
      );
    }

    return buttons;
  };

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-lg font-bold text-slate-900">Butter Production</h3>
          <p className="text-sm text-slate-500">
            Cream → Churning → Butter → Packing/Blending
          </p>
        </div>
        <div className="flex gap-2">
          <button
            onClick={() => openNewButterRound()}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium bg-emerald-600 text-white hover:bg-emerald-700"
          >
            <Plus className="w-4 h-4" /> New Round
          </button>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2 rounded-xl border border-slate-200 bg-white p-2">
        {([['cream', '🥛 Cream → Butter'], ['blending', '🧈 Blending'], ['packing', '📦 Packing']] as const).map(([section, label]) => (
          <button key={section} onClick={() => setActiveSection(section)} className={`rounded-lg px-3 py-2.5 text-sm font-semibold transition-colors ${activeSection === section ? 'bg-emerald-600 text-white' : 'text-slate-600 hover:bg-slate-100'}`}>
            {label}
          </button>
        ))}
      </div>

      {/* Cream Pool Summary */}
      {activeSection === 'cream' && (
        <div className="rounded-xl border border-blue-200 bg-blue-50/60 p-3">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div><h4 className="text-sm font-semibold text-blue-950">Cream → Butter</h4><p className="text-xs text-blue-700">Choose the cream origin before opening a butter round.</p></div>
            <div className="flex gap-1 rounded-lg bg-white p-1 border border-blue-100">
              {([['internal', 'Internal cream'], ['external', 'Purchased cream']] as const).map(([source, label]) => <button key={source} onClick={() => setCreamSourceTab(source)} className={`rounded-md px-3 py-1.5 text-xs font-semibold ${creamSourceTab === source ? 'bg-blue-600 text-white' : 'text-blue-700 hover:bg-blue-50'}`}>{label}</button>)}
            </div>
          </div>
          <button onClick={() => openNewButterRound(creamSourceTab)} className="mt-3 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-700"><Plus className="mr-1 inline h-3 w-3" />Record {creamSourceTab === 'internal' ? 'internal' : 'external'} cream to butter</button>
        </div>
      )}
      {activeSection === 'cream' && creamSourceTab === 'internal' && internalCreamPools.length > 0 && (
        <div className="bg-gradient-to-r from-blue-50 to-indigo-50 border border-blue-200 rounded-xl p-4">
          <h4 className="text-sm font-semibold text-blue-900 mb-3 flex items-center gap-2">
            <span>🥛</span> Internal Cream Pools
          </h4>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {internalCreamPools.map(lot => (
              <div key={lot.id} className="bg-white rounded-lg p-3 border border-blue-100">
                {butterLotClosures.some(closure => closure.id === `internal:${lot.id}`) && <div className="mb-2 rounded bg-slate-100 px-2 py-1 text-[11px] font-semibold text-slate-600">Butter lot closed · no more churning entries</div>}
                <div className="flex items-center justify-between mb-2">
                  <div>
                    <span className="text-sm font-bold text-slate-900">{lot.creamPool?.batchId || getCreamBatchCode(lot.lotCode)}</span>
                    <span className="block text-[11px] text-slate-500">Milk lot {lot.lotCode}</span>
                  </div>
                  <span className="text-xs text-blue-600">{lot.creamPool?.roundsContributed.length || 0} rounds</span>
                </div>
                <div className="space-y-1 text-xs">
                  <div className="flex justify-between">
                    <span className="text-slate-600">Total:</span>
                    <span className="font-medium text-slate-900">{lot.creamPool?.totalCream.toFixed(2) || 0} kg</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-600">Used:</span>
                    <span className="font-medium text-orange-600">{lot.creamPool?.usedInButter.toFixed(2) || 0} kg</span>
                  </div>
                  <div className="flex justify-between border-t border-slate-200 pt-1">
                    <span className="text-slate-700 font-medium">Available:</span>
                  <span className={`font-bold ${(lot.creamPool?.availableBalance || 0) < 0 ? 'text-red-700' : 'text-emerald-600'}`}>{lot.creamPool?.availableBalance.toFixed(2) || 0} kg</span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {activeSection === 'cream' && creamSourceTab === 'external' && (
        <div className="bg-gradient-to-r from-violet-50 to-purple-50 border border-violet-200 rounded-xl p-4">
          <h4 className="text-sm font-semibold text-violet-900 mb-3 flex items-center gap-2"><span>🧴</span> Purchased Cream Lots</h4>
          {externalCreamLots.filter(cream => cream.remaining > 0).length > 0 ? <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">{externalCreamLots.filter(cream => cream.remaining > 0).map(cream => {
            const isClosed = butterLotClosures.some(closure => closure.id === `external:${cream.id}`);
            return <div key={cream.id} className="bg-white rounded-lg p-3 border border-violet-100">{isClosed && <div className="mb-2 rounded bg-slate-100 px-2 py-1 text-[11px] font-semibold text-slate-600">Butter lot closed · no more churning entries</div>}<div className="flex items-center justify-between"><span className="text-sm font-bold text-slate-900">{cream.lotCode}</span><span className="text-xs text-violet-700">{cream.remaining.toFixed(2)} kg available</span></div><p className="mt-1 text-xs text-slate-500">{cream.supplier}</p><button disabled={isClosed} onClick={() => openNewButterRound('external', cream.id)} className="mt-2 rounded-lg border border-violet-200 bg-violet-50 px-2.5 py-1.5 text-xs font-semibold text-violet-700 hover:bg-violet-100 disabled:cursor-not-allowed disabled:opacity-50">{isClosed ? 'Lot closed' : 'Use in butter round'}</button></div>;
          })}</div> : <p className="text-sm text-violet-700">No purchased cream is currently available.</p>}
        </div>
      )}

      {/* Blending subsection */}
      {activeSection === 'blending' && <section className="rounded-xl border border-purple-200 bg-purple-50/60 overflow-hidden">
        <div className="px-4 py-3 border-b border-purple-200 bg-purple-100/70">
          <h4 className="text-sm font-semibold text-purple-900">Blending</h4>
          <p className="mt-1 text-xs text-purple-700">Select a butter origin to review. The blending form can still combine internal and purchased-cream butter when required.</p>
          <div className="mt-3 flex gap-1 rounded-lg bg-white/70 p-1 w-fit border border-purple-200">
            {([['internal', 'Internal butter'], ['external', 'From purchased cream']] as const).map(([source, label]) => <button key={source} onClick={() => setBlendingSourceTab(source)} className={`rounded-md px-3 py-1.5 text-xs font-semibold ${blendingSourceTab === source ? 'bg-purple-600 text-white' : 'text-purple-700 hover:bg-purple-50'}`}>{label}</button>)}
          </div>
        </div>
        <div className="p-4">
          {visibleBlendingPools.length > 0 ? (
            <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
              {visibleBlendingPools.map(pool => (
                <div key={pool.id} className="flex items-center justify-between gap-3 rounded-lg border border-purple-200 bg-white p-3">
                  <div>
                    <div className="font-mono text-xs font-bold text-slate-900">{pool.batchId}</div>
                    <div className="mt-1 text-xs text-slate-500">{pool.sourceLabel} · <span className="font-semibold text-slate-700">{pool.availableBalance.toFixed(2)} kg available</span></div>
                    <div className="mt-1 text-[11px] text-purple-700">Common pool from {pool.rounds.length} churning round{pool.rounds.length !== 1 ? 's' : ''}</div>
                  </div>
                  <button onClick={() => openBlending(pool)} className="rounded-lg bg-purple-600 px-3 py-2 text-xs font-medium text-white hover:bg-purple-700">Record blending</button>
                </div>
              ))}
            </div>
          ) : <p className="text-sm text-purple-700">No unallocated {blendingSourceTab === 'internal' ? 'internal' : 'purchased-cream'} butter pool is waiting for blending.</p>}
        </div>
      </section>}

      {/* Packing subsection */}
      {activeSection === 'packing' && <section className="rounded-xl border border-emerald-200 bg-emerald-50/60 overflow-hidden">
        <div className="px-4 py-3 border-b border-emerald-200 bg-emerald-100/70">
          <h4 className="text-sm font-semibold text-emerald-900">Packing</h4>
          <p className="mt-1 text-xs text-emerald-700">Review the butter origin before packing. Mixed pools appear in both origin tabs so their genealogy is not hidden.</p>
          <div className="mt-3 flex gap-1 rounded-lg bg-white/70 p-1 w-fit border border-emerald-200">
            {([['internal', 'Internal butter'], ['external', 'Purchased-cream butter']] as const).map(([source, label]) => <button key={source} onClick={() => setPackingSourceTab(source)} className={`rounded-md px-3 py-1.5 text-xs font-semibold ${packingSourceTab === source ? 'bg-emerald-600 text-white' : 'text-emerald-700 hover:bg-emerald-50'}`}>{label}</button>)}
          </div>
        </div>
        <div className="p-4">
          {visiblePackingPools.length > 0 ? (
            <div className="space-y-2">
              {visiblePackingPools.map(pool => {
                const poolSku = pool.poolSku;
                const isDirect = poolSku === 'PUBB';
                return (
                  <div key={pool.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-emerald-200 bg-white p-3">
                    <div>
                      <div className="font-mono text-xs font-bold text-slate-900">{pool.batchId}</div>
                      <div className="mt-1 text-xs text-slate-500">{isDirect ? 'Butter pool' : `${poolSku} blended pool`} · <span className="font-semibold text-slate-700">{pool.availableBalance.toFixed(2)} kg available</span></div>
                      <div className="mt-1 text-[11px] text-emerald-700">{pool.origin === 'mixed' ? 'Mixed internal + purchased-cream butter' : pool.origin === 'internal' ? 'Internal cream → butter' : 'Purchased cream → butter'} · {pool.rounds.length} source round{pool.rounds.length !== 1 ? 's' : ''}</div>
                    </div>
                    <div>
                      <ButterPackingActions kind={pool.kind} poolSku={poolSku} onPack={sku => openPacking(pool, sku)} />
                      {pool.kind === 'blended' && <ButterPoolLossAction role={currentRole} poolId={pool.id} batchCode={pool.batchId} availableKg={pool.availableBalance} onRecord={async request => {try {
                        await recordButterLoss(request);
                        showToast('success', 'Confirmed butter loss recorded. Produced and packed quantities retained.');
                      } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); }}} />}
                      {pool.kind === 'blended' && (poolSku === 'PSBBB' || poolSku === 'BB05') && <p className="mt-2 max-w-sm text-[11px] text-emerald-700">BB05 bricks and PSBBB balls share this balance. Pack either format, including soft butter left over from the extruder.</p>}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : <p className="text-sm text-emerald-700">No {packingSourceTab === 'internal' ? 'internal' : 'purchased-cream'} butter pools are waiting for packing.</p>}
          {visibleButterLosses.length > 0 && <details className="mt-4 rounded-lg border border-amber-200 bg-white p-3"><summary className="cursor-pointer text-sm font-semibold text-amber-950">Recorded butter losses ({visibleButterLosses.length})</summary><div className="mt-3 space-y-3">{visibleButterLosses.map(loss => <div key={loss.operationId} className="rounded-lg bg-amber-50 p-3 text-xs text-slate-700"><p className="font-semibold">{loss.batchCode} · {loss.quantityKg.toFixed(3)} kg · {butterLossReasonLabels[loss.reason]}</p><p className="mt-1">{new Date(loss.recordedAt).toLocaleString('en-ZA', { timeZone: 'Africa/Johannesburg' })} SAST · {loss.recordedBy}</p><p>{loss.note}</p><p className="mt-1">{loss.expectedBalanceKg.toFixed(3)} kg balance − {loss.quantityKg.toFixed(3)} kg loss = {loss.balanceAfterKg.toFixed(3)} kg at recording</p></div>)}</div></details>}
        </div>
      </section>}

      {/* Production Board: individual churning rounds belong only to Cream → Butter. */}
      {activeSection === 'cream' && <div className="space-y-4">
        {sourceLotSummaries.length > 0 && !selectedSourceLotSummary && (
          <section className="overflow-hidden rounded-xl border border-indigo-200 bg-white">
            <div className="border-b border-indigo-100 bg-indigo-50 px-4 py-3">
              <h3 className="text-sm font-semibold text-indigo-950">Butter source lots</h3>
              <p className="mt-1 text-xs text-indigo-800">Lot-level overview. Open a lot to inspect its churning records and review it for closure.</p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[980px] text-sm">
                <thead><tr className="border-b border-slate-100 text-left text-[11px] uppercase tracking-wide text-slate-500">
                  <th className="px-4 py-2">Source lot</th><th className="px-4 py-2 text-right">Cream used</th>
                  <th className="px-4 py-2 text-right">Butter made</th><th className="px-4 py-2 text-right">Butter yield</th>
                  <th className="px-4 py-2 text-right">Buttermilk</th><th className="px-4 py-2">Butter use</th>
                  <th className="px-4 py-2">Packed SKU</th><th className="px-4 py-2">Lot status</th><th className="px-4 py-2">Details</th>
                </tr></thead>
                <tbody className="divide-y divide-slate-50">{sourceLotSummaries.map(lot => (
                  <tr key={lot.lotKey}>
                    <td className="px-4 py-3">
                      <div className="font-mono text-xs font-semibold text-slate-900">{lot.lotLabel}</div>
                      <div className="mt-1 text-[10px] text-slate-500">{lot.sourceType === 'external' ? 'Standalone external cream' : 'Milk-lot cream'} · {lot.rounds.length} churn record{lot.rounds.length === 1 ? '' : 's'}</div>
                    </td>
                    <td className="px-4 py-3 text-right">{lot.creamInputKg.toFixed(2)} kg</td>
                    <td className="px-4 py-3 text-right">{lot.butterOutputKg.toFixed(2)} kg</td>
                    <td className="px-4 py-3 text-right font-semibold text-indigo-800">{calculateYieldPercent(lot.butterOutputKg, lot.creamInputKg)?.toFixed(2) ?? '—'}%</td>
                    <td className="px-4 py-3 text-right">{lot.buttermilkOutputKg.toFixed(2)} kg</td>
                    <td className="px-4 py-3 text-xs text-slate-600">
                      <div>PUBBB: {lot.pubbbButterKg.toFixed(2)} kg</div>
                      <div>PSBBB: {lot.psbbbButterKg.toFixed(2)} kg</div>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600">{lot.packedSkus.length ? lot.packedSkus.join(', ') : '—'}</td>
                    <td className="px-4 py-3">
                      {lot.closure ? <span className="text-xs font-semibold text-slate-500">Closed · {lot.closure.closedBy}</span> : <span className="text-xs font-semibold text-emerald-700">Open</span>}
                    </td>
                    <td className="px-4 py-3"><button onClick={() => setSelectedButterSourceLotKey(lot.lotKey)} className="rounded-lg border border-indigo-200 px-3 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-50">Review details</button></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          </section>
        )}
        {selectedSourceLotSummary && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-indigo-200 bg-indigo-50 p-4">
            <div>
              <button onClick={() => setSelectedButterSourceLotKey(null)} className="mb-1 text-xs font-semibold text-indigo-700 hover:underline">← Back to source lots</button>
              <h3 className="font-mono text-sm font-bold text-slate-900">{selectedSourceLotSummary.lotLabel}</h3>
              <p className="mt-1 text-xs text-slate-600">Reviewed totals: {selectedSourceLotSummary.creamInputKg.toFixed(2)} kg cream · {selectedSourceLotSummary.butterOutputKg.toFixed(2)} kg butter · {selectedSourceLotSummary.buttermilkOutputKg.toFixed(2)} kg buttermilk</p>
              {selectedSourceLotSummary.closure && <p className="mt-1 text-xs font-semibold text-slate-600">Closed by {selectedSourceLotSummary.closure.closedBy} on {new Date(selectedSourceLotSummary.closure.closedAt).toLocaleString()}</p>}
            </div>
            {canCloseButterLot && !selectedSourceLotSummary.closure && (
              <button onClick={() => { setButterLotToCloseKey(selectedSourceLotSummary.lotKey); setConfirmButterLotClosure(false); }} className="rounded-lg bg-amber-600 px-3 py-2 text-xs font-semibold text-white hover:bg-amber-700">Review and close lot</button>
            )}
          </div>
        )}
        {Object.entries(groupedByDate).map(([roundDate, rounds]) => {
          const lotTotals = Object.entries(rounds.reduce((acc, round) => {
            const key = round.milkLotCode || round.milkLotId || 'unknown';
            acc[key] = (acc[key] || 0) + (round.butterOutput || 0);
            return acc;
          }, {} as Record<string, number>));
          const dateTotals = rounds.reduce((totals, round) => ({
            creamInputKg: totals.creamInputKg + Math.max(0, round.actualInput ?? round.plannedInput ?? 0),
            butterOutputKg: totals.butterOutputKg + Math.max(0, round.butterOutput || 0),
            buttermilkOutputKg: totals.buttermilkOutputKg + Math.max(0, round.buttermilkOutput || 0),
            balanceKg: totals.balanceKg + Math.max(0, round.remainingBalance || 0),
          }), { creamInputKg: 0, butterOutputKg: 0, buttermilkOutputKg: 0, balanceKg: 0 });

          return (
            <div key={roundDate} className="bg-white rounded-xl border border-slate-200 overflow-hidden">
              {/* Date Header */}
              <div className="px-4 py-3 bg-indigo-50 border-b border-indigo-200">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <span className="w-8 h-8 rounded-full bg-indigo-600 text-white text-sm font-bold flex items-center justify-center">
                      {rounds.length}
                    </span>
                    <div>
                      <div className="text-sm font-semibold text-slate-900">Butter rounds · {formatRoundDate(roundDate)}</div>
                      <div className="text-xs text-slate-500">Date-based production record</div>
                    </div>
                  </div>
                  <span className="text-xs text-slate-500">{rounds.length} round{rounds.length !== 1 ? 's' : ''}</span>
                </div>
                {lotTotals.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {lotTotals.map(([lotCode, total]) => (
                      <span key={lotCode} className="inline-flex items-center gap-1 rounded-full border border-indigo-200 bg-white px-2.5 py-1 text-[11px] font-medium text-indigo-800">
                        {lotCode}: <strong>{total.toFixed(2)} kg</strong>
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {/* Rounds Table */}
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-slate-100">
                      <th className="px-4 py-2 text-left font-medium text-slate-500 text-xs uppercase tracking-wide w-36">Batch ID</th>
                      <th className="px-4 py-2 text-left font-medium text-slate-500 text-xs uppercase tracking-wide">Source</th>
                      <th className="px-4 py-2 text-left font-medium text-slate-500 text-xs uppercase tracking-wide">Status</th>
                      <th className="px-4 py-2 text-left font-medium text-slate-500 text-xs uppercase tracking-wide w-20">Input</th>
                      <th className="px-4 py-2 text-left font-medium text-slate-500 text-xs uppercase tracking-wide w-20">Butter</th>
                      <th className="px-4 py-2 text-left font-medium text-slate-500 text-xs uppercase tracking-wide w-24">Butter yield</th>
                      <th className="px-4 py-2 text-left font-medium text-slate-500 text-xs uppercase tracking-wide w-20">Buttermilk</th>
                      <th className="px-4 py-2 text-left font-medium text-slate-500 text-xs uppercase tracking-wide w-28">Buttermilk yield</th>
                      <th className="px-4 py-2 text-left font-medium text-slate-500 text-xs uppercase tracking-wide w-20">Balance</th>
                      <th className="px-4 py-2 text-left font-medium text-slate-500 text-xs uppercase tracking-wide">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-50">
                    {rounds.map((round) => (
                      <tr key={round.id} className="hover:bg-slate-50/50">
                        <td className="px-4 py-3">
                          <div className="font-mono text-xs font-bold text-slate-900">
                            {round.batchCode || getButterBatchCode(round.milkLotCode)}/R{round.roundNumber}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium ${
                            round.creamSource === 'internal' ? 'bg-blue-100 text-blue-700' : 'bg-purple-100 text-purple-700'
                          }`}>
                            {round.creamSource === 'internal' ? 'Internal' : 'External'}
                          </span>
                          <div className="mt-1 text-[10px] text-slate-500">{round.creamSource === 'external' ? `Standalone cream lot ${round.sourceBatchCode || round.creamLotId || 'missing'}` : round.milkLotCode || round.milkLotId}</div>
                          <div className="mt-1 text-[10px] text-slate-500">{round.sourceBatchCode || round.creamLotId || 'Source lot not recorded'}</div>
                          {(round.creamOverdrawKg || 0) > 0 && <div className="mt-1 inline-flex rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900">Balance overdraw: {round.creamOverdrawKg!.toFixed(2)} kg · review</div>}
                          {(round.blendingInternalButterQuantity || round.blendingExternalButterQuantity) && <div className="mt-1 text-[10px] text-purple-700">Blend butter: {[round.blendingInternalButterQuantity ? `${round.blendingInternalButterQuantity.toFixed(2)} kg internal` : '', round.blendingExternalButterQuantity ? `${round.blendingExternalButterQuantity.toFixed(2)} kg external` : ''].filter(Boolean).join(' + ')}</div>}
                        </td>
                        <td className="px-4 py-3">
                          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium text-white ${butterStatusColors[round.status as ButterStatus]}`}>
                            {butterStatusLabels[round.status as ButterStatus]}
                          </span>
                          {hasRecordedDirectButterOutput(round) && ['scheduled', 'churning'].includes(round.status) && (
                            <div className="mt-1 text-[11px] font-semibold text-amber-800">Output saved; stage needs review</div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-slate-600 text-xs">{Math.max(0, round.actualInput ?? round.plannedInput ?? 0).toFixed(2)} kg</td>
                        <td className="px-4 py-3 text-slate-600 text-xs">{Math.max(0, round.butterOutput || 0).toFixed(2)} kg</td>
                        <td className="px-4 py-3 text-slate-600 text-xs">{calculateYieldPercent(Math.max(0, round.butterOutput || 0), Math.max(0, round.actualInput ?? round.plannedInput ?? 0))?.toFixed(2) ?? '—'}%</td>
                        <td className="px-4 py-3 text-slate-600 text-xs">{Math.max(0, round.buttermilkOutput || 0).toFixed(2)} kg</td>
                        <td className="px-4 py-3 text-slate-600 text-xs">{calculateYieldPercent(Math.max(0, round.buttermilkOutput || 0), Math.max(0, round.actualInput ?? round.plannedInput ?? 0))?.toFixed(2) ?? '—'}%</td>
                        <td className="px-4 py-3 text-slate-600 text-xs">{round.remainingBalance || '—'} kg</td>
                        <td className="px-4 py-3">
                          <div className="flex gap-1 flex-wrap">
                            {selectedSourceLotSummary?.closure
                              ? <span className="text-xs text-slate-400">Closed · read only</span>
                              : getActionButtons(round)}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t-2 border-indigo-200 bg-indigo-50 font-semibold text-indigo-950">
                      <td colSpan={3} className="px-4 py-3 text-right text-xs uppercase tracking-wide">Date total</td>
                      <td className="px-4 py-3 text-xs">{dateTotals.creamInputKg.toFixed(2)} kg</td>
                      <td className="px-4 py-3 text-xs">{dateTotals.butterOutputKg.toFixed(2)} kg</td>
                      <td className="px-4 py-3 text-xs">{calculateYieldPercent(dateTotals.butterOutputKg, dateTotals.creamInputKg)?.toFixed(2) ?? '—'}%</td>
                      <td className="px-4 py-3 text-xs">{dateTotals.buttermilkOutputKg.toFixed(2)} kg</td>
                      <td className="px-4 py-3 text-xs">{calculateYieldPercent(dateTotals.buttermilkOutputKg, dateTotals.creamInputKg)?.toFixed(2) ?? '—'}%</td>
                      <td className="px-4 py-3 text-xs">{dateTotals.balanceKg.toFixed(2)} kg</td>
                      <td className="px-4 py-3" />
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
          );
        })}

        {visibleChurningRounds.length === 0 && (
          <div className="bg-white rounded-xl border border-slate-200 p-8 text-center">
            <p className="text-slate-500">No {creamSourceTab === 'internal' ? 'internal-cream' : 'purchased-cream'} butter rounds yet. Create a date-based round to begin.</p>
          </div>
        )}
      </div>}

      {/* Modals */}
      {/* New Round Modal */}
      <Modal isOpen={showNewRoundModal} onClose={() => setShowNewRoundModal(false)} title="Create New Butter Round">
        <div className="space-y-4">
          <div>
            <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Production date</label>
            <input
              type="date"
              value={newRound.roundDate}
              onChange={(e) => {
                const roundDate = e.target.value;
                const existingRounds = butterRounds.filter(r =>
                  getRoundDate(r) === roundDate && (
                    newRound.creamSource === 'internal'
                      ? r.creamSource !== 'external' && r.milkLotId === newRound.milkLotId
                      : r.creamSource === 'external' && r.creamLotId === newRound.creamLotId
                  ),
                );
                const nextRoundNumber = existingRounds.reduce((max, round) => Math.max(max, round.roundNumber), 0) + 1;
                setNewRound({ ...newRound, roundDate, roundNumber: nextRoundNumber });
              }}
              className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white"
            />
          </div>
          <div>
            <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Round number for this date</label>
            <input
              type="number"
              value={newRound.roundNumber}
              readOnly
              className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-slate-50"
            />
          </div>
          {newRound.creamSource === 'internal' ? (
            <div>
              <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Source milk lot</label>
              <select
                value={newRound.milkLotId}
                onChange={(e) => setNewRound({ ...newRound, milkLotId: e.target.value, creamLotId: e.target.value })}
                className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white"
              >
                <option value="">Select milk lot</option>
                {milkLots.map(lot => (
                  <option key={lot.id} value={lot.id}>
                    {lot.lotCode}{lot.productionClosed ? ' · milk processing closed' : ''}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-xs text-slate-500">Closing milk processing does not close downstream cream-to-butter production.</p>
            </div>
          ) : (
            <div className="rounded-lg border border-violet-200 bg-violet-50 p-3 text-xs text-violet-900">
              Standalone purchased-cream batch. No milk lot will be assigned; butter traceability will use the cream lot number.
            </div>
          )}
          <div>
            <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Cream Source</label>
            <div className="mt-1 flex gap-2">
              <button
                onClick={() => setNewRound({ ...newRound, creamSource: 'internal', creamLotId: newRound.milkLotId })}
                className={`flex-1 px-3 py-2 rounded-lg text-sm font-medium ${
                  newRound.creamSource === 'internal' ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-700'
                }`}
              >
                Internal (from C/S)
              </button>
              <button
                onClick={() => setNewRound({ ...newRound, creamSource: 'external', milkLotId: '', creamLotId: '' })}
                className={`flex-1 px-3 py-2 rounded-lg text-sm font-medium ${
                  newRound.creamSource === 'external' ? 'bg-purple-600 text-white' : 'bg-slate-100 text-slate-700'
                }`}
              >
                External (Purchased)
              </button>
            </div>
          </div>
          <div>
            <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">
              {newRound.creamSource === 'internal' ? 'Internal cream pool' : 'External cream lot'}
            </label>
            <select
              value={newRound.creamLotId}
              onChange={(e) => setNewRound({ ...newRound, creamLotId: e.target.value, milkLotId: newRound.creamSource === 'internal' ? e.target.value : newRound.milkLotId })}
              className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white"
            >
              <option value="">Select {newRound.creamSource === 'internal' ? 'milk lot' : 'cream lot'}</option>
              {newRound.creamSource === 'internal' ? (
                internalCreamPools.map(lot => (
                  <option key={lot.id} value={lot.id}>
                    {lot.lotCode} - {lot.creamPool?.availableBalance} kg recorded balance (from {lot.creamPool?.roundsContributed.length || 0} rounds)
                  </option>
                ))
              ) : (
                externalCreamLots.map(cream => (
                  <option key={cream.id} value={cream.id}>
                    {cream.lotCode} - {cream.remaining.toFixed(2)} kg balance / {cream.quantity} kg received ({cream.supplier})
                  </option>
                ))
              )}
            </select>
          </div>
          
          {/* Show cream pool details when a milk lot is selected */}
          {newRound.creamSource === 'internal' && newRound.creamLotId && (() => {
            const selectedLot = milkLots.find(l => l.id === newRound.creamLotId);
            if (!selectedLot?.creamPool) return null;
            
            return (
              <div className="bg-blue-50 border border-blue-200 rounded-lg p-3">
                <p className="text-xs font-medium text-blue-900 mb-2">Cream Pool Details for {selectedLot.lotCode}:</p>
                <div className="grid grid-cols-3 gap-2 text-xs">
                  <div>
                    <span className="text-blue-700">Total Cream:</span>
                    <p className="font-bold text-blue-900">{selectedLot.creamPool.totalCream.toFixed(2)} kg</p>
                  </div>
                  <div>
                    <span className="text-blue-700">Used in Butter:</span>
                    <p className="font-bold text-blue-900">{selectedLot.creamPool.usedInButter.toFixed(2)} kg</p>
                  </div>
                  <div>
                    <span className="text-blue-700">Available:</span>
                    <p className={`font-bold ${selectedLot.creamPool.availableBalance < 0 ? 'text-red-700' : 'text-emerald-600'}`}>{selectedLot.creamPool.availableBalance.toFixed(2)} kg</p>
                  </div>
                </div>
                <p className="text-xs text-blue-600 mt-2">
                  Contributed by {selectedLot.creamPool.roundsContributed.length} C/S round(s)
                </p>
              </div>
            );
          })()}
          
          <div>
            <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Cream Container Weights / Input Total (kg)</label>
            <div className="mt-1 flex gap-2">
              <input
                type="text"
                inputMode="decimal"
                value={newRound.inputQuantity}
                onChange={(e) => setNewRound({ ...newRound, inputQuantity: e.target.value })}
                placeholder="e.g. 12+13"
                className="min-w-0 flex-1 px-3 py-2 border border-slate-200 rounded-lg text-sm"
                aria-label="Cream container weights in kilograms; use plus between containers"
              />
              <button
                type="button"
                aria-label="Add another container weight"
                title="Add another container weight"
                onClick={() => setNewRound(current => ({
                  ...current,
                  inputQuantity: current.inputQuantity.trim()
                    ? current.inputQuantity.trimEnd().endsWith('+')
                      ? current.inputQuantity.trimEnd()
                      : `${current.inputQuantity.trimEnd()}+`
                    : current.inputQuantity,
                }))}
                className="min-w-12 rounded-lg border border-emerald-300 bg-emerald-50 px-4 text-xl font-bold text-emerald-800 active:bg-emerald-100"
              >+</button>
            </div>
            <p className="mt-1 text-xs text-slate-500">Enter one weight, or enter a weight and tap + to add the next container.</p>
            {newRound.inputQuantity.trim() && <p className={`mt-1 text-sm font-semibold ${inputCreamQuantity === null ? 'text-red-600' : 'text-emerald-700'}`}>{inputCreamQuantity === null ? 'Use numbers separated by +, e.g. 12+13' : `Total input: ${inputCreamQuantity.toFixed(2)} kg`}</p>}
            {inputCreamQuantity !== null && (() => {
              const recordedBalance = newRound.creamSource === 'external'
                ? externalCreamLots.find(cream => cream.id === newRound.creamLotId)?.remaining
                : milkLots.find(lot => lot.id === newRound.creamLotId)?.creamPool?.availableBalance;
              if (recordedBalance === undefined || inputCreamQuantity <= recordedBalance) return null;
              const overdrawKg = inputCreamQuantity - recordedBalance;
              return <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-900">This input is {overdrawKg.toFixed(2)} kg above the recorded balance ({recordedBalance.toFixed(2)} kg). You can still record it; the negative balance will remain visible for review.</p>;
            })()}
          </div>
          <div>
            <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Team (optional)</label>
            <input
              type="text"
              value={newRound.team}
              onChange={(e) => setNewRound({ ...newRound, team: e.target.value })}
              className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm"
              placeholder="Leave empty to use shift team"
            />
          </div>
          <div className="flex gap-2 pt-2">
            <button
              onClick={handleCreateRound}
              className="flex-1 px-4 py-2.5 bg-emerald-600 text-white rounded-lg text-sm font-medium hover:bg-emerald-700"
            >
              Create Round
            </button>
            <button
              onClick={() => setShowNewRoundModal(false)}
              className="px-4 py-2.5 bg-slate-100 text-slate-700 rounded-lg text-sm font-medium hover:bg-slate-200"
            >
              Cancel
            </button>
          </div>
        </div>
      </Modal>

      {/* Output Modal */}
      <Modal isOpen={showOutputModal} onClose={() => setShowOutputModal(false)} title="Record Butter Output">
        <div className="space-y-4">
          <div>
            <label htmlFor="butter-output-kg" className="text-xs font-medium text-slate-600 uppercase tracking-wide">Butter Output (kg)</label>
            <input
              id="butter-output-kg"
              type="number"
              value={outputForm.butterOutput || ''}
              onChange={(e) => setOutputForm({ ...outputForm, butterOutput: parseFloat(e.target.value) })}
              className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm"
              step="0.1"
              min="0"
            />
          </div>
          <div>
            <label htmlFor="buttermilk-output-kg" className="text-xs font-medium text-slate-600 uppercase tracking-wide">Buttermilk Output (kg, optional)</label>
            <input
              id="buttermilk-output-kg"
              type="number"
              value={outputForm.buttermilkOutput || ''}
              onChange={(e) => setOutputForm({ ...outputForm, buttermilkOutput: e.target.value === '' ? 0 : parseFloat(e.target.value) })}
              className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm"
              step="0.1"
              min="0"
            />
          </div>
          <div className="flex gap-2 pt-2">
            <button
              onClick={async () => { try { void await handleRecordOutput(); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }}
              disabled={recordingOutput}
              className="flex-1 px-4 py-2.5 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700"
            >
              {recordingOutput ? 'Confirming output…' : 'Record Output'}
            </button>
            <button
              onClick={() => setShowOutputModal(false)}
              className="px-4 py-2.5 bg-slate-100 text-slate-700 rounded-lg text-sm font-medium hover:bg-slate-200"
            >
              Cancel
            </button>
          </div>
        </div>
      </Modal>

      {/* Blending Modal */}
      <Modal isOpen={showBlendingModal} onClose={() => setShowBlendingModal(false)} title="Blending">
        <div className="space-y-4">
          <div className="bg-purple-50 border border-purple-200 rounded-lg p-3">
            <p className="text-xs font-semibold text-purple-900">Recipe per full round: 16.5 kg butter + 5 kg replacer{blendingForm.isSalted ? ' + 145 g salt' : ''}.</p>
            <p className="mt-1 text-xs text-purple-800">Partial quantities are calculated proportionally. This blend produces {blendRecipe.outputKg.toFixed(3)} kg of packable {blendingForm.isSalted ? 'PSBBB' : 'PUBBB'}.</p>
            <p className="mt-1 text-xs text-purple-800">Recipe calculation: {blendRecipe.fullRounds} full round{blendRecipe.fullRounds === 1 ? '' : 's'} + {blendRecipe.partialButterKg.toFixed(2)} kg partial butter · replacer {blendRecipe.replacerKg.toFixed(2)} kg{blendingForm.isSalted ? ` · salt ${(blendRecipe.saltKg * 1000).toFixed(0)} g` : ''}</p>
          </div>
          <div>
            <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Total butter selected (kg)</label>
            <input
              type="number"
              value={(blendingForm.internalButterQuantity + blendingForm.externalButterQuantity).toFixed(2)}
              readOnly
              className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-slate-50"
            />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="rounded-lg border border-blue-200 bg-blue-50/60 p-3">
              <label className="text-xs font-medium uppercase tracking-wide text-blue-800">Internal butter pool</label>
              <select
                value={blendingForm.internalButterPoolId}
                onChange={(e) => {
                  const pool = availableDirectPools.find(candidate => candidate.id === e.target.value);
                  setBlendingForm({
                    ...blendingForm,
                    internalButterPoolId: e.target.value,
                    internalButterQuantity: pool?.availableBalance || 0,
                  });
                }}
                className="mt-1 w-full rounded-lg border border-blue-200 bg-white px-2 py-2 text-sm"
              >
                <option value="">Not used</option>
                {availableDirectPools.filter(pool => pool.origin === 'internal').map(pool => <option key={pool.id} value={pool.id}>{pool.batchId} · {pool.availableBalance.toFixed(2)} kg available</option>)}
              </select>
              <input type="number" min="0" step="0.01" value={blendingForm.internalButterQuantity || ''} onChange={(e) => setBlendingForm({ ...blendingForm, internalButterQuantity: Number(e.target.value) || 0 })} className="mt-2 w-full rounded-lg border border-blue-200 bg-white px-2 py-2 text-sm" placeholder="Quantity (kg)" />
            </div>
            <div className="rounded-lg border border-violet-200 bg-violet-50/60 p-3">
              <label className="text-xs font-medium uppercase tracking-wide text-violet-800">External butter pool</label>
              <select
                value={blendingForm.externalButterPoolId}
                onChange={(e) => {
                  const pool = availableDirectPools.find(candidate => candidate.id === e.target.value);
                  setBlendingForm({
                    ...blendingForm,
                    externalButterPoolId: e.target.value,
                    externalButterQuantity: pool?.availableBalance || 0,
                  });
                }}
                className="mt-1 w-full rounded-lg border border-violet-200 bg-white px-2 py-2 text-sm"
              >
                <option value="">Not used</option>
                {availableDirectPools.filter(pool => pool.origin === 'external').map(pool => <option key={pool.id} value={pool.id}>{pool.batchId} · {pool.availableBalance.toFixed(2)} kg available</option>)}
              </select>
              <input type="number" min="0" step="0.01" value={blendingForm.externalButterQuantity || ''} onChange={(e) => setBlendingForm({ ...blendingForm, externalButterQuantity: Number(e.target.value) || 0 })} className="mt-2 w-full rounded-lg border border-violet-200 bg-white px-2 py-2 text-sm" placeholder="Quantity (kg)" />
            </div>
          </div>
          <div>
            <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">
              Full recipe rounds (16.5 kg butter each)
            </label>
            <input
              type="number"
              value={blendRecipe.fullRounds}
              readOnly
              className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-slate-50"
            />
            <p className="mt-1 text-xs text-slate-500">Partial butter remainder: {blendRecipe.partialButterKg.toFixed(2)} kg</p>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
              <div className="text-xs font-medium uppercase tracking-wide text-slate-500">Replacer to add</div>
              <div className="mt-1 text-lg font-bold text-slate-900">{blendRecipe.replacerKg.toFixed(2)} kg</div>
              <div className="text-[11px] text-slate-500">5 kg per 16.5 kg butter</div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
              <div className="text-xs font-medium uppercase tracking-wide text-slate-500">Salt to add</div>
              <div className="mt-1 text-lg font-bold text-slate-900">{blendingForm.isSalted ? `${(blendRecipe.saltKg * 1000).toFixed(0)} g` : '0 g'}</div>
              <div className="text-[11px] text-slate-500">{blendingForm.isSalted ? '145 g per 16.5 kg butter' : 'Unsalted blend'}</div>
            </div>
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3">
              <div className="text-xs font-medium uppercase tracking-wide text-emerald-700">Total blend into pool</div>
              <div className="mt-1 text-lg font-bold text-emerald-900">{blendRecipe.outputKg.toFixed(3)} kg</div>
              <div className="text-[11px] text-emerald-700">Butter + replacer + salt</div>
            </div>
          </div>
          <div>
            <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Salt?</label>
            <div className="mt-1 flex gap-2">
              <button
                onClick={() => setBlendingForm({ ...blendingForm, isSalted: false })}
                className={`flex-1 px-3 py-2 rounded-lg text-sm font-medium ${
                  !blendingForm.isSalted ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-700'
                }`}
              >
                Unsalted (PUBBB)
              </button>
              <button
                onClick={() => setBlendingForm({ ...blendingForm, isSalted: true })}
                className={`flex-1 px-3 py-2 rounded-lg text-sm font-medium ${
                  blendingForm.isSalted ? 'bg-pink-600 text-white' : 'bg-slate-100 text-slate-700'
                }`}
              >
                Salted (PSBBB)
              </button>
            </div>
            {blendingForm.isSalted && <p className="mt-3 rounded-lg border border-pink-200 bg-pink-50 p-3 text-xs text-pink-800">Salt is calculated automatically in proportion to the butter quantity; staff do not need to calculate or enter it.</p>}
          </div>
          <div className="flex gap-2 pt-2">
            <button
              onClick={handleBlending}
              className="flex-1 px-4 py-2.5 bg-purple-600 text-white rounded-lg text-sm font-medium hover:bg-purple-700"
            >
              Start Blending
            </button>
            <button
              onClick={() => setShowBlendingModal(false)}
              className="px-4 py-2.5 bg-slate-100 text-slate-700 rounded-lg text-sm font-medium hover:bg-slate-200"
            >
              Cancel
            </button>
          </div>
        </div>
      </Modal>

      {/* Owner/admin review gate before closing a source butter lot. */}
      <Modal
        isOpen={Boolean(butterLotToClose)}
        onClose={() => { setButterLotToCloseKey(null); setConfirmButterLotClosure(false); }}
        title="Review and close butter lot"
      >
        {butterLotToClose && <div className="space-y-4">
          <p className="text-sm text-slate-600">Review the source-lot totals and downstream butter use before closing. Closing stops new churning entries for this cream lot.</p>
          <div className="grid grid-cols-2 gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm">
            <span className="text-slate-500">Source lot</span><strong className="text-right">{butterLotToClose.lotLabel}</strong>
            <span className="text-slate-500">Cream recorded</span><strong className="text-right">{butterLotToClose.creamInputKg.toFixed(2)} kg</strong>
            <span className="text-slate-500">Butter produced</span><strong className="text-right">{butterLotToClose.butterOutputKg.toFixed(2)} kg</strong>
            <span className="text-slate-500">Buttermilk produced</span><strong className="text-right">{butterLotToClose.buttermilkOutputKg.toFixed(2)} kg</strong>
            <span className="text-slate-500">Butter allocated to PUBBB</span><strong className="text-right">{butterLotToClose.pubbbButterKg.toFixed(2)} kg</strong>
            <span className="text-slate-500">Butter allocated to PSBBB</span><strong className="text-right">{butterLotToClose.psbbbButterKg.toFixed(2)} kg</strong>
            <span className="text-slate-500">Blended SKUs packed</span><strong className="text-right">{butterLotToClose.packedSkus.length ? butterLotToClose.packedSkus.join(', ') : 'None recorded'}</strong>
          </div>
          <label className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
            <input type="checkbox" checked={confirmButterLotClosure} onChange={event => setConfirmButterLotClosure(event.target.checked)} className="mt-0.5" />
            <span>I have reviewed these details and confirm this butter source lot is closed.</span>
          </label>
          <p className="text-xs text-slate-500">Remaining butter and blended stock remain available for blending/packing. The closed lot’s recorded churn history remains visible in read-only detail view.</p>
          <div className="flex gap-2">
            <button disabled={!confirmButterLotClosure} onClick={handleCloseButterLot} className="flex-1 rounded-lg bg-amber-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-amber-700 disabled:cursor-not-allowed disabled:opacity-50">Confirm close lot</button>
            <button onClick={() => { setButterLotToCloseKey(null); setConfirmButterLotClosure(false); }} className="rounded-lg bg-slate-100 px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-200">Cancel</button>
          </div>
        </div>}
      </Modal>

      {/* Packing Modal */}
      <Modal isOpen={showPackingModal} onClose={() => setShowPackingModal(false)} title={`Pack ${packingForm.sku}`}>
        <div className="space-y-4">
          <div className="bg-blue-50 border border-blue-200 rounded-lg p-3">
            <p className="text-xs text-blue-800">
              {packingForm.sku === 'BB05' ? (
                <>
                  <strong>BB05:</strong> 500g bricks, 30 bricks/case = 15 kg/case
                </>
              ) : (
                <>
                  <strong>{packingForm.sku}:</strong> 500g balls, 12 balls/packet, 3 packets/case = 18 kg/case
                </>
              )}
            </p>
          </div>
          <div>
            <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">
              Number of {packingForm.unit}
            </label>
            <input
              type="number"
              value={packingForm.quantity || ''}
              onChange={(e) => setPackingForm({ ...packingForm, quantity: parseInt(e.target.value) })}
              className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm"
              min="0"
            />
          </div>
          {packingForm.quantity > 0 && (
            <div className="bg-slate-50 rounded-lg p-3">
              <p className="text-xs text-slate-600">
                <strong>Packing Preview:</strong>
              </p>
              {packingForm.sku === 'BB05' ? (
                <p className="text-sm font-medium text-slate-900 mt-1">
                  {packingForm.quantity} bricks = {Math.floor(packingForm.quantity / 30)} cases + {packingForm.quantity % 30} loose bricks
                </p>
              ) : (
                <p className="text-sm font-medium text-slate-900 mt-1">
                  {packingForm.quantity} balls = {Math.floor(packingForm.quantity / 36)} cases + {Math.floor((packingForm.quantity % 36) / 12)} packets + {packingForm.quantity % 12} loose balls
                </p>
              )}
              <p className="text-xs text-slate-500 mt-1">
                Total weight: {(packingForm.quantity * 0.5).toFixed(1)} kg
              </p>
            </div>
          )}
          <div className="flex gap-2 pt-2">
            <button
              onClick={handlePack}
              className="flex-1 px-4 py-2.5 bg-emerald-600 text-white rounded-lg text-sm font-medium hover:bg-emerald-700"
            >
              Pack
            </button>
            <button
              onClick={() => setShowPackingModal(false)}
              className="px-4 py-2.5 bg-slate-100 text-slate-700 rounded-lg text-sm font-medium hover:bg-slate-200"
            >
              Cancel
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
