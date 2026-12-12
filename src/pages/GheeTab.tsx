import {useRef as useSaveOperationRef} from 'react';
import {v4 as uuidv4} from 'uuid';
import type {StateMutation} from '../lib/persistStateRecords';
import type {RecordEdit} from '../traceability/server/commit';
import { useRef, useState } from 'react';
import { Plus, Package, CheckCircle2, AlertTriangle, XCircle } from 'lucide-react';
import { useApp } from '../store/AppContext';
import { useToast } from '../components/Toast';
import { Modal } from '../components/Modal';
import { getButterBatchCode, getDateBatchCode, getGheeBatchCode } from '../data/mockData';
import { getGheePackWeight, gheeSkuByCode, gheeSkuDefinitions } from '../data/skuConfig';
import { allocateGheeButter, getGheeAvailableButter, getGheeButterSources } from '../lib/gheeButterAllocation';
import { GheeAfOilModal, afOilApprovalLabels } from '../components/GheeAfOilModal';

type GheeStatus = 
  | 'scheduled'
  | 'butter_selected'
  | 'af_oil_added'
  | 'cooking'
  | 'supervisor_check'
  | 'packing'
  | 'packed'
  | 'handed_over'
  | 'discarded';

const gheeStatusLabels: Record<GheeStatus, string> = {
  scheduled: 'Scheduled',
  butter_selected: 'Butter Selected',
  af_oil_added: 'AF Oil Added',
  cooking: 'Cooking',
  supervisor_check: 'Supervisor Check',
  packing: 'Packing',
  packed: 'Packed',
  handed_over: 'Handed Over',
  discarded: 'Discarded',
};

const gheeStatusColors: Record<GheeStatus, string> = {
  scheduled: 'bg-slate-400',
  butter_selected: 'bg-amber-500',
  af_oil_added: 'bg-orange-500',
  cooking: 'bg-red-500',
  supervisor_check: 'bg-purple-500',
  packing: 'bg-indigo-500',
  packed: 'bg-emerald-500',
  handed_over: 'bg-emerald-700',
  discarded: 'bg-gray-600',
};

interface GheeTabProps {
  selectedMilkLotId?: string;
}

export default function GheeTab({ selectedMilkLotId }: GheeTabProps) {
  const pendingSaveHandlers = useSaveOperationRef(new Set<string>());
  const gheePackingAttempt=useSaveOperationRef<{signature:string;request:StateMutation}|null>(null);
  const { productionRounds, milkLots, creamLots, updateProductionRound, updateMilkLot, addProductionRound, createGheeRound, commitProductionRecords } = useApp();
  const { showToast } = useToast();
  const currentRole = typeof window === 'undefined' ? '' : window.localStorage.getItem('vejoy_user_role')?.toLowerCase() || '';
  const canRunSupervisorCheck = currentRole === 'admin' || currentRole === 'owner';

  const [showNewRoundModal, setShowNewRoundModal] = useState(false);
  const [isCreatingRound, setIsCreatingRound] = useState(false);
  const creatingRound = useRef(false);
  const createAttempt = useRef<{ fingerprint: string; id: string } | null>(null);
  const [showPackingModal, setShowPackingModal] = useState(false);
  const [showDiscardModal, setShowDiscardModal] = useState(false);
  const [selectedRound, setSelectedRound] = useState<string | null>(null);
  const [afOilRoundId, setAfOilRoundId] = useState<string | null>(null);
  const afOilRound = productionRounds.find(round => round.id === afOilRoundId);

  // Forms
  const [newRound, setNewRound] = useState({
    roundDate: new Date().toISOString().slice(0, 10),
    roundNumber: 1,
    butterSource: '', // milk:<id> or cream:<id>
    butterInput: 0,
    team: '',
  });

  const [packingForm, setPackingForm] = useState({
    sku: '',
    buckets: 0,
  });
  const selectedPackingDefinition = gheeSkuByCode[packingForm.sku];

  const [discardForm, setDiscardForm] = useState({
    reason: '',
    responsible: '',
  });

  const newestMilkLot = [...milkLots].sort((a, b) => {
    const aTime = new Date(`${a.receiptDate}T${a.receiptTime || '00:00'}`).getTime();
    const bTime = new Date(`${b.receiptDate}T${b.receiptTime || '00:00'}`).getTime();
    return bTime - aTime;
  })[0];
  const scopedMilkLotId = selectedMilkLotId || newestMilkLot?.id || '';
  const scopedMilkLot = milkLots.find(lot => lot.id === scopedMilkLotId);

  // Keep milk-derived Ghee scoped to the selected milk lot, while standalone
  // purchased-cream Ghee remains visible regardless of the selected milk lot.
  const gheeRounds = productionRounds.filter(r =>
    r.type === 'Ghee'
    && (
      r.sourceCreamLotId
      || !scopedMilkLotId
      || r.milkLotId === scopedMilkLotId
      || r.milkLotCode === scopedMilkLot?.lotCode
    ),
  );
  const getRoundDate = (round: typeof gheeRounds[number]) => round.roundDate || round.startTime.slice(0, 10);
  const formatRoundDate = (date: string) => new Date(`${date}T00:00:00`).toLocaleDateString();
  const groupedByDate = gheeRounds.reduce((acc, round) => {
    const date = getRoundDate(round);
    if (!acc[date]) acc[date] = [];
    acc[date].push(round);
    return acc;
  }, {} as Record<string, typeof gheeRounds>);

  const openNewRound = () => {
    setNewRound(current => ({
      ...current,
      butterSource: scopedMilkLotId ? `milk:${scopedMilkLotId}` : current.butterSource,
    }));
    setShowNewRoundModal(true);
  };

  const getAvailableButter = (butterSource: string) => {
    return getGheeAvailableButter(productionRounds, butterSource);
  };
  const scopedButterSource = `milk:${scopedMilkLotId}`;
  const scopedButterProduced = getGheeButterSources(productionRounds, scopedButterSource)
    .reduce((sum, round) => sum + (round.butterOutput || 0), 0);
  const scopedButterUsed = gheeRounds.filter(round => !round.sourceCreamLotId && round.milkLotId === scopedMilkLotId)
    .reduce((sum, round) => sum + (Number.isFinite(round.butterInput) ? round.butterInput || 0 : 0), 0);

  // Calculate AF oil based on butter input (92.5:12.5 ratio)
  const calculateAFOil = (butterInput: number) => {
    return (butterInput * 12.5) / 92.5;
  };

  // Calculate expected yield (70%)
  const calculateExpectedYield = (totalInput: number) => {
    return totalInput * 0.7;
  };

  // Calculate actual yield from packed SKUs
  const calculateActualYield = (round: any) => {
    if (!round.packedSkus || round.packedSkus.length === 0) return 0;
    
    return round.packedSkus.reduce((total: number, pack: any) => {
      return total + getGheePackWeight(gheeSkuByCode[pack.sku], pack.cases || 0, pack.loose || 0);
    }, 0);
  };

  // Handlers
  const handleCreateRound = async () => {
    if (pendingSaveHandlers.current.has('handleCreateRound')) return;
    pendingSaveHandlers.current.add('handleCreateRound');
    try {
    if (creatingRound.current) return;
    if (!newRound.roundDate || !newRound.butterSource || !Number.isFinite(newRound.butterInput) || newRound.butterInput <= 0) {
      showToast('error', 'Please fill all required fields');
      return;
    }

    const [sourceType, sourceId] = newRound.butterSource.split(':', 2);
    const isExternalSource = sourceType === 'cream';
    const milkLot = isExternalSource ? undefined : milkLots.find(m => m.id === sourceId);
    const externalCreamLot = isExternalSource ? creamLots.find(cream => cream.id === sourceId) : undefined;
    if (!milkLot && !externalCreamLot) {
      showToast('error', isExternalSource ? 'Purchased cream lot not found' : 'Milk lot not found');
      return;
    }

    const fingerprint = JSON.stringify(newRound);
    if (createAttempt.current?.fingerprint !== fingerprint) {
      createAttempt.current = { fingerprint, id: globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}` };
    }
    creatingRound.current = true;
    setIsCreatingRound(true);
    try {
      const committed = await createGheeRound({ operationId: createAttempt.current.id,
        roundDate: newRound.roundDate, butterSource: newRound.butterSource, butterInput: newRound.butterInput, team: newRound.team });
      if (committed) {
        createAttempt.current = null;
        setShowNewRoundModal(false);
        setNewRound({ roundDate: new Date().toISOString().slice(0, 10), roundNumber: 1, butterSource: '', butterInput: 0, team: '' });
        showToast((committed.butterOverdrawKg || 0) > 0 ? 'info' : 'success',
          `Ghee round confirmed by server: ${committed.batchCode}/R${committed.roundNumber}${(committed.butterOverdrawKg || 0) > 0 ? ` · ${committed.butterOverdrawKg!.toFixed(2)} kg above recorded stock; review required` : ''}`);
        return;
      }
      // Existing disconnected/browser-demo behavior only. Production uses
      // the single server transaction above and never queues separate writes.

    const afOilInput = calculateAFOil(newRound.butterInput);
    const totalInput = newRound.butterInput + afOilInput;
    const expectedYield = calculateExpectedYield(totalInput);

    const roundNumber = gheeRounds
      .filter(round => getRoundDate(round) === newRound.roundDate)
      .reduce((max, round) => Math.max(max, round.roundNumber), 0) + 1;
    const batchCode = getDateBatchCode('GHEE', newRound.roundDate);
    const dateRoundId = `ghee-${newRound.roundDate}-${sourceType}-${sourceId}`;
    const sourceLabel = milkLot?.lotCode || externalCreamLot?.lotCode || '';
    const sourceButterBatch = milkLot
      ? getButterBatchCode(milkLot.lotCode)
      : `BUT-${externalCreamLot!.lotCode}`;

    const butterRounds = getGheeButterSources(productionRounds, newRound.butterSource);
    const butterAllocation = allocateGheeButter(newRound.butterInput, butterRounds);
    const createdAt = new Date().toISOString();
    const recordedBy = typeof window === 'undefined'
      ? undefined
      : window.localStorage.getItem('vejoy_user_username') || window.localStorage.getItem('vejoy_user_role') || 'User';

    const newRoundData = {
      // External-cream Ghee has no milk lot by design; its genealogy is kept
      // against the standalone cream lot and source butter batch.
      milkLotId: milkLot?.id || '',
      milkLotCode: milkLot?.lotCode || '',
      sourceCreamLotId: externalCreamLot?.id,
      roundDate: newRound.roundDate,
      shiftId: dateRoundId,
      shiftNumber: 0,
      roundNumber,
      type: 'Ghee' as const,
      status: 'butter_selected',
      team: newRound.team ? newRound.team.split(',').map(t => t.trim()).filter(Boolean) : [],
      plannedInput: newRound.butterInput,
      actualInput: newRound.butterInput,
      outputWeight: 0,
      startTime: createdAt,
      historyEvents: butterAllocation.overdrawKg > 0 ? [{
        id: `ghee-overdraw-${Date.now()}`,
        type: 'butter_balance_overdraw',
        stage: 'Butter balance review',
        occurredAt: createdAt,
        details: `Recorded ${newRound.butterInput.toFixed(2)} kg physical butter input; app source balances covered ${butterAllocation.recordedFromSourceKg.toFixed(2)} kg, leaving ${butterAllocation.overdrawKg.toFixed(2)} kg for reconciliation.`,
        recordedBy,
        source: 'override' as const,
      }] : undefined,
      locked: false,
      butterInput: newRound.butterInput,
      butterOverdrawKg: butterAllocation.overdrawKg,
      afOilInput: afOilInput,
      afOilConfirmationRequired: true,
      expectedYield: expectedYield,
      remainingBalance: 0,
      batchCode: externalCreamLot ? `GHEE-${externalCreamLot.lotCode}` : batchCode,
      sourceBatchCode: sourceButterBatch,
    };

    await addProductionRound(newRoundData);

    // Deduct only the source butter actually represented in app stock. Any
    // shortfall is preserved on the Ghee round as butterOverdrawKg for review.
    const butterUsed = butterAllocation.recordedFromSourceKg;
    for (const allocation of butterAllocation.allocations) {
      const round = butterRounds.find(item => item.id === allocation.id);
      if (!round) continue;
      const available = round.remainingBalance || 0;
      await updateProductionRound(round.id, {
        usedInGhee: (round.usedInGhee || 0) + allocation.quantityKg,
        remainingBalance: Math.max(0, available - allocation.quantityKg),
        destination: 'ghee',
      });
    }

    if (milkLot) {
      const existingPool = milkLot.gheePool || {
        batchId: getGheeBatchCode(milkLot.lotCode),
        sourceButterBatchId: getButterBatchCode(milkLot.lotCode),
        milkLotId: milkLot.id,
        totalGheeProduced: 0,
        packedWeight: 0,
        availableBalance: 0,
        roundsContributed: [],
      };
      if (milkLot.butterPool && butterUsed > 0) {
        await updateMilkLot(milkLot.id, {
          butterPool: {
            ...milkLot.butterPool,
            usedInGhee: milkLot.butterPool.usedInGhee + butterUsed,
            availableBalance: Math.max(0, milkLot.butterPool.availableBalance - butterUsed),
          },
          gheePool: {
            ...existingPool,
            batchId: existingPool.batchId || getGheeBatchCode(milkLot.lotCode),
            sourceButterBatchId: existingPool.sourceButterBatchId || getButterBatchCode(milkLot.lotCode),
            roundsContributed: existingPool.roundsContributed,
          },
        });
      } else {
        await updateMilkLot(milkLot.id, { gheePool: existingPool });
      }
    }

    showToast('success', `Ghee round created: ${externalCreamLot ? `GHEE-${sourceLabel}` : batchCode}/R${roundNumber}`);
    setShowNewRoundModal(false);
    setNewRound({ roundDate: new Date().toISOString().slice(0, 10), roundNumber: 1, butterSource: '', butterInput: 0, team: '' });
    createAttempt.current = null;
    } catch (error) {
      showToast('error', error instanceof Error ? error.message : 'Ghee round was not confirmed. Retry the same form.');
    } finally {
      creatingRound.current = false;
      setIsCreatingRound(false);
    }

    } catch (error) { showToast('error', error instanceof Error ? error.message : 'Save was not confirmed. Keep the form open and retry.'); } finally { pendingSaveHandlers.current.delete('handleCreateRound'); }
  };

  const handleStatusChange = async (roundId: string, newStatus: GheeStatus) => {
    if (pendingSaveHandlers.current.has('handleStatusChange')) return;
    pendingSaveHandlers.current.add('handleStatusChange');
    try {
    await updateProductionRound(roundId, { status: newStatus });
    showToast('success', `Status: ${gheeStatusLabels[newStatus]}`);

    } catch (error) { showToast('error', error instanceof Error ? error.message : 'Save was not confirmed. Keep the form open and retry.'); } finally { pendingSaveHandlers.current.delete('handleStatusChange'); }
  };

  const handleSupervisorCheck = async (roundId: string) => {
    if (pendingSaveHandlers.current.has('handleSupervisorCheck')) return;
    pendingSaveHandlers.current.add('handleSupervisorCheck');
    try {
    if (!canRunSupervisorCheck) {
      showToast('error', 'Only an admin or owner can complete the Ghee supervisor check');
      return;
    }
    await updateProductionRound(roundId, {
      status: 'supervisor_check',
      notes: 'Supervisor checked and approved',
    });
    showToast('success', 'Supervisor check completed');

    } catch (error) { showToast('error', error instanceof Error ? error.message : 'Save was not confirmed. Keep the form open and retry.'); } finally { pendingSaveHandlers.current.delete('handleSupervisorCheck'); }
  };

  const handleDiscard = async () => {
    if (pendingSaveHandlers.current.has('handleDiscard')) return;
    pendingSaveHandlers.current.add('handleDiscard');
    try {
    if (!selectedRound || !discardForm.reason || !discardForm.responsible) {
      showToast('error', 'Please fill all fields');
      return;
    }

    await updateProductionRound(selectedRound, {
      status: 'discarded',
      locked: true,
      notes: `DISCARDED: ${discardForm.reason} (Responsible: ${discardForm.responsible})`,
      completedAt: new Date().toISOString(),
    });

    showToast('success', 'Round discarded');
    setShowDiscardModal(false);
    setDiscardForm({ reason: '', responsible: '' });

    } catch (error) { showToast('error', error instanceof Error ? error.message : 'Save was not confirmed. Keep the form open and retry.'); } finally { pendingSaveHandlers.current.delete('handleDiscard'); }
  };

  const handlePack = async () => {
    if (pendingSaveHandlers.current.has('handlePack')) return;
    pendingSaveHandlers.current.add('handlePack');
    try {
    const definition = gheeSkuByCode[packingForm.sku];
    if (!selectedRound || !definition || packingForm.buckets <= 0) {
      showToast('error', 'Select a ghee SKU and enter a valid bucket quantity');
      return;
    }

    const round = gheeRounds.find(r => r.id === selectedRound);
    if (!round) return;

    const totalWeight = packingForm.buckets * definition.unitWeightKg;
    const cases = Math.floor(packingForm.buckets / definition.bucketsPerCase);
    const looseBuckets = packingForm.buckets % definition.bucketsPerCase;

    // Update packing sessions
    const existingPacking = round.packedSkus || [];
    const newPacking = [...existingPacking, {
      sku: packingForm.sku,
      cases,
      loose: looseBuckets,
    }];

    const previousYield = calculateActualYield(round);
    const actualYield = calculateActualYield({ ...round, packedSkus: newPacking });
    const yieldDelta = actualYield - previousYield;

    const roundEdits:RecordEdit[]=[{id:round.id,before:round,after:{...round,
      packedSkus: newPacking,
      outputWeight: actualYield,
      status: 'packed',
    }}];
    const milkEdits:RecordEdit[]=[];

    const milkLot = milkLots.find(lot => lot.id === round.milkLotId);
    if (milkLot && yieldDelta !== 0) {
      const existingPool = milkLot.gheePool || {
        batchId: getGheeBatchCode(milkLot.lotCode),
        sourceButterBatchId: getButterBatchCode(milkLot.lotCode),
        milkLotId: milkLot.id,
        totalGheeProduced: 0,
        packedWeight: 0,
        availableBalance: 0,
        roundsContributed: [],
      };
      milkEdits.push({id:milkLot.id,before:milkLot,after:{...milkLot,
        gheePool: {
          ...existingPool,
          batchId: existingPool.batchId || getGheeBatchCode(milkLot.lotCode),
          sourceButterBatchId: existingPool.sourceButterBatchId || getButterBatchCode(milkLot.lotCode),
          totalGheeProduced: Math.max(0, existingPool.totalGheeProduced + yieldDelta),
          packedWeight: Math.max(0, existingPool.packedWeight + yieldDelta),
          // Available ghee is the un-packed portion of the common pool. Keep
          // it derived from the two auditable totals instead of carrying a
          // stale counter that can remain at zero after production.
          availableBalance: Math.max(
            0,
            (existingPool.totalGheeProduced + yieldDelta) - (existingPool.packedWeight + yieldDelta),
          ),
          roundsContributed: existingPool.roundsContributed.includes(round.id)
            ? existingPool.roundsContributed
            : [...existingPool.roundsContributed, round.id],
        },
      }});
    }
    const signature=JSON.stringify({round:round.id,...packingForm});
    if(gheePackingAttempt.current&&gheePackingAttempt.current.signature!==signature)throw Error('Retry the earlier packing quantities first so an uncertain save cannot be duplicated.');
    const request:StateMutation=gheePackingAttempt.current?.request||{id:uuidv4(),groups:[{key:'vejoy_productionRounds',records:roundEdits},...(milkEdits.length?[{key:'vejoy_milkLots',records:milkEdits}]:[])]};
    gheePackingAttempt.current={signature,request};
    try{await commitProductionRecords(request);}catch(error){if(!(error as {uncertain?:boolean}).uncertain)gheePackingAttempt.current=null;throw error;}
    gheePackingAttempt.current=null;

    showToast('success', `Packed: ${cases} cases + ${looseBuckets} loose buckets`);
    setShowPackingModal(false);
    setPackingForm({ sku: '', buckets: 0 });

    } catch (error) { showToast('error', error instanceof Error ? error.message : 'Save was not confirmed. Keep the form open and retry.'); } finally { pendingSaveHandlers.current.delete('handlePack'); }
  };

  const handleCloseProduction = async (roundId: string) => {
    if (pendingSaveHandlers.current.has('handleCloseProduction')) return;
    pendingSaveHandlers.current.add('handleCloseProduction');
    try {
    const round = gheeRounds.find(r => r.id === roundId);
    if (!round) return;

    const actualYield = calculateActualYield(round);
    const expectedYield = round.expectedYield || 0;
    const moistureLoss = expectedYield - actualYield;

    await updateProductionRound(roundId, {
      status: 'handed_over',
      locked: true,
      completedAt: new Date().toISOString(),
      outputWeight: actualYield,
    });

    showToast('success', `Production closed. Moisture loss: ${moistureLoss.toFixed(2)} kg`);

    } catch (error) { showToast('error', error instanceof Error ? error.message : 'Save was not confirmed. Keep the form open and retry.'); } finally { pendingSaveHandlers.current.delete('handleCloseProduction'); }
  };

  const openPacking = (roundId: string) => {
    setSelectedRound(roundId);
    setPackingForm({ sku: '', buckets: 0 });
    setShowPackingModal(true);
  };

  const closePacking = () => {
    setShowPackingModal(false);
    setPackingForm({ sku: '', buckets: 0 });
  };

  const getActionButtons = (round: any) => {
    const buttons = [];

    if (round.status === 'scheduled') {
      buttons.push(
        <button
          key="select_butter"
          onClick={async () => { try { await handleStatusChange(round.id, 'butter_selected'); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }}
          className="px-3 py-1.5 bg-amber-500 text-white rounded text-xs font-medium hover:bg-amber-600"
        >
          Select Butter
        </button>
      );
    } else if (round.status === 'butter_selected') {
      buttons.push(
        <button
          key="add_af_oil"
          onClick={() => setAfOilRoundId(round.id)}
          className="px-3 py-1.5 bg-orange-500 text-white rounded text-xs font-medium hover:bg-orange-600"
        >
          Add AF Oil
        </button>
      );
    } else if (round.status === 'af_oil_added') {
      buttons.push(
        <button
          key="start_cooking"
          onClick={async () => { try { await handleStatusChange(round.id, 'cooking'); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }}
          className="px-3 py-1.5 bg-red-500 text-white rounded text-xs font-medium hover:bg-red-600"
        >
          Start Cooking
        </button>
      );
    } else if (round.status === 'cooking') {
      buttons.push(canRunSupervisorCheck ? (
        <button
          key="supervisor_check"
          onClick={async () => { try { await handleSupervisorCheck(round.id); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }}
          className="flex items-center gap-1 px-3 py-1.5 bg-purple-500 text-white rounded text-xs font-medium hover:bg-purple-600"
        >
          <CheckCircle2 className="w-3 h-3" /> Supervisor Check
        </button>
      ) : (
        <span key="supervisor_check_pending" className="inline-flex items-center gap-1 rounded bg-amber-50 px-2 py-1.5 text-xs font-medium text-amber-800">
          <AlertTriangle className="h-3 w-3" /> Awaiting admin/owner supervisor check
        </span>
      ));
    } else if (round.status === 'supervisor_check') {
      buttons.push(
        <button
          key="start_packing"
          onClick={async () => { try { await handleStatusChange(round.id, 'packing'); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }}
          className="px-3 py-1.5 bg-indigo-500 text-white rounded text-xs font-medium hover:bg-indigo-600"
        >
          Start Packing
        </button>
      );
    } else if (round.status === 'packing') {
      buttons.push(
        <button
          key="pack"
          onClick={() => openPacking(round.id)}
          className="flex items-center gap-1 px-3 py-1.5 bg-emerald-500 text-white rounded text-xs font-medium hover:bg-emerald-600"
        >
          <Package className="w-3 h-3" /> Record Packing
        </button>
      );
    } else if (round.status === 'packed') {
      buttons.push(
        <button
          key="add_packing"
          onClick={() => openPacking(round.id)}
          className="flex items-center gap-1 px-3 py-1.5 bg-indigo-600 text-white rounded text-xs font-medium hover:bg-indigo-700"
        >
          <Plus className="w-3 h-3" /> Add Packing
        </button>,
        <button
          key="close"
          onClick={async () => { try { await handleCloseProduction(round.id); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }}
          className="flex items-center gap-1 px-3 py-1.5 bg-emerald-700 text-white rounded text-xs font-medium hover:bg-emerald-800"
        >
          <CheckCircle2 className="w-3 h-3" /> Close Production
        </button>
      );
    }

    // Discard button (available until handed_over)
    if (round.status !== 'handed_over' && round.status !== 'discarded') {
      buttons.push(
        <button
          key="discard"
          onClick={() => {
            setSelectedRound(round.id);
            setShowDiscardModal(true);
          }}
          className="flex items-center gap-1 px-3 py-1.5 bg-red-600 text-white rounded text-xs font-medium hover:bg-red-700"
        >
          <XCircle className="w-3 h-3" /> Discard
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
          <h3 className="text-lg font-bold text-slate-900">Ghee Production</h3>
          <p className="text-sm text-slate-500">
            Butter + AF Oil → Ghee (70% yield)
          </p>
        </div>
        <div className="flex gap-2">
          <button
            onClick={openNewRound}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium bg-emerald-600 text-white hover:bg-emerald-700"
          >
            <Plus className="w-4 h-4" /> New Round
          </button>
        </div>
      </div>

      {gheeRounds.some(round => round.afOilRecord?.approvalStatus === 'pending') && <section aria-label="Pending AF oil reviews" className="rounded-xl border border-amber-300 bg-amber-50 p-3">
        <h4 className="text-sm font-semibold text-amber-950">AF oil changes awaiting owner/admin approval</h4>
        <div className="mt-2 flex flex-wrap gap-2">{gheeRounds.filter(round => round.afOilRecord?.approvalStatus === 'pending').map(round => <button key={round.id} onClick={() => setAfOilRoundId(round.id)} className="rounded-lg border border-amber-300 bg-white px-3 py-2 text-xs font-semibold text-amber-900">{canRunSupervisorCheck ? 'Review' : 'View'} {round.batchCode}/R{round.roundNumber} · {round.afOilRecord!.actualKg.toFixed(3)} kg</button>)}</div>
      </section>}

      {scopedMilkLot && <section aria-label="Butter source balance" className="rounded-xl border border-amber-200 bg-amber-50 p-4">
        <h4 className="text-sm font-semibold text-amber-900">Source butter · Milk lot {scopedMilkLot.lotCode}</h4>
        <div className="mt-2 grid grid-cols-3 gap-3 text-xs text-slate-700">
          <div>Butter produced<strong className="mt-1 block text-sm">{scopedButterProduced.toFixed(2)} kg</strong></div>
          <div>Butter recorded into ghee<strong className="mt-1 block text-sm">{scopedButterUsed.toFixed(2)} kg</strong></div>
          <div>Unblended butter available<strong className="mt-1 block text-sm text-emerald-700">{getAvailableButter(scopedButterSource).toFixed(2)} kg</strong></div>
        </div>
      </section>}
      {scopedMilkLot && scopedMilkLot.gheePool && (
        <div className="bg-gradient-to-r from-yellow-50 to-amber-50 border border-yellow-200 rounded-xl p-4">
          <h4 className="text-sm font-semibold text-amber-900 mb-3">🫙 Common Ghee Pool · Milk lot {scopedMilkLot.lotCode}</h4>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {[scopedMilkLot].map(lot => {
              const pool = lot.gheePool!;
              return (
                <div key={lot.id} className="bg-white rounded-lg p-3 border border-amber-100">
                  <div className="flex items-center justify-between mb-2">
                    <div>
                      <span className="text-sm font-bold text-slate-900">{pool.batchId}</span>
                      <span className="block text-[11px] text-slate-500">From {pool.sourceButterBatchId}</span>
                    </div>
                    <span className="text-xs text-amber-700">{pool.roundsContributed.length} rounds</span>
                  </div>
                  <div className="space-y-1 text-xs">
                    <div className="flex justify-between"><span className="text-slate-600">Produced:</span><span className="font-medium text-slate-900">{pool.totalGheeProduced.toFixed(2)} kg</span></div>
                    <div className="flex justify-between"><span className="text-slate-600">Packed:</span><span className="font-medium text-orange-600">{pool.packedWeight.toFixed(2)} kg</span></div>
                    <div className="flex justify-between border-t border-slate-200 pt-1"><span className="text-slate-700 font-medium">Available:</span><span className="font-bold text-emerald-600">{pool.availableBalance.toFixed(2)} kg</span></div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Production Board */}
      <div className="space-y-4">
        {Object.entries(groupedByDate).map(([roundDate, rounds]) => {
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
                      <div className="text-sm font-semibold text-slate-900">Ghee rounds · {formatRoundDate(roundDate)}</div>
                      <div className="text-xs text-slate-500">Date-based production record</div>
                    </div>
                  </div>
                  <span className="text-xs text-slate-500">{rounds.length} round{rounds.length !== 1 ? 's' : ''}</span>
                </div>
              </div>

              {/* Rounds Table */}
              {rounds.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-slate-100">
                      <th className="px-4 py-2 text-left font-medium text-slate-500 text-xs uppercase tracking-wide w-36">Batch ID</th>
                      <th className="px-4 py-2 text-left font-medium text-slate-500 text-xs uppercase tracking-wide">Status</th>
                      <th className="px-4 py-2 text-left font-medium text-slate-500 text-xs uppercase tracking-wide w-20">Butter</th>
                      <th className="px-4 py-2 text-left font-medium text-slate-500 text-xs uppercase tracking-wide w-20">AF Oil</th>
                      <th className="px-4 py-2 text-left font-medium text-slate-500 text-xs uppercase tracking-wide w-20">Expected</th>
                      <th className="px-4 py-2 text-left font-medium text-slate-500 text-xs uppercase tracking-wide w-20">Actual</th>
                      <th className="px-4 py-2 text-left font-medium text-slate-500 text-xs uppercase tracking-wide">Packed</th>
                      <th className="px-4 py-2 text-left font-medium text-slate-500 text-xs uppercase tracking-wide">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-50">
                    {rounds.map((round) => (
                      <tr key={round.id} className="hover:bg-slate-50/50">
                        <td className="px-4 py-3">
                          <div className="font-mono text-xs font-bold text-slate-900">
                            {round.batchCode || getGheeBatchCode(round.milkLotCode || 'EXTERNAL')}/R{round.roundNumber}
                          </div>
                          <div className="text-[11px] text-slate-500 mt-1">
                            Source: {round.sourceCreamLotId
                              ? `${creamLots.find(cream => cream.id === round.sourceCreamLotId)?.lotCode || round.sourceBatchCode || 'Purchased cream'} (external cream)`
                              : round.milkLotCode || 'Milk lot not linked'}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium text-white ${gheeStatusColors[round.status as GheeStatus]}`}>
                            {gheeStatusLabels[round.status as GheeStatus]}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-slate-600 text-xs">
                          <div>{round.butterInput || '—'} kg</div>
                          {(round.butterOverdrawKg || 0) > 0 && (
                            <div className="mt-1 inline-flex items-center gap-1 rounded bg-amber-50 px-1.5 py-1 text-[10px] font-medium text-amber-800" title="Physical butter input exceeded the app's recorded source balance">
                              <AlertTriangle size={12} /> {round.butterOverdrawKg!.toFixed(2)} kg awaiting butter entry / allocation
                            </div>
                          )}
                          {round.butterSettlementHistory && (
                            <details className="mt-2 min-w-[180px] max-w-[240px] whitespace-normal break-words rounded border border-emerald-200 bg-emerald-50 p-2 text-[11px] text-emerald-900">
                              <summary className="cursor-pointer font-semibold">Late butter matched: {Object.values(round.butterSettlementHistory).reduce((sum, item) => sum + item.matchedKg, 0).toFixed(2)} kg</summary>
                              {Object.values(round.butterSettlementHistory).map(item => <div key={item.id} className="mt-2">
                                <p>{item.matchedKg.toFixed(2)} kg · {new Date(item.recordedAt).toLocaleString('en-ZA', { timeZone: 'Africa/Johannesburg' })} SAST · {item.recordedBy}</p>
                                <p>Outstanding {item.pendingBeforeKg.toFixed(2)} → {item.pendingAfterKg.toFixed(2)} kg</p>
                                {item.allocations.map((allocation, i) => <p key={`${allocation.id}-${i}`}>{productionRounds.find(source => source.id === allocation.id)?.batchCode || allocation.id}: {allocation.quantityKg.toFixed(2)} kg</p>)}
                              </div>)}
                            </details>
                          )}
                        </td>
                        <td className="px-4 py-3 text-slate-600 text-xs">
                          <div>{round.afOilInput?.toFixed(2) ?? '—'} kg</div>
                          {round.afOilRecord ? <p className={`mt-1 text-[10px] ${['pending', 'rejected'].includes(round.afOilRecord.approvalStatus) ? 'font-semibold text-amber-800' : 'text-emerald-700'}`}>{afOilApprovalLabels[round.afOilRecord.approvalStatus]}</p>
                            : <p className="mt-1 text-[10px] text-slate-500">{round.afOilConfirmationRequired ? 'Recommended · not yet confirmed' : 'Legacy · not separately confirmed'}</p>}
                          <button onClick={() => setAfOilRoundId(round.id)} className="mt-1 rounded border border-orange-200 px-2 py-1 text-[10px] font-semibold text-orange-800">{round.afOilRecord?.approvalStatus === 'pending' && canRunSupervisorCheck ? 'Review AF oil' : round.afOilRecord ? 'AF oil details' : 'Confirm AF oil'}</button>
                        </td>
                        <td className="px-4 py-3 text-slate-600 text-xs">{round.expectedYield?.toFixed(2) || '—'} kg</td>
                        <td className="px-4 py-3 text-slate-600 text-xs">
                          {round.outputWeight > 0 ? `${round.outputWeight.toFixed(2)} kg` : '—'}
                        </td>
                        <td className="px-4 py-3">
                          {round.packedSkus && round.packedSkus.length > 0 ? (
                            <div className="text-xs">
                              {round.packedSkus.map((p: any, i: number) => (
                                <div key={i}>{p.sku}: {p.cases}c + {p.loose}l</div>
                              ))}
                            </div>
                          ) : '—'}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex gap-1 flex-wrap">
                            {getActionButtons(round)}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              ) : (
                <div className="p-6 text-center text-slate-400 text-sm">
                No rounds on this date yet. <button onClick={openNewRound} className="text-emerald-600 hover:text-emerald-700 font-medium">Add a round →</button>
                </div>
              )}
            </div>
          );
        })}

        {gheeRounds.length === 0 && (
          <div className="bg-white rounded-xl border border-slate-200 p-8 text-center">
            <p className="text-slate-500">No ghee rounds are recorded for milk lot {scopedMilkLot?.lotCode || 'the selected lot'} or purchased cream yet. Create a round to begin.</p>
          </div>
        )}
      </div>

      {/* Modals */}
      {/* New Round Modal */}
      <Modal isOpen={showNewRoundModal} onClose={() => { if (!creatingRound.current) setShowNewRoundModal(false); }} title="Create New Ghee Round">
        <div className="space-y-4">
          <div>
            <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Production date</label>
            <input
              type="date"
              value={newRound.roundDate}
              onChange={(e) => {
                const roundDate = e.target.value;
                const existingRounds = gheeRounds.filter(r => getRoundDate(r) === roundDate);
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
          <div>
            <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Butter Source</label>
            <select
              value={newRound.butterSource}
              onChange={(e) => setNewRound({ ...newRound, butterSource: e.target.value, butterInput: 0 })}
              className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white"
            >
              <option value="">Select butter source</option>
              <optgroup label="Butter from milk-lot cream">
              {milkLots.map(lot => {
                const source = `milk:${lot.id}`;
                const availableButter = getAvailableButter(source);
                return (
                  <option key={source} value={source}>
                    {lot.lotCode} - {availableButter.toFixed(2)} kg butter available
                  </option>
                );
              })}
              </optgroup>
              <optgroup label="Butter from purchased cream">
              {creamLots.map(cream => {
                const source = `cream:${cream.id}`;
                const availableButter = getAvailableButter(source);
                return (
                  <option key={source} value={source}>
                    {cream.lotCode} · {cream.supplier} - {availableButter.toFixed(2)} kg butter available
                  </option>
                );
              })}
              </optgroup>
            </select>
          </div>
          {newRound.butterSource && (
            <div>
              <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Butter Input (kg)</label>
              <input
                type="number"
              value={newRound.butterInput || ''}
                onChange={(e) => setNewRound({ ...newRound, butterInput: parseFloat(e.target.value) || 0 })}
                className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm"
                step="0.1"
                min="0"
              />
              <p className="text-xs text-slate-500 mt-1">
                App-recorded balance: {getAvailableButter(newRound.butterSource).toFixed(2)} kg. Enter the physical amount used; any excess is saved and flagged for reconciliation.
              </p>
              {newRound.butterInput > getAvailableButter(newRound.butterSource) && (
                <p className="mt-2 flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs font-medium text-amber-900">
                  <AlertTriangle size={14} /> This will record {newRound.butterInput.toFixed(2)} kg production and flag {(newRound.butterInput - getAvailableButter(newRound.butterSource)).toFixed(2)} kg above the app balance for review.
                </p>
              )}
            </div>
          )}
          {newRound.butterInput > 0 && (
            <div className="bg-amber-50 border border-amber-200 rounded-lg p-3">
              <p className="text-xs font-medium text-amber-900 mb-2">Recipe Calculation:</p>
              <div className="space-y-1 text-xs text-amber-800">
                <div className="flex justify-between">
                  <span>Butter:</span>
                  <span className="font-medium">{newRound.butterInput.toFixed(2)} kg</span>
                </div>
                <div className="flex justify-between">
                  <span>AF Oil (auto):</span>
                  <span className="font-medium">{calculateAFOil(newRound.butterInput).toFixed(2)} kg</span>
                </div>
                <div className="flex justify-between border-t border-amber-300 pt-1">
                  <span>Total Input:</span>
                  <span className="font-medium">{(newRound.butterInput + calculateAFOil(newRound.butterInput)).toFixed(2)} kg</span>
                </div>
                <div className="flex justify-between">
                  <span>Expected Yield (70%):</span>
                  <span className="font-bold text-emerald-600">{calculateExpectedYield(newRound.butterInput + calculateAFOil(newRound.butterInput)).toFixed(2)} kg</span>
                </div>
              </div>
            </div>
          )}
          <div>
            <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Team (optional)</label>
            <input
              type="text"
              value={newRound.team}
              onChange={(e) => setNewRound({ ...newRound, team: e.target.value })}
              className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm"
              placeholder="Optional team or operator names"
            />
          </div>
          <div className="flex gap-2 pt-2">
            <button
              onClick={handleCreateRound}
              disabled={isCreatingRound}
              className="flex-1 px-4 py-2.5 bg-emerald-600 text-white rounded-lg text-sm font-medium hover:bg-emerald-700"
            >
              {isCreatingRound ? 'Saving…' : 'Create Round'}
            </button>
            <button
              onClick={() => setShowNewRoundModal(false)}
              disabled={isCreatingRound}
              className="px-4 py-2.5 bg-slate-100 text-slate-700 rounded-lg text-sm font-medium hover:bg-slate-200"
            >
              Cancel
            </button>
          </div>
        </div>
      </Modal>

      {/* Packing Modal */}
      <Modal isOpen={showPackingModal} onClose={closePacking} title="Add Ghee Packing">
        <div className="space-y-4">
          <div>
            <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">SKU</label>
            <select
              value={packingForm.sku}
              onChange={(e) => setPackingForm({ ...packingForm, sku: e.target.value })}
              className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white"
            >
              <option value="">Select SKU</option>
              {gheeSkuDefinitions.map(definition => (
                <option key={definition.sku} value={definition.sku}>
                  {definition.productName} ({definition.bucketsPerCase} buckets/case = {(definition.bucketsPerCase * definition.unitWeightKg).toFixed(1)} kg)
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Number of Buckets</label>
            <input
              type="number"
              value={packingForm.buckets || ''}
              onChange={(e) => setPackingForm({ ...packingForm, buckets: parseInt(e.target.value) })}
              className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm"
              min="0"
            />
          </div>
          {selectedPackingDefinition && packingForm.buckets > 0 && (
            <div className="bg-slate-50 rounded-lg p-3">
              <p className="text-xs text-slate-600">
                <strong>Packing Preview:</strong>
              </p>
              <p className="text-sm font-medium text-slate-900 mt-1">
                {packingForm.buckets} buckets = {Math.floor(packingForm.buckets / selectedPackingDefinition.bucketsPerCase)} cases + {packingForm.buckets % selectedPackingDefinition.bucketsPerCase} loose buckets
              </p>
              <p className="text-xs text-slate-500 mt-1">
                Total weight: {(packingForm.buckets * selectedPackingDefinition.unitWeightKg).toFixed(2)} kg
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
              onClick={closePacking}
              className="px-4 py-2.5 bg-slate-100 text-slate-700 rounded-lg text-sm font-medium hover:bg-slate-200"
            >
              Cancel
            </button>
          </div>
        </div>
      </Modal>

      {afOilRound && <GheeAfOilModal key={afOilRound.id} round={afOilRound} role={currentRole} onClose={() => setAfOilRoundId(null)} />}

      {/* Discard Modal */}
      <Modal isOpen={showDiscardModal} onClose={() => setShowDiscardModal(false)} title="Discard Ghee Round">
        <div className="space-y-4">
          <div className="bg-red-50 border border-red-200 rounded-lg p-3">
            <p className="text-xs text-red-800">
              <strong>Warning:</strong> This will lock the round and mark it as discarded. This action cannot be undone.
            </p>
          </div>
          <div>
            <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Reason for Discard</label>
            <textarea
              value={discardForm.reason}
              onChange={(e) => setDiscardForm({ ...discardForm, reason: e.target.value })}
              className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm"
              rows={3}
              placeholder="e.g., Spoiled, Contaminated, Quality issue"
            />
          </div>
          <div>
            <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Responsible Person</label>
            <input
              type="text"
              value={discardForm.responsible}
              onChange={(e) => setDiscardForm({ ...discardForm, responsible: e.target.value })}
              className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm"
              placeholder="Supervisor name"
            />
          </div>
          <div className="flex gap-2 pt-2">
            <button
              onClick={handleDiscard}
              className="flex-1 px-4 py-2.5 bg-red-600 text-white rounded-lg text-sm font-medium hover:bg-red-700"
            >
              Discard Round
            </button>
            <button
              onClick={() => setShowDiscardModal(false)}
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
