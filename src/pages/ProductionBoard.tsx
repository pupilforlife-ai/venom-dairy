import {useRef as useSaveOperationRef} from 'react';
import { PaneerCountdown } from '../components/PaneerCountdown';
import { formatCountdownTime as formatTime } from '../lib/paneerCountdown';
import { PaneerBoardView, usePhonePaneerBoard } from '../components/PaneerBoardView';
import PaneerScrambleReconciliation from '../traceability/PaneerScrambleReconciliation';
import { loosePackingBalance } from '../traceability/mixedPaneerCases';
import { correctMixedSourceStock,hasMixedCaseSourceHistory } from '../traceability/mixedCaseStock';
import { packingSourceKey } from '../traceability/mixedPaneerCases';
import PaneerAfterCutting from '../traceability/PaneerAfterCutting';
import PaneerTrayRetentionPanel from '../traceability/PaneerTrayRetentionPanel';
import RoundTrayStatus from '../traceability/RoundTrayStatus';
import { cuttingStorageDefaults } from '../traceability/paneerStorage';
import RoundLooseStatus from '../traceability/RoundLooseStatus';
import MixedPaneerCases from '../traceability/MixedCasePanel';
import PaneerCutDetailsForm from '../traceability/PaneerCutDetailsForm';
import { emptyRoundTrace } from '../traceability/domain';
import { cuttingSaveDecision, retentionPacketBatchCode, validatePaneerCutting } from '../traceability/paneerJourney';
import PaneerTraceReview from '../traceability/PaneerTraceReview';
import PaneerBagStatus from '../traceability/PaneerBagStatus';
import PackingLabelPreview from '../traceability/PackingLabelPreview';
import { labelsForPacking } from '../traceability/labels';
import {roundLossReviewWaived} from '../traceability/lossAmnesty';
import { useTraceability } from '../traceability/useTraceability';
import { Fragment, useMemo, useState, useEffect, useRef } from 'react';
import {
  Filter,
  Plus,
  CheckCircle2,
  Circle,
  Lock,
  Users,
  Clock,
  Square,
  Scissors,
  Package,
  AlertTriangle,
  Timer,
  ChevronDown,
  ChevronUp,
  History,
  Trash2,
  XCircle,
  ArrowLeftRight,
  Download,
} from 'lucide-react';
import { useApp } from '../store/AppContext';
import { useToast } from '../components/Toast';
import { Modal } from '../components/Modal';
import { PaneerRecipePanel } from '../components/PaneerRecipePanel';
import { statusFlow, statusLabels, statusColors, CipRecord, PackedSku, ProductionRound } from '../data/mockData';
import { CipChecklistStep, dailyCipChecklist, dailyCipSteps, weeklyAcidCipChecklist, weeklyAcidCipSteps } from '../data/cip';
import { getAllowedPaneerSkus, getDefaultPaneerCaseWeightKg, getPaneerPackWeight, paneerSkuByCode } from '../data/skuConfig';
import { reconcileFinishedStock } from '../lib/finishedStock';
import { calculatePaneerRemainingBalance, getPaneerRoundRemainingBalance } from '../lib/paneerBalance';
import { useSupabaseState } from '../hooks/useSupabaseState';
import { exportProductionBoardWorkbook } from '../lib/operationalExports';
import { buildProductionRoundHistory, formatRoundHistoryTime } from '../lib/productionRoundHistory';
import { getProductionRoundTypeChangeConflict } from '../lib/productionRoundTypeChange';
import HalloumiTab from './HalloumiTab';
import AmassiTab from './AmassiTab';
import ButterTab from './ButterTab';
import GheeTab from './GheeTab';
import CrumbingTab, { type CrumbingBatch } from './CrumbingTab';
import BreadsTab from './BreadsTab';

const emptyPackForm = { sku: '', cases: 0, caseWeightKg: 0, loose: 0, looseWeightKg: 0, weightKg: 0, reason: '' };

function roundToTwo(value: number) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function roundDisplayCode(round: { type: string; shiftNumber: number; roundNumber: number }) {
  const prefix = round.type === 'Halloumi' ? 'HAL' : 'PAN';
  return `${prefix} S${round.shiftNumber}/R${round.roundNumber}`;
}

function packingDetailsForAudit(pack: PackedSku) {
  if (pack.weightKg !== undefined) return `${pack.sku} · ${pack.weightKg.toFixed(2)} kg`;
  if (pack.looseWeightKg !== undefined) return `${pack.sku} · ${pack.cases} cases × ${(pack.caseWeightKg ?? getDefaultPaneerCaseWeightKg(paneerSkuByCode[pack.sku])).toFixed(2)} kg/case + ${pack.looseWeightKg.toFixed(2)} kg loose`;
  return `${pack.sku} · ${pack.cases} cases + ${pack.loose || 0} loose`;
}

/**
 * Older records did not copy the actor onto packedSkus, but their append-only
 * round history still contains the packing event. Use an exact details match
 * as a safe fallback, including an occurrence count for repeated SKU entries.
 */
function getPackingAuditEvent(round: Pick<ProductionRound, 'packedSkus' | 'historyEvents'>, packIndex: number) {
  const pack = round.packedSkus?.[packIndex];
  if (!pack) return undefined;
  const details = packingDetailsForAudit(pack);
  const packingEvents = (round.historyEvents || []).filter(event =>
    (event.type === 'packing_recorded' || event.type === 'packing_corrected')
    && event.details.startsWith(details),
  );
  const occurrence = (round.packedSkus || []).slice(0, packIndex).filter(item => packingDetailsForAudit(item) === details).length;
  return packingEvents[occurrence];
}

function StatusPipeline({ currentStatus }: { currentStatus: string }) {
  const currentIndex = currentStatus === 'handed_over'
    ? statusFlow.indexOf('packed')
    : currentStatus === 'chiller_storage'
    ? statusFlow.indexOf('cut')
    : statusFlow.indexOf(currentStatus as typeof statusFlow[number]);
  return (
    <div className="production-board-mobile-pipeline flex items-center gap-1.5" title={statusLabels[currentStatus]}>
      {statusFlow.map((step, i) => (
        <div key={step} className="production-board-pipeline-step flex items-center">
          <div className={`production-board-pipeline-dot w-3.5 h-3.5 rounded-full ring-1 ring-white shadow-sm ${i <= currentIndex ? statusColors[step] : 'bg-slate-200'}`} title={statusLabels[step]} />
          {i < statusFlow.length - 1 && <div className={`production-board-pipeline-connector w-3 h-1 rounded-full ${i < currentIndex ? statusColors[step] : 'bg-slate-200'}`} />}
        </div>
      ))}
    </div>
  );
}

function CipAuditChecklist({ title, steps, completedSteps }: { title: string; steps: CipChecklistStep[]; completedSteps: string[] }) {
  return (
    <div className="space-y-2">
      <p className="text-xs font-medium text-slate-600 uppercase tracking-wide">{title}</p>
      {steps.map(step => {
        const complete = completedSteps.includes(step.id);
        return (
          <div key={step.id} className={`flex items-start gap-2 rounded-lg border p-2.5 text-sm ${complete ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-slate-200 bg-slate-50 text-slate-600'}`}>
            {complete ? <CheckCircle2 className="w-4 h-4 mt-0.5 flex-shrink-0" /> : <Circle className="w-4 h-4 mt-0.5 flex-shrink-0" />}
            <span>{step.label}{step.required === false ? ' (optional)' : ''}</span>
          </div>
        );
      })}
    </div>
  );
}

function cipCycleLabel(record: CipRecord) {
  if (record.frequency === 'weekly') return 'Weekly SH8000 + Scale Bright';
  if (record.cycle === 'acid') return 'Scale Bright acid cycle';
  if (record.cycle === 'caustic') return 'Caustic cycle';
  return 'SH8000 cycle';
}

export default function ProductionBoard() {
  const pendingSaveHandlers = useSaveOperationRef(new Set<string>());
  const phoneBoard = usePhonePaneerBoard();
  const {state:traceState}=useTraceability();
  const { 
    productionRounds, productionShifts, intermediateLots, milkLots, finishedStock,
    cipRecords,
    advanceRoundStatus, updateProductionRound, recordProductionRoundActivity, commitPaneerPacking, addProductionRound, createProductionRound,
    addProductionShift, updateProductionShift, addIntermediateLot, updateIntermediateLot,
    cancelProductionRound, addWasteEvent, requestProductionRoundTypeChange, reviewProductionRoundTypeChange,
    addFinishedStock, updateFinishedStock, addCipRecord, updateCipRecord
  } = useApp();
  const { showToast } = useToast();
  const [crumbingBatches, setCrumbingBatches] = useSupabaseState<CrumbingBatch[]>('vejoy_crumbingBatches', []);
  const [isExporting, setIsExporting] = useState(false);
  const currentRole = typeof window === 'undefined' ? '' : window.localStorage.getItem('vejoy_user_role')?.toLowerCase() || '';
  const currentActor = typeof window === 'undefined'
    ? 'System'
    : window.localStorage.getItem('vejoy_user_username') || currentRole || 'User';
  const reconciledFinishedStock = useMemo(
    () => reconcileFinishedStock(productionRounds, finishedStock),
    [productionRounds, finishedStock],
  );
  const canForceStage = currentRole === 'admin' || currentRole === 'owner';
  const canRequestTypeChange = ['staff', 'admin', 'owner'].includes(currentRole);
  const canEditCream = canForceStage;
  const isOwner = currentRole === 'owner';
  const editableStageOptions = [...statusFlow, 'chiller_storage', 'spp_pending', 'pan111_pending', 'spoilage_pending', 'spoiled', 'cancelled'] as string[];
  
  const [activeTab, setActiveTab] = useState<'paneer' | 'halloumi' | 'amassi' | 'butter' | 'ghee' | 'crumbing' | 'breads'>('paneer');
  const [filters, setFilters] = useState({ milkLot: '', status: 'all', type: 'all', shift: 'all', balance: 'all', workflow: 'all', query: '' });
  const [showFilters, setShowFilters] = useState(false);
  const [selectedRound, setSelectedRoundState] = useState<string | null>(null);
  const paneerFormAttempts=useRef<Record<string,{operationId:string;expectedRound:ProductionRound}>>({});
  const rememberPaneerForm=(id:string)=>{const round=productionRounds.find(r=>r.id===id);if(round)paneerFormAttempts.current[id]={operationId:crypto.randomUUID(),expectedRound:round};};
  const setSelectedRound=(id:string|null)=>{if(id)rememberPaneerForm(id);setSelectedRoundState(id);};
  const [showNewRoundModal, setShowNewRoundModal] = useState(false);
  const [showNewShiftModal, setShowNewShiftModal] = useState(false);
  const [showDailyCipModal, setShowDailyCipModal] = useState(false);
  const [dailyCipShiftId, setDailyCipShiftId] = useState<string | null>(null);
  const [dailyCipMode, setDailyCipMode] = useState<'complete' | 'handover' | 'resume'>('complete');
  const [dailyCipRecordId, setDailyCipRecordId] = useState<string | null>(null);
  const [dailyCipHandoverToShiftId, setDailyCipHandoverToShiftId] = useState('');
  const [dailyCipHandoverToShiftNumber, setDailyCipHandoverToShiftNumber] = useState('');
  const [showCipDetailsModal, setShowCipDetailsModal] = useState(false);
  const [selectedCipRecordId, setSelectedCipRecordId] = useState<string | null>(null);
  const [showCutModal, setShowCutModal] = useState(false);
  const packingCorrectionQuote=useRef<string|null>(null);
  const [showPackModal, setShowPackModal] = useState(false);
  const [isSavingPacking, setIsSavingPacking] = useState(false);
  const packingInFlight = useRef(false);
  const packingAttempt = useRef<{ fingerprint: string; id: string } | null>(null);
  const [showPan111Modal, setShowPan111Modal] = useState(false);
  const [showCreamModal, setShowCreamModal] = useState(false);
  const [showCreamDetailsModal, setShowCreamDetailsModal] = useState(false);
  const [creamEditRoundId, setCreamEditRoundId] = useState<string | null>(null);
  const [showTemperatureModal, setShowTemperatureModal] = useState(false);
  const [showSppModal, setShowSppModal] = useState(false);
  const [showSpoilageModal, setShowSpoilageModal] = useState(false);
  const [showTypeChangeModal, setShowTypeChangeModal] = useState(false);
  const [typeChangeRoundId, setTypeChangeRoundId] = useState<string | null>(null);
  const [typeChangeTarget, setTypeChangeTarget] = useState<'D' | 'C/S'>('D');
  const [typeChangeReason, setTypeChangeReason] = useState('');
  const [typeChangeReviewReason, setTypeChangeReviewReason] = useState('');
  const [typeChangeConfirmed, setTypeChangeConfirmed] = useState(false);
  const [startingTemperature, setStartingTemperature] = useState<number | null>(null);
  const [selectedVat, setSelectedVat] = useState<'vat2' | 'vat3' | null>(null);
  const [collapsedShifts, setCollapsedShifts] = useState<Set<string>>(new Set());
  const [showHistoryModal, setShowHistoryModal] = useState(false);
  const [historyRoundId, setHistoryRoundId] = useState<string | null>(null);
  const [packingAuditSelection, setPackingAuditSelection] = useState<{ roundId: string; packIndex: number } | null>(null);
  const [blockWeightsRoundId, setBlockWeightsRoundId] = useState<string | null>(null);
  const [blockWeightsMode, setBlockWeightsMode] = useState<'review' | 'correct'>('review');
  const [blockWeightsDraft, setBlockWeightsDraft] = useState<number[]>([]);
  
  // Cut form state
  const [cutForm, setCutForm] = useState({
    cutBy: '',
    cuttingType: '',
    numberOfBlocks: 0,
    blockWeights: [] as number[],
  });
  const [sppForm, setSppForm] = useState({ cutBy: '', numberOfBlocks: 0, recordedWeight: 0, balanceDisposition: '', balanceWeight: 0 });
  const [spoilageForm, setSpoilageForm] = useState({ quantity: 0, unit: 'kg' as 'kg' | 'L', reason: '', notes: '', reportedBy: '' });
  
  // Pack form state
  const [packForm, setPackForm] = useState({
    sku: '',
    cases: 0,
    caseWeightKg: 0,
    loose: 0,
    looseWeightKg: 0,
    weightKg: 0,
    reason: '',
  });
  const [editingPackIndex, setEditingPackIndex] = useState<number | null>(null);
  
  // Cream form state
  const [creamForm, setCreamForm] = useState({
    numberOfBuckets: 0,
    bucketWeights: [] as number[],
    recordedBy: '',
  });
  
  // New shift form
  const [newShift, setNewShift] = useState({
    milkLotId: '',
    shiftNumber: 1,
    team: '',
    startedAt: new Date().toISOString().slice(0, 16),
    teamNotes: '',
  });

  const [dailyCipForm, setDailyCipForm] = useState({
    recordedBy: typeof window === 'undefined' ? '' : window.localStorage.getItem('vejoy_user_username') || '',
    supervisorName: '',
    supervisorConfirmed: false,
    completedSteps: [] as string[],
    notes: '',
  });
  
  // New round form
  const [newRound, setNewRound] = useState({
    shiftId: '',
    roundNumber: 1,
    type: 'D' as const,
    plannedInput: 500,
    team: '',
  });

  const newestMilkLot = [...milkLots].sort((a, b) => {
    const aDate = new Date(`${a.receiptDate}T${a.receiptTime || '00:00'}`).getTime();
    const bDate = new Date(`${b.receiptDate}T${b.receiptTime || '00:00'}`).getTime();
    return bDate - aDate;
  })[0];
  const selectedMilkLotId = filters.milkLot || newestMilkLot?.id || '';
  const activeMilkLot = milkLots.find((m) => m.id === selectedMilkLotId);
  const selectedLotCipRecords = cipRecords
    .filter(record => record.milkLotId === selectedMilkLotId)
    .sort((a, b) => new Date(b.performedAt).getTime() - new Date(a.performedAt).getTime());
  const selectedLotDailyCips = selectedLotCipRecords.filter(record => record.frequency === 'daily');
  const selectedLotWeeklyCip = selectedLotCipRecords.find(record => record.frequency === 'weekly');
  const selectedCipRecord = cipRecords.find(record => record.id === selectedCipRecordId) || null;
  const selectedLotPendingCip = selectedLotDailyCips.find(record => record.status === 'handed_over') || null;
  const dailyCipShift = productionShifts.find(shift => shift.id === dailyCipShiftId) || null;
  const dailyCipHandoverTargets = dailyCipShift
    ? productionShifts
      .filter(shift => shift.id !== dailyCipShift.id && shift.milkLotId === dailyCipShift.milkLotId && shift.shiftNumber > dailyCipShift.shiftNumber && (shift.status === 'active' || shift.status === 'scheduled'))
      .sort((a, b) => a.shiftNumber - b.shiftNumber)
    : [];
  const dailyCipNextShiftNumber = dailyCipShift ? dailyCipShift.shiftNumber + 1 : null;

  const pendingCipForShift = (shift: typeof productionShifts[number]) => cipRecords.find(record =>
    record.frequency === 'daily' &&
    record.status === 'handed_over' &&
    record.milkLotId === shift.milkLotId &&
    (record.handoverToShiftId === shift.id || record.handoverToShiftNumber === shift.shiftNumber)
  );

  const hasResolvedCipForShift = (shift: typeof productionShifts[number]) => cipRecords.some(record =>
    record.frequency === 'daily' &&
    record.status !== 'handed_over' &&
    (record.shiftId === shift.id || record.completionShiftId === shift.id)
  ) || cipRecords.some(record =>
    record.frequency === 'daily' &&
    record.status === 'handed_over' &&
    record.shiftId === shift.id
  );

  useEffect(() => {
    if (selectedMilkLotId && filters.milkLot !== selectedMilkLotId) {
      setFilters(current => ({ ...current, milkLot: selectedMilkLotId, shift: 'all' }));
    }
  }, [filters.milkLot, selectedMilkLotId]);

  // Filter rounds
  const filteredRounds = productionRounds.filter((round) => {
    if (round.milkLotId !== selectedMilkLotId) return false;
    if (filters.status !== 'all' && round.status !== filters.status) return false;
    if (filters.type !== 'all' && round.type !== filters.type) return false;
    if (filters.shift !== 'all' && round.shiftId !== filters.shift) return false;
    if (filters.balance !== 'all') {
      const balance = getPaneerRoundRemainingBalance(round);
      if (filters.balance === 'balance_left' && !(balance !== undefined && balance > 0.01)) return false;
      if (filters.balance === 'overpacked' && !(balance !== undefined && balance < -0.01)) return false;
      if (filters.balance === 'fully_packed' && !((balance !== undefined && Math.abs(balance) <= 0.01) || (balance === undefined && round.status === 'packed'))) return false;
      if (filters.balance === 'no_balance' && !(balance === undefined && round.status !== 'packed')) return false;
      if (filters.balance === 'no_packing_recorded' && (round.packedSkus?.length ?? 0) > 0) return false;
    }
    if (filters.workflow !== 'all') {
      const isSpp = round.cuttingType === 'SPP pieces' || round.status === 'spp_pending' || round.sppRecordedWeight !== undefined;
      const isPan111 = round.status === 'pan111_pending' || round.pan111ApprovalStatus !== undefined || round.packedSkus?.some((pack) => pack.sku === 'PAN111');
      const isClingwrapped = round.cuttingType === 'Clingwrapped / Stored' || round.status === 'clingwrapped';
      if (filters.workflow === 'spp' && !isSpp) return false;
      if (filters.workflow === 'pan111' && !isPan111) return false;
      if (filters.workflow === 'clingwrapped' && !isClingwrapped) return false;
    }
    const query = filters.query.trim().toLowerCase();
    if (query) {
      const searchable = `${round.milkLotCode} s${round.shiftNumber}/r${round.roundNumber} ${round.type} ${round.status} ${(round.cutBy || '')} ${(round.team || []).join(' ')}`.toLowerCase();
      if (!searchable.includes(query)) return false;
    }
    return true;
  });

  // The Paneer board is intentionally limited to its two Paneer workflows.
  // Other product types have their own dedicated tabs below.
  const paneerRounds = filteredRounds.filter((round) => round.type === 'D' || round.type === 'C/S');

  // Group rounds by shift
  const groupedByShift = paneerRounds.reduce((acc, round) => {
    if (!acc[round.shiftId]) acc[round.shiftId] = [];
    acc[round.shiftId].push(round);
    return acc;
  }, {} as Record<string, typeof productionRounds>);

  // Get active shifts (latest first)
  const hasRoundFilters = filters.status !== 'all' || filters.type !== 'all' || filters.shift !== 'all' || filters.balance !== 'all' || filters.workflow !== 'all' || filters.query.trim() !== '';
  const activeShifts = productionShifts
    .filter(s => s.milkLotId === selectedMilkLotId && (groupedByShift[s.id] || (!hasRoundFilters && s.status !== 'completed')))
    .sort((a, b) => b.shiftNumber - a.shiftNumber);
  const hasSelectedLotBoard = activeShifts.length > 0;

  // Check for FIFO violations
  const frozenLots = intermediateLots
    .filter(lot => lot.storageLocation.includes('Freezer') && lot.status === 'available')
    .sort((a, b) => new Date(a.producedAt).getTime() - new Date(b.producedAt).getTime());
  
  const hasFifoViolation = frozenLots.length > 1;

  // ---- Actions ----
  const handleVatSelection = (roundId: string, vat: 'vat2' | 'vat3') => {
    setSelectedRound(roundId);
    setSelectedVat(vat);
    setShowTemperatureModal(true);
  };

  const handleRecordTemperature = async () => {
    if (pendingSaveHandlers.current.has('handleRecordTemperature')) return;
    pendingSaveHandlers.current.add('handleRecordTemperature');
    try {try {
    if (!selectedRound || startingTemperature === null || !selectedVat) {
      showToast('error', 'Please enter the starting temperature');
      return;
    }

    const round = productionRounds.find(r => r.id === selectedRound);
    if (!round) return;

    if (round.status !== 'scheduled') {
      showToast('error', 'This round has already started. Review its current record instead of starting it again.');
      return;
    }

    const occurredAt = new Date().toISOString();
    await recordProductionRoundActivity(selectedRound, {
      vat: selectedVat,
      traceabilityProductionDate: traceState.rounds[round.id]?.value.productionDate || round.traceabilityProductionDate || traceState.lots[round.milkLotId]?.value.productionDate || milkLots.find(lot=>lot.id===round.milkLotId)?.traceabilityProductionDate || undefined,
      status: 'in_production',
      actualInput: round.plannedInput,
      startingTemperature: startingTemperature
    }, {
      type: 'in_production',
      stage: 'In Production',
      occurredAt,
      details: `${selectedVat === 'vat2' ? 'Vat 2' : 'Vat 3'} · Starting temp: ${startingTemperature}°C · ${round.plannedInput} L`,
      recordedBy: currentActor,
      source: 'workflow',
    }, paneerFormAttempts.current[selectedRound]);
    showToast('success', `Started production in ${selectedVat === 'vat2' ? 'Vat 2' : 'Vat 3'} at ${startingTemperature}°C`);
    setShowTemperatureModal(false);
    setStartingTemperature(null);
    setSelectedVat(null);
  }catch(error){showToast('error',(error as Error).message);}
    } finally { pendingSaveHandlers.current.delete('handleRecordTemperature'); }
  };

  const handleStartCoagulation = async (roundId: string) => {
    if (pendingSaveHandlers.current.has('handleStartCoagulation')) return;
    pendingSaveHandlers.current.add('handleStartCoagulation');
    try {try {
    await recordProductionRoundActivity(roundId, { status: 'coagulation' }, {
      type: 'coagulation', stage: 'Coagulation', details: 'Coagulation started', recordedBy: currentActor, source: 'workflow',
    });
    showToast('success', 'Started coagulation');
  }catch(error){showToast('error',(error as Error).message);}
    } finally { pendingSaveHandlers.current.delete('handleStartCoagulation'); }
  };

  const handleStartPressing = async (roundId: string) => {
    if (pendingSaveHandlers.current.has('handleStartPressing')) return;
    pendingSaveHandlers.current.add('handleStartPressing');
    try {try {
    const occurredAt = new Date().toISOString();
    await recordProductionRoundActivity(roundId, {
      status: 'pressing',
      pressingStartedAt: occurredAt
    }, {
      type: 'pressing', stage: 'Pressing', occurredAt, details: '30 min timer started', recordedBy: currentActor, source: 'workflow',
    });
    showToast('success', 'Started pressing (30 min)');
  }catch(error){showToast('error',(error as Error).message);}
    } finally { pendingSaveHandlers.current.delete('handleStartPressing'); }
  };

  const handleStartCooling = async (roundId: string, location: 'tank' | 'chiller') => {
    if (pendingSaveHandlers.current.has('handleStartCooling')) return;
    pendingSaveHandlers.current.add('handleStartCooling');
    try {try {
    const occurredAt = new Date().toISOString();
    await recordProductionRoundActivity(roundId, {
      coolingLocation: location,
      status: 'cooling',
      coolingStartedAt: occurredAt
    }, {
      type: 'cooling',
      stage: 'Cooling',
      occurredAt,
      details: location === 'tank' ? 'Cooling Tank · 90 min' : 'Chiller · 120 min',
      recordedBy: currentActor,
      source: 'workflow',
    });
    showToast('success', `Started cooling in ${location === 'tank' ? 'Cooling Tank (90min)' : 'Chiller (120min)'}`);
  }catch(error){showToast('error',(error as Error).message);}
    } finally { pendingSaveHandlers.current.delete('handleStartCooling'); }
  };

  const handleStartResting = async (roundId: string) => {
    if (pendingSaveHandlers.current.has('handleStartResting')) return;
    pendingSaveHandlers.current.add('handleStartResting');
    try {try {
    const occurredAt = new Date().toISOString();
    await recordProductionRoundActivity(roundId, {
      status: 'resting',
      restingStartedAt: occurredAt
    }, {
      type: 'resting', stage: 'Resting', occurredAt, details: '90 min timer started', recordedBy: currentActor, source: 'workflow',
    });
    showToast('success', 'Started resting (90min)');
  }catch(error){showToast('error',(error as Error).message);}
    } finally { pendingSaveHandlers.current.delete('handleStartResting'); }
  };

  const [cutTraceForm,setCutTraceForm]=useState(emptyRoundTrace().cutting);
  const [cutCheckWarning,setCutCheckWarning]=useState(false),[cutPendingAcknowledged,setCutPendingAcknowledged]=useState(false);
  const [cutSaving,setCutSaving]=useState(false);
  const cutSaveInFlight=useRef(false);

  const handleReadyForCutting = async (roundId: string) => {
    if (pendingSaveHandlers.current.has('handleReadyForCutting')) return;
    pendingSaveHandlers.current.add('handleReadyForCutting');
    try {try {
    await recordProductionRoundActivity(roundId, { status: 'ready_cutting' }, {
      type: 'ready_cutting', stage: 'Ready for Cutting', details: 'Paneer confirmed ready to cut', recordedBy: currentActor, source: 'workflow',
    });
    showToast('success', 'Ready for cutting');
  }catch(error){showToast('error',(error as Error).message);}
    } finally { pendingSaveHandlers.current.delete('handleReadyForCutting'); }
  };

  const openCutModal = (roundId: string) => {
    const round = productionRounds.find(item => item.id === roundId);
    if (!round) return;

    // Clingwrapped rounds already have their pressed-block weights recorded.
    // Reuse that record for the final-cut step instead of asking staff to
    // count and weigh the same blocks a second time.
    const isFinalCut = round.status === 'clingwrapped';
    const recordedWeights = round.storedBlockWeights?.length
      ? round.storedBlockWeights
      : round.blockWeights || [];
    setSelectedRound(roundId);
    setCutForm({
      cutBy: isFinalCut ? round.storedCutBy || round.cutBy || '' : '',
      cuttingType: '',
      numberOfBlocks: isFinalCut ? round.storedNumberOfBlocks || recordedWeights.length : 0,
      blockWeights: isFinalCut ? [...recordedWeights] : [],
    });
    setCutCheckWarning(false);setCutPendingAcknowledged(false);
    setCutTraceForm(cuttingStorageDefaults(round.milkLotCode,round.paneerCuttingDetails||traceState.rounds[round.id]?.value.cutting));
    setShowCutModal(true);
  };

  const handleCut = async (roundId: string) => {
    if (pendingSaveHandlers.current.has('handleCut')) return;
    pendingSaveHandlers.current.add('handleCut');
    try {
    try {
    if(cutSaveInFlight.current)return;
    const round = productionRounds.find(r => r.id === roundId);
    if (!round) return;

    const totalWeight = cutForm.blockWeights.reduce((sum, w) => sum + w, 0);

    if (!cutForm.cutBy || !cutForm.cuttingType || cutForm.numberOfBlocks <= 0 || totalWeight <= 0) {
      showToast('error', 'Enter cutter, cutting option, block count, and block weights');
      return;
    }

    const cuttingDetails={...cuttingStorageDefaults(round.milkLotCode,cutTraceForm),samplePacketBatchCode:cutTraceForm.samplePacketBatchCode||retentionPacketBatchCode(round,milkLots.find(l=>l.id===round.milkLotId),traceState),pendingAcknowledged:cutPendingAcknowledged};
    try {validatePaneerCutting(cuttingDetails,totalWeight);}catch(error){showToast('error',(error as Error).message);return;}
    const checkDecision=cuttingSaveDecision(cuttingDetails,cutPendingAcknowledged,'weighing');
    if(!checkDecision.canSave){setCutCheckWarning(true);return;}
    cuttingDetails.pendingAcknowledged=checkDecision.missing.length>0&&cutPendingAcknowledged;

    cutSaveInFlight.current=true;
    setCutSaving(true);
    try {
    if (cutForm.cuttingType === 'SPP pieces') {
      if (!cutForm.cutBy || cutForm.numberOfBlocks <= 0 || totalWeight <= 0) {
        showToast('error', 'Enter cutter, block count, and block weights for SPP');
        return;
      }
      await recordProductionRoundActivity(roundId, {
        status: 'spp_pending',
        cutBy: cutForm.cutBy,
        numberOfBlocks: cutForm.numberOfBlocks,
        blockWeights: cutForm.blockWeights,
        paneerCuttingDetails: cuttingDetails,
        outputWeight: totalWeight,
        cuttingType: 'SPP pieces',
      }, {
        type: 'cut',
        stage: 'Cut for SPP',
        details: `${cutForm.numberOfBlocks} blocks · ${totalWeight.toFixed(2)} kg · By ${cutForm.cutBy}`,
        recordedBy: currentActor,
        source: 'workflow',
      }, paneerFormAttempts.current[roundId]);
      setSppForm({ cutBy: cutForm.cutBy, numberOfBlocks: cutForm.numberOfBlocks, recordedWeight: 0, balanceDisposition: '', balanceWeight: 0 });
      setShowCutModal(false);
      setShowSppModal(true);
      return;
    }

    const isClingwrapStorage = cutForm.cuttingType === 'Clingwrapped / Stored';
    const isFinalCutAfterStorage = round.status === 'clingwrapped';
    if (isClingwrapStorage) {
      const occurredAt = new Date().toISOString();
      await recordProductionRoundActivity(roundId, {
        status: 'clingwrapped',
        cutBy: cutForm.cutBy,
        cuttingType: 'Clingwrapped / Stored',
        numberOfBlocks: cutForm.numberOfBlocks,
        blockWeights: cutForm.blockWeights,
        paneerCuttingDetails: cuttingDetails,
        outputWeight: totalWeight,
        remainingBalance: totalWeight,
        storedCutBy: cutForm.cutBy,
        storedNumberOfBlocks: cutForm.numberOfBlocks,
        storedBlockWeights: cutForm.blockWeights,
        storedOutputWeight: totalWeight,
        clingwrappedAt: occurredAt,
      }, {
        type: 'clingwrapped',
        stage: 'Clingwrapped / Stored',
        occurredAt,
        details: `${cutForm.numberOfBlocks} blocks · ${totalWeight.toFixed(2)} kg · By ${cutForm.cutBy}`,
        recordedBy: currentActor,
        source: 'workflow',
      }, paneerFormAttempts.current[roundId]);
      showToast('success', `Stored ${cutForm.numberOfBlocks} clingwrapped blocks (${totalWeight.toFixed(2)} kg)`);
      setShowCutModal(false);
      setCutForm({ cutBy: '', cuttingType: '', numberOfBlocks: 0, blockWeights: [] });
      return;
    }
    
    await recordProductionRoundActivity(roundId, {
      status: 'cut',
      cutBy: cutForm.cutBy,
      cuttingType: cutForm.cuttingType,
      numberOfBlocks: cutForm.numberOfBlocks,
      blockWeights: cutForm.blockWeights,
      paneerCuttingDetails: cuttingDetails,
      outputWeight: totalWeight,
      remainingBalance: totalWeight,
      ...(isFinalCutAfterStorage ? {
        // Keep the original large-block record for audit/review after final cutting.
        storedBlockWeights: round.storedBlockWeights || round.blockWeights,
        storedNumberOfBlocks: round.storedNumberOfBlocks || round.numberOfBlocks,
        storedCutBy: round.storedCutBy || round.cutBy,
        storedOutputWeight: round.storedOutputWeight || round.outputWeight,
      } : {}),
    }, {
      type: 'cut',
      stage: isFinalCutAfterStorage ? 'Final Cut' : 'Cut',
      details: `${cutForm.cuttingType} · ${cutForm.numberOfBlocks} blocks · ${totalWeight.toFixed(2)} kg · By ${cutForm.cutBy}`,
      recordedBy: currentActor,
      source: 'workflow',
    }, paneerFormAttempts.current[roundId]);

    showToast('success', `Cut recorded: ${cutForm.numberOfBlocks} blocks, ${totalWeight.toFixed(2)} kg`);
    setShowCutModal(false);
    setCutForm({ cutBy: '', cuttingType: '', numberOfBlocks: 0, blockWeights: [] });
    } catch(error) {
      showToast('error',(error as Error).message||'Cutting was not confirmed. Check this round before trying again.');
    } finally {
      cutSaveInFlight.current=false;
      setCutSaving(false);
    }

    } catch (error) { showToast('error', error instanceof Error ? error.message : 'Save was not confirmed. Keep the form open and retry.'); }

    } finally { pendingSaveHandlers.current.delete('handleCut'); }
  };

  const handleRecordSppWeight = async (roundId: string) => {
    if (pendingSaveHandlers.current.has('handleRecordSppWeight')) return;
    pendingSaveHandlers.current.add('handleRecordSppWeight');
    try {try {
    const round = productionRounds.find(item => item.id === roundId);
    if (!round) return;
    const totalWeight = (round.blockWeights || []).reduce((sum, weight) => sum + weight, 0);
    const balance = calculatePaneerRemainingBalance(totalWeight, sppForm.recordedWeight, [], round.paneerCuttingDetails?.clothKg ?? 0);
    if (!sppForm.cutBy || sppForm.numberOfBlocks <= 0 || sppForm.recordedWeight <= 0 || balance < -0.01) {
      showToast('error', 'Enter a valid SPP weight not greater than the round total');
      return;
    }
    if (balance > 0.01 && !sppForm.balanceDisposition) {
      showToast('error', 'Record how the balance Paneer was used');
      return;
    }
    await recordProductionRoundActivity(roundId, {
      status: 'cut',
      cutBy: sppForm.cutBy,
      numberOfBlocks: sppForm.numberOfBlocks,
      cuttingType: 'SPP pieces',
      sppRecordedWeight: sppForm.recordedWeight,
      outputWeight: totalWeight,
      remainingBalance: Math.max(0, balance),
      balancePaneerWeight: Math.max(0, balance),
      balanceDisposition: balance > 0 ? sppForm.balanceDisposition : undefined,
      balanceDispositionWeight: balance > 0 ? balance : undefined,
    }, {
      type: 'spp_weight_recorded',
      stage: 'SPP Weight Recorded',
      details: `${sppForm.recordedWeight.toFixed(2)} kg for SPP · ${Math.max(0, balance).toFixed(2)} kg balance · By ${sppForm.cutBy}`,
      recordedBy: currentActor,
      source: 'workflow',
    }, paneerFormAttempts.current[roundId]);
    setShowSppModal(false);
    showToast('success', `Recorded ${sppForm.recordedWeight.toFixed(2)} kg for SPP`);
  }catch(error){showToast('error',(error as Error).message);}
    } finally { pendingSaveHandlers.current.delete('handleRecordSppWeight'); }
  };

  const openSpoilageModal = (roundId: string) => {
    const round = productionRounds.find(item => item.id === roundId);
    if (!round || round.locked || ['cancelled', 'handed_over', 'spoiled', 'spoilage_pending'].includes(round.status)) return;
    setSelectedRound(roundId);
    setSpoilageForm({
      quantity: round.outputWeight > 0 ? round.outputWeight : 0,
      unit: 'kg',
      reason: '',
      notes: '',
      reportedBy: '',
    });
    setShowSpoilageModal(true);
  };

  const handleReportSpoilage = async (roundId: string) => {
    if (pendingSaveHandlers.current.has('handleReportSpoilage')) return;
    pendingSaveHandlers.current.add('handleReportSpoilage');
    try {try {
    const round = productionRounds.find(item => item.id === roundId);
    if (!round || round.locked || ['cancelled', 'handed_over', 'spoiled', 'spoilage_pending'].includes(round.status)) return;
    if (spoilageForm.quantity <= 0 || !spoilageForm.reason.trim() || !spoilageForm.reportedBy.trim()) {
      showToast('error', 'Enter the spoiled quantity, reason, and staff name');
      return;
    }
    const reportedAt = new Date().toISOString();
    await recordProductionRoundActivity(roundId, {
      status: 'spoilage_pending',
      locked: false,
      spoilageApprovalStatus: 'pending',
      spoilageRequestedQuantity: spoilageForm.quantity,
      spoilageUnit: spoilageForm.unit,
      spoilageReason: spoilageForm.reason.trim(),
      spoilageNotes: spoilageForm.notes.trim() || undefined,
      spoilageReportedBy: spoilageForm.reportedBy.trim(),
      spoilageReportedAt: reportedAt,
      spoilagePreviousStatus: round.status,
    }, {
      type: 'spoilage_reported',
      stage: 'Spoilage Reported',
      occurredAt: reportedAt,
      details: `${spoilageForm.quantity.toFixed(2)} ${spoilageForm.unit} · ${spoilageForm.reason.trim()} · Reported by ${spoilageForm.reportedBy.trim()}`,
      recordedBy: spoilageForm.reportedBy.trim(),
      source: 'workflow',
    });
    setShowSpoilageModal(false);
    setSpoilageForm({ quantity: 0, unit: 'kg', reason: '', notes: '', reportedBy: '' });
    showToast('success', `${roundDisplayCode(round)} spoilage reported for owner approval`);
  }catch(error){showToast('error',(error as Error).message);}
    } finally { pendingSaveHandlers.current.delete('handleReportSpoilage'); }
  };

  const handleApproveSpoilage = async (roundId: string) => {
    if (pendingSaveHandlers.current.has('handleApproveSpoilage')) return;
    pendingSaveHandlers.current.add('handleApproveSpoilage');
    try {try {
    if (!isOwner) return;
    const round = productionRounds.find(item => item.id === roundId);
    const quantity = round?.spoilageRequestedQuantity || 0;
    if (!round || round.spoilageApprovalStatus !== 'pending' || quantity <= 0) return;
    const approvedAt = new Date().toISOString();
    await addWasteEvent({
      date: approvedAt.slice(0, 10),
      product: `${round.type} round spoilage`,
      quantity,
      unit: round.spoilageUnit || 'kg',
      reason: round.spoilageReason || 'Production round spoiled',
      recordedBy: round.spoilageReportedBy || 'Staff',
      batchCode: `${round.milkLotCode}/S${round.shiftNumber}/R${round.roundNumber}`,
      isRecoverable: false,
    });
    await recordProductionRoundActivity(roundId, {
      status: 'spoiled',
      locked: true,
      completedAt: approvedAt,
      spoilageApprovalStatus: 'approved',
      spoilageApprovedAt: approvedAt,
      spoilageApprovedBy: currentRole,
    }, {
      type: 'spoilage_approved', stage: 'Spoilage Approved', occurredAt: approvedAt,
      details: `${quantity.toFixed(2)} ${round.spoilageUnit || 'kg'} · ${round.spoilageReason || 'No reason recorded'}`,
      recordedBy: currentActor, source: 'approval',
    });
    showToast('success', `${roundDisplayCode(round)} spoilage approved and recorded in Waste & Yield`);
  }catch(error){showToast('error',(error as Error).message);}
    } finally { pendingSaveHandlers.current.delete('handleApproveSpoilage'); }
  };

  const handleRejectSpoilage = async (roundId: string) => {
    if (pendingSaveHandlers.current.has('handleRejectSpoilage')) return;
    pendingSaveHandlers.current.add('handleRejectSpoilage');
    try {try {
    if (!isOwner) return;
    const round = productionRounds.find(item => item.id === roundId);
    if (!round || round.spoilageApprovalStatus !== 'pending') return;
    const rejectedAt = new Date().toISOString();
    await recordProductionRoundActivity(roundId, {
      status: round.spoilagePreviousStatus || 'resting',
      locked: false,
      spoilageApprovalStatus: 'rejected',
      spoilageRejectedAt: rejectedAt,
      spoilageRejectedBy: currentRole,
    }, {
      type: 'spoilage_rejected', stage: 'Spoilage Rejected', occurredAt: rejectedAt,
      details: `Round returned to ${statusLabels[round.spoilagePreviousStatus || 'resting'] || round.spoilagePreviousStatus || 'Resting'}`,
      recordedBy: currentActor, source: 'approval',
    });
    showToast('success', `${roundDisplayCode(round)} spoilage rejected; round returned to its previous stage`);
  }catch(error){showToast('error',(error as Error).message);}
    } finally { pendingSaveHandlers.current.delete('handleRejectSpoilage'); }
  };

  const handleFreeze = async (roundId: string) => {
    if (pendingSaveHandlers.current.has('handleFreeze')) return;
    pendingSaveHandlers.current.add('handleFreeze');
    try {try {
    await recordProductionRoundActivity(roundId, { status: 'frozen' }, {
      type: 'frozen', stage: 'Frozen', details: 'Moved to freezer', recordedBy: currentActor, source: 'workflow',
    });
    showToast('success', 'Moved to freezer');
  }catch(error){showToast('error',(error as Error).message);}
    } finally { pendingSaveHandlers.current.delete('handleFreeze'); }
  };

  const handleStoreInChiller = async (roundId: string) => {
    if (pendingSaveHandlers.current.has('handleStoreInChiller')) return;
    pendingSaveHandlers.current.add('handleStoreInChiller');
    try {try {
    await recordProductionRoundActivity(roundId, { status: 'chiller_storage' }, {
      type: 'chiller_storage', stage: 'Chiller Storage', details: 'Restaurant blocks stored fresh in the chiller', recordedBy: currentActor, source: 'workflow',
    });
    showToast('success', 'Restaurant blocks stored in chiller');
  }catch(error){showToast('error',(error as Error).message);}
    } finally { pendingSaveHandlers.current.delete('handleStoreInChiller'); }
  };

  const handlePack = async (roundId: string) => {
    if (pendingSaveHandlers.current.has('handlePack')) return;
    pendingSaveHandlers.current.add('handlePack');
    try {
    try {
    if (packingInFlight.current) return;
    const round = productionRounds.find(r => r.id === roundId);
    if (!round) return;
    const definition = paneerSkuByCode[packForm.sku];
    if (!definition || !getAllowedPaneerSkus(round.type as 'D' | 'C/S', round.cuttingType).some(item => item.sku === packForm.sku)) {
      showToast('error', 'That SKU is not permitted for this paneer type or cutting option');
      return;
    }
    if (definition.packMode === 'weight_only' && packForm.reason.trim().length < 3) {
      showToast('error', 'Enter a reason before recording PAN111');
      return;
    }
    const caseWeightKg = definition.packMode === 'weight_loose'
      ? (packForm.caseWeightKg || getDefaultPaneerCaseWeightKg(definition))
      : undefined;
    const totalWeightPacked = getPaneerPackWeight(definition, packForm.cases, packForm.loose, packForm.looseWeightKg, packForm.weightKg, caseWeightKg);
    const isZeroOwnerCorrection = editingPackIndex !== null && isOwner && totalWeightPacked === 0;
    if (totalWeightPacked <= 0 && !isZeroOwnerCorrection) {
      showToast('error', definition.packMode === 'weight_only' ? 'Enter a PAN111 weight' : 'Enter cases, loose packets, or loose weight');
      return;
    }

    // When correcting an existing packing entry, return its old weight to the
    // balance before applying the corrected values.
    const existingPacked = round.packedSkus || [];
    const previousPack = editingPackIndex !== null ? existingPacked[editingPackIndex] : undefined;
    if(editingPackIndex!==null&&JSON.stringify(previousPack)!==packingCorrectionQuote.current){showToast('error','This packing entry changed. Reopen Correct before saving.');return;}
    const currentBalance = calculatePaneerRemainingBalance(
      round.outputWeight,
      round.sppRecordedWeight,
      editingPackIndex !== null
        ? existingPacked.filter((_, index) => index !== editingPackIndex)
        : existingPacked,
      round.paneerCuttingDetails?.clothKg ?? 0,
    );
    const newBalance = currentBalance - totalWeightPacked;

    if (definition.packMode === 'weight_only' && editingPackIndex === null) {
      if (totalWeightPacked > currentBalance + 0.01) {
        showToast('error', `PAN111 weight cannot exceed the available balance of ${currentBalance.toFixed(2)} kg`);
        return;
      }
      const occurredAt = new Date().toISOString();
      await recordProductionRoundActivity(roundId, {
        status: 'pan111_pending',
        locked: false,
        pan111ApprovalStatus: 'pending',
        pan111ApprovalReason: packForm.reason.trim(),
        pan111RequestedWeight: totalWeightPacked,
        pan111PreviousStatus: round.status,
        pan111ApprovalRequestedAt: occurredAt,
      }, {
        type: 'pan111_requested', stage: 'PAN111 Requested', occurredAt,
        details: `${totalWeightPacked.toFixed(2)} kg · ${packForm.reason.trim()}`,
        recordedBy: currentActor, source: 'workflow',
      });
      setShowPackModal(false);
      setPackForm(emptyPackForm);
      showToast('success', `PAN111 request submitted: ${totalWeightPacked.toFixed(2)} kg. Awaiting owner/admin approval.`);
      return;
    }

    const fingerprint = JSON.stringify({ roundId, packIndex: editingPackIndex, packForm, expectedPack: previousPack || null });
    if (packingAttempt.current?.fingerprint !== fingerprint) {
      packingAttempt.current = { fingerprint, id: globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}` };
    }
    packingInFlight.current = true;
    setIsSavingPacking(true);
    try {
      const committed = await commitPaneerPacking({ ...packForm, operationId: packingAttempt.current.id,
        roundId, packIndex: editingPackIndex, expectedPack: previousPack || null });
      if (committed) {
        packingAttempt.current = null;
        setShowPackModal(false);
        setPackForm(emptyPackForm);
        setEditingPackIndex(null);
        showToast('success', `Packing confirmed by server. Remaining balance: ${(committed.remainingBalance || 0).toFixed(2)} kg`);
        return;
      }
      throw Error('Shared packing was not confirmed. Keep this form open.');
    } catch (error) {
      showToast('error', error instanceof Error ? error.message : 'Packing was not confirmed. Keep this form open and retry.');
    } finally {
      packingInFlight.current = false;
      setIsSavingPacking(false);
    }

    } catch (error) { showToast('error', error instanceof Error ? error.message : 'Save was not confirmed. Keep the form open and retry.'); }

    } finally { pendingSaveHandlers.current.delete('handlePack'); }
  };

  const openPackingCorrection = (round: ProductionRound, packIndex: number) => {
    if (!isOwner) return;
    const pack = round.packedSkus?.[packIndex];
    if (!pack) return;
    setSelectedRound(round.id);
    setEditingPackIndex(packIndex);
    packingCorrectionQuote.current=JSON.stringify(pack);
    setPackForm({
      sku: pack.sku,
      cases: pack.cases || 0,
      caseWeightKg: pack.caseWeightKg ?? getDefaultPaneerCaseWeightKg(paneerSkuByCode[pack.sku]),
      loose: pack.loose || 0,
      looseWeightKg: pack.looseWeightKg || 0,
      weightKg: pack.weightKg || 0,
      reason: pack.reason || '',
    });
    setShowPackModal(true);
  };

  const handleApprovePan111 = async (roundId: string) => {
    if (pendingSaveHandlers.current.has('handleApprovePan111')) return;
    pendingSaveHandlers.current.add('handleApprovePan111');
    try {try {
    const round = productionRounds.find(item => item.id === roundId);
    const weight = round?.pan111RequestedWeight || 0;
    if (!round || round.pan111ApprovalStatus !== 'pending' || weight <= 0) return;
    const now = new Date();
    const useByDate = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    const packedSkus = [...(round.packedSkus || []), { ...labelsForPacking(round,'PAN111',milkLots.find(l=>l.id===round.milkLotId),traceState),sku: 'PAN111', cases: 0, loose: 0, weightKg: weight, reason: round.pan111ApprovalReason, recordedAt: now.toISOString(),recordedBy: currentActor }];
    await addIntermediateLot({
      lotCode: `PAN111-${round.milkLotCode}-S${round.shiftNumber}-R${round.roundNumber}`,
      productId: 'pan111', productName: 'PAN111 (Round Recovered)', productClass: 'intermediate',
      sourceBatchId: round.id, sourceBatchCode: `${round.milkLotCode}/S${round.shiftNumber}/R${round.roundNumber}/${round.type}`,
      producedQuantity: weight, currentQuantity: weight, uom: 'kg', storageLocation: 'Chiller', status: 'available', producedAt: now.toISOString(),
      sourceMilkLotCode: round.milkLotCode, sourceShift: round.shiftNumber, sourceRound: round.roundNumber,
      qualityClass: 'round_recovered', shelfLifeDays: 7, useByDate: useByDate.toISOString(), priorityUse: true,
    });
    await recordProductionRoundActivity(roundId, {
      status: 'packed', locked: true, packedSkus, remainingBalance: 0,
      pan111ApprovalStatus: 'approved', pan111ApprovedAt: now.toISOString(), pan111ApprovedBy: currentRole,
      pan111RequestedWeight: undefined, pan111PreviousStatus: undefined,
    }, {
      type: 'pan111_approved', stage: 'PAN111 Approved', occurredAt: now.toISOString(),
      details: `${weight.toFixed(2)} kg approved for priority use`, recordedBy: currentActor, source: 'approval',
    });
    showToast('success', `PAN111 approved: ${weight.toFixed(2)} kg is now available for priority use`);
  }catch(error){showToast('error',(error as Error).message);}
    } finally { pendingSaveHandlers.current.delete('handleApprovePan111'); }
  };

  const handleRejectPan111 = async (roundId: string) => {
    if (pendingSaveHandlers.current.has('handleRejectPan111')) return;
    pendingSaveHandlers.current.add('handleRejectPan111');
    try {try {
    const round = productionRounds.find(item => item.id === roundId);
    if (!round || round.pan111ApprovalStatus !== 'pending') return;
    const rejectedAt = new Date().toISOString();
    await recordProductionRoundActivity(roundId, {
      status: round.pan111PreviousStatus || 'cut', locked: false, pan111ApprovalStatus: 'rejected',
      pan111RejectedAt: rejectedAt, pan111RejectedBy: currentRole,
      pan111RequestedWeight: undefined, pan111PreviousStatus: undefined,
    }, {
      type: 'pan111_rejected', stage: 'PAN111 Rejected', occurredAt: rejectedAt,
      details: 'Balance returned to normal Paneer packing or SPP routing', recordedBy: currentActor, source: 'approval',
    });
    showToast('success', 'PAN111 request rejected. The balance is available for normal paneer packing or SPP routing.');
  }catch(error){showToast('error',(error as Error).message);}
    } finally { pendingSaveHandlers.current.delete('handleRejectPan111'); }
  };

  const handleRecordCream = async () => {
    if (pendingSaveHandlers.current.has('handleRecordCream')) return;
    pendingSaveHandlers.current.add('handleRecordCream');
    try {try {
    if (!selectedRound) return;

    if (creamEditRoundId && !canEditCream) {
      showToast('error', 'Only an admin or owner can edit cream recovery records');
      return;
    }
    
    const round = productionRounds.find(r => r.id === selectedRound);
    if (!round || round.type !== 'C/S') {
      showToast('error', 'Cream can only be recorded for C/S rounds');
      return;
    }

    const roundedBucketWeights = creamForm.bucketWeights.map(roundToTwo);
    const totalWeight = roundToTwo(roundedBucketWeights.reduce((sum, weight) => sum + weight, 0));
    
    if (totalWeight <= 0) {
      showToast('error', 'Please enter valid bucket weights');
      return;
    }

    const isEditing = creamEditRoundId === selectedRound;
    const previousWeight = isEditing ? round.creamRecovered || 0 : 0;
    const weightDelta = roundToTwo(totalWeight - previousWeight);
    const recoveredBy = creamForm.recordedBy.trim() || round.creamRecoveredBy;

    const occurredAt = new Date().toISOString();
    await recordProductionRoundActivity(selectedRound, {
      creamRecovered: totalWeight,
      creamBucketWeights: roundedBucketWeights,
      creamRecoveredAt: occurredAt,
      creamRecoveredBy: recoveredBy,
    }, {
      type: isEditing ? 'cream_corrected' : 'cream_recorded',
      stage: isEditing ? 'Cream Recovery Corrected' : 'Cream Recovered',
      occurredAt,
      details: `${totalWeight.toFixed(2)} kg · ${roundedBucketWeights.length} buckets${isEditing ? ` · Previously ${previousWeight.toFixed(2)} kg` : ''}`,
      recordedBy: recoveredBy || currentActor,
      source: isEditing ? 'correction' : 'workflow',
    }, paneerFormAttempts.current[selectedRound]);

    // Also create or update the intermediate cream lot. Editing a recovery
    // must adjust the existing lot rather than create a duplicate.
    const existingCreamLot = intermediateLots.find((lot) => lot.sourceBatchId === round.id && lot.productId === 'cream');
    if (existingCreamLot) {
      const newCurrentQuantity = roundToTwo(Math.max(0, existingCreamLot.currentQuantity + weightDelta));
      await updateIntermediateLot(existingCreamLot.id, {
        producedQuantity: totalWeight,
        currentQuantity: newCurrentQuantity,
        status: newCurrentQuantity > 0 ? 'available' : 'consumed',
      });
    } else {
      await addIntermediateLot({
        lotCode: `CREAM-${round.milkLotCode}-S${round.shiftNumber}-R${round.roundNumber}`,
        productId: 'cream',
        productName: 'Recovered Cream (from C/S)',
        productClass: 'intermediate',
        sourceBatchId: round.id,
        sourceBatchCode: `${round.milkLotCode}/S${round.shiftNumber}/R${round.roundNumber}/C/S`,
        producedQuantity: totalWeight,
        currentQuantity: totalWeight,
        uom: 'kg',
        storageLocation: 'Chiller',
        status: 'available',
        producedAt: new Date().toISOString(),
        sourceMilkLotCode: round.milkLotCode,
        sourceShift: round.shiftNumber,
        sourceRound: round.roundNumber,
      });
    }

    showToast('success', `${isEditing ? 'Cream record updated' : 'Cream recorded'}: ${totalWeight.toFixed(2)} kg (${roundedBucketWeights.length} buckets)`);
    setShowCreamModal(false);
    setCreamEditRoundId(null);
    setCreamForm({ numberOfBuckets: 0, bucketWeights: [], recordedBy: '' });
  }catch(error){showToast('error',(error as Error).message);}
    } finally { pendingSaveHandlers.current.delete('handleRecordCream'); }
  };

  const handleCreateShift = async () => {
    if (pendingSaveHandlers.current.has('handleCreateShift')) return;
    pendingSaveHandlers.current.add('handleCreateShift');
    try {
    try {
    const milkLotId = newShift.milkLotId || selectedMilkLotId;
    if (!milkLotId) {
      showToast('error', 'Select a milk lot before creating a shift');
      return;
    }
    const milkLot = milkLots.find(m => m.id === milkLotId);
    if (!milkLot) return;
    if (milkLot.status==='rejected') {showToast('error','This milk lot is rejected. Select another milk lot.');return;}
    if (milkLot.productionClosed) {
      showToast('error', `Production for milk lot ${milkLot.lotCode} is closed`);
      return;
    }
    const unresolvedShift = productionShifts.find(shift =>
      shift.status === 'active' &&
      shift.milkLotId === milkLotId &&
      !hasResolvedCipForShift(shift)
    );
    if (unresolvedShift) {
      showToast('error', `Complete or hand over CIP for Shift ${unresolvedShift.shiftNumber} before creating another shift`);
      return;
    }

    const created = await addProductionShift({
      milkLotId,
      milkLotCode: milkLot.lotCode,
      shiftNumber: newShift.shiftNumber,
      startedAt: new Date(newShift.startedAt).toISOString(),
      team: newShift.team.split(',').map(t => t.trim()).filter(Boolean),
      teamNotes: newShift.teamNotes || undefined,
      status: 'active',
    });
    if (!created) {
      showToast('error', `Shift ${newShift.shiftNumber} already exists for milk lot ${milkLot.lotCode}`);
      return;
    }
    showToast('success', `Shift ${newShift.shiftNumber} created`);
    setShowNewShiftModal(false);
    setNewShift({ milkLotId: selectedMilkLotId, shiftNumber: 1, team: '', startedAt: new Date().toISOString().slice(0, 16), teamNotes: '' });

    } catch (error) { showToast('error', error instanceof Error ? error.message : 'Save was not confirmed. Keep the form open and retry.'); }

    } finally { pendingSaveHandlers.current.delete('handleCreateShift'); }
  };

  const openNewShiftModal = () => {
    const milkLotId = selectedMilkLotId || activeMilkLot?.id || milkLots[0]?.id || '';
    const existingShiftNumbers = productionShifts
      .filter(shift => shift.milkLotId === milkLotId)
      .map(shift => shift.shiftNumber)
      .filter(number => Number.isFinite(number));
    const nextShiftNumber = existingShiftNumbers.length > 0
      ? Math.max(...existingShiftNumbers) + 1
      : 1;
    setNewShift(current => ({
      ...current,
      milkLotId,
      shiftNumber: nextShiftNumber,
      startedAt: new Date().toISOString().slice(0, 16),
    }));
    setShowNewShiftModal(true);
  };

  const handleEndShift = async (shiftId: string) => {
    if (pendingSaveHandlers.current.has('handleEndShift')) return;
    pendingSaveHandlers.current.add('handleEndShift');
    try {
    try {
    const shift = productionShifts.find(item => item.id === shiftId);
    if (!shift || shift.status !== 'active') return;

    const pendingHandover = pendingCipForShift(shift);
    if (pendingHandover) {
      setDailyCipShiftId(shift.id);
      setDailyCipRecordId(pendingHandover.id);
      setDailyCipMode('resume');
      setDailyCipHandoverToShiftId('');
      setDailyCipHandoverToShiftNumber('');
      setDailyCipForm(current => ({
        ...current,
        recordedBy: typeof window === 'undefined' ? current.recordedBy : window.localStorage.getItem('vejoy_user_username') || current.recordedBy,
        supervisorName: '',
        supervisorConfirmed: false,
        completedSteps: pendingHandover.completedSteps || [],
        notes: pendingHandover.notes || '',
      }));
      setShowDailyCipModal(true);
      return;
    }

    const existingCip = cipRecords.some(record =>
      record.frequency === 'daily' &&
      record.status !== 'handed_over' &&
      (record.shiftId === shift.id || record.completionShiftId === shift.id)
    );
    if (existingCip) {
      await updateProductionShift(shift.id, { status: 'completed', endedAt: new Date().toISOString() });
      showToast('success', `Shift ${shift.shiftNumber} ended; daily CIP already recorded`);
      return;
    }

    setDailyCipShiftId(shift.id);
    setDailyCipRecordId(null);
    setDailyCipMode('complete');
    setDailyCipHandoverToShiftId('');
    setDailyCipHandoverToShiftNumber('');
    setDailyCipForm(current => ({
      ...current,
      recordedBy: current.recordedBy || (typeof window === 'undefined' ? '' : window.localStorage.getItem('vejoy_user_username') || ''),
      supervisorName: '',
      supervisorConfirmed: false,
      completedSteps: [],
      notes: '',
    }));
    setShowDailyCipModal(true);

    } catch (error) { showToast('error', error instanceof Error ? error.message : 'Save was not confirmed. Keep the form open and retry.'); }

    } finally { pendingSaveHandlers.current.delete('handleEndShift'); }
  };

  const handleRecordDailyCip = async () => {
    if (pendingSaveHandlers.current.has('handleRecordDailyCip')) return;
    pendingSaveHandlers.current.add('handleRecordDailyCip');
    try {
    try {
    const shift = productionShifts.find(item => item.id === dailyCipShiftId);
    if (!shift) return;
    const now = new Date().toISOString();
    if (!dailyCipForm.recordedBy.trim()) {
      showToast('error', 'Enter the person who verified the CIP cycle');
      return;
    }

    if (dailyCipMode === 'handover') {
      const targetShift = productionShifts.find(item => item.id === dailyCipHandoverToShiftId);
      const handoverToShiftNumber = targetShift?.shiftNumber || Number(dailyCipHandoverToShiftNumber);
      if (!handoverToShiftNumber || !Number.isInteger(handoverToShiftNumber) || handoverToShiftNumber <= shift.shiftNumber) {
        showToast('error', 'Select the next shift or enter a valid later shift number');
        return;
      }

      await addCipRecord({
        frequency: 'daily',
        cycle: 'sh8000',
        status: 'handed_over',
        milkLotId: shift.milkLotId,
        milkLotCode: shift.milkLotCode,
        shiftId: shift.id,
        shiftNumber: shift.shiftNumber,
        performedAt: now,
        recordedBy: dailyCipForm.recordedBy.trim(),
        completedSteps: dailyCipForm.completedSteps,
        waterVolumeLitres: 200,
        waterTemperatureC: 80,
        chemicalName: 'SH8000',
        chemicalVolumeLitres: 5,
        circulationMinutes: 45,
        extensionMinutes: dailyCipForm.completedSteps.includes('daily-extra-10-minutes') ? 10 : 0,
        handedOverAt: now,
        handedOverBy: dailyCipForm.recordedBy.trim(),
        handoverToShiftId: targetShift?.id,
        handoverToShiftNumber,
        notes: dailyCipForm.notes.trim() || undefined,
      });
      await updateProductionShift(shift.id, { status: 'completed', endedAt: now });
      setShowDailyCipModal(false);
      setDailyCipShiftId(null);
      setDailyCipRecordId(null);
      showToast('success', `Shift ${shift.shiftNumber} ended; CIP handed over to Shift ${handoverToShiftNumber}`);
      return;
    }

    const missingSteps = dailyCipChecklist
      .filter(step => step.required !== false && !dailyCipForm.completedSteps.includes(step.id))
      .map(step => step.label);
    if (missingSteps.length > 0) {
      showToast('error', `Complete the CIP checklist: ${missingSteps[0]}`);
      return;
    }
    if (!dailyCipForm.supervisorName.trim() || !dailyCipForm.supervisorConfirmed) {
      showToast('error', 'Supervisor sign-off is required before ending the shift');
      return;
    }

    const completedFields = {
      status: 'completed' as const,
      completedSteps: dailyCipForm.completedSteps,
      performedAt: now,
      recordedBy: dailyCipForm.recordedBy.trim(),
      completedBy: dailyCipForm.recordedBy.trim(),
      completionShiftId: shift.id,
      completionShiftNumber: shift.shiftNumber,
      supervisorName: dailyCipForm.supervisorName.trim(),
      supervisorSignedOffAt: now,
      notes: dailyCipForm.notes.trim() || undefined,
    };

    if (dailyCipMode === 'resume' && dailyCipRecordId) {
      const handedOverRecord = cipRecords.find(record => record.id === dailyCipRecordId);
      await updateCipRecord(dailyCipRecordId, {
        ...completedFields,
        notes: dailyCipForm.notes.trim() || handedOverRecord?.notes,
        handoverAcceptedAt: now,
        handoverAcceptedBy: dailyCipForm.recordedBy.trim(),
      });
      setShowDailyCipModal(false);
      setDailyCipShiftId(null);
      setDailyCipRecordId(null);
      showToast('success', `CIP handover accepted and completed by Shift ${shift.shiftNumber}`);
      return;
    }

    await addCipRecord({
      frequency: 'daily',
      cycle: 'sh8000',
      ...completedFields,
      milkLotId: shift.milkLotId,
      milkLotCode: shift.milkLotCode,
      shiftId: shift.id,
      shiftNumber: shift.shiftNumber,
      waterVolumeLitres: 200,
      waterTemperatureC: 80,
      chemicalName: 'SH8000',
      chemicalVolumeLitres: 5,
      circulationMinutes: 45,
      extensionMinutes: dailyCipForm.completedSteps.includes('daily-extra-10-minutes') ? 10 : 0,
    });
    await updateProductionShift(shift.id, { status: 'completed', endedAt: now });
    setShowDailyCipModal(false);
    setDailyCipShiftId(null);
    setDailyCipRecordId(null);
    showToast('success', `Daily SH8000 CIP recorded; Shift ${shift.shiftNumber} ended`);

    } catch (error) { showToast('error', error instanceof Error ? error.message : 'Save was not confirmed. Keep the form open and retry.'); }

    } finally { pendingSaveHandlers.current.delete('handleRecordDailyCip'); }
  };

  const handleDeleteShift = async (shiftId: string) => {
    if (pendingSaveHandlers.current.has('handleDeleteShift')) return;
    pendingSaveHandlers.current.add('handleDeleteShift');
    try {
    try {
    if (!canForceStage) return;
    const shift = productionShifts.find(item => item.id === shiftId);
    if (!shift || productionRounds.some(round => round.shiftId === shiftId)) {
      showToast('error', 'This shift has rounds and cannot be closed as unused. Cancel its rounds instead.');
      return;
    }
    if (!window.confirm(`Close unused Shift ${shift.shiftNumber} for milk lot ${shift.milkLotCode}? Its audit record will be retained.`)) return;
    await updateProductionShift(shiftId, { status: 'completed', endedAt: new Date().toISOString() });
    showToast('success', `Unused Shift ${shift.shiftNumber} closed; its audit record was retained`);

    } catch (error) { showToast('error', error instanceof Error ? error.message : 'Save was not confirmed. Keep the form open and retry.'); }

    } finally { pendingSaveHandlers.current.delete('handleDeleteShift'); }
  };

  const handleDeleteRound = async (roundId: string) => {
    if (pendingSaveHandlers.current.has('handleDeleteRound')) return;
    pendingSaveHandlers.current.add('handleDeleteRound');
    try {
    try {
    if (!canForceStage) return;
    const round = productionRounds.find(item => item.id === roundId);
    if (!round || !window.confirm(`Cancel ${roundDisplayCode(round)} as created by mistake? Its audit record will be retained.`)) return;
    if (await cancelProductionRound(roundId, 'Created by mistake before production started')) showToast('success', `${roundDisplayCode(round)} cancelled and retained for audit`);
    else showToast('error', 'This round cannot be cancelled because it is locked or already closed.');

    } catch (error) { showToast('error', error instanceof Error ? error.message : 'Save was not confirmed. Keep the form open and retry.'); }

    } finally { pendingSaveHandlers.current.delete('handleDeleteRound'); }
  };

  const handleCancelRound = async (roundId: string) => {
    if (pendingSaveHandlers.current.has('handleCancelRound')) return;
    pendingSaveHandlers.current.add('handleCancelRound');
    try {
    try {
    if (!canForceStage) return;
    const round = productionRounds.find(item => item.id === roundId);
    if (!round || round.locked) return;
    const reason = window.prompt(`Reason for cancelling ${roundDisplayCode(round)}:`, 'Created by mistake');
    if (reason === null) return;
    if (await cancelProductionRound(roundId, reason)) showToast('success', `${roundDisplayCode(round)} cancelled`);

    } catch (error) { showToast('error', error instanceof Error ? error.message : 'Save was not confirmed. Keep the form open and retry.'); }

    } finally { pendingSaveHandlers.current.delete('handleCancelRound'); }
  };

  const openTypeChangeModal = (roundId: string) => {
    if (!canRequestTypeChange) {
      showToast('error', 'Approved staff, admins, and owners can submit a type-change request');
      return;
    }
    const round = productionRounds.find(item => item.id === roundId);
    if (!round || (round.type !== 'D' && round.type !== 'C/S')) return;
    if (round.locked || ['handed_over', 'cancelled', 'spoiled'].includes(round.status)) {
      showToast('error', 'Locked or closed rounds cannot be reclassified');
      return;
    }
    if (round.typeChangeRequest?.status === 'pending') {
      if (!canForceStage) return;
      setTypeChangeTarget(round.typeChangeRequest.to);
      setTypeChangeReason(round.typeChangeRequest.reason);
      setTypeChangeReviewReason('');
      setTypeChangeConfirmed(false);
      setTypeChangeRoundId(roundId);
      setShowTypeChangeModal(true);
      return;
    }
    setTypeChangeRoundId(roundId);
    setTypeChangeTarget(round.type === 'D' ? 'C/S' : 'D');
    setTypeChangeReason('');
    setTypeChangeReviewReason('');
    setTypeChangeConfirmed(false);
    setShowTypeChangeModal(true);
  };

  const handleTypeChangeRequest = async () => {
    if (pendingSaveHandlers.current.has('handleTypeChangeRequest')) return;
    pendingSaveHandlers.current.add('handleTypeChangeRequest');
    try {
    try {
    if (!typeChangeRoundId || !typeChangeConfirmed || typeChangeReason.trim().length < 5) {
      showToast('error', 'Confirm the correction and enter a reason of at least 5 characters');
      return;
    }
    const round = productionRounds.find(item => item.id === typeChangeRoundId);
    if (!round) return;
    try {
      await requestProductionRoundTypeChange(typeChangeRoundId, typeChangeTarget, typeChangeReason);
      showToast('success', `Type-change request submitted for ${roundDisplayCode(round)}; production can continue`);
      setShowTypeChangeModal(false);
      setTypeChangeRoundId(null);
      setTypeChangeReason('');
      setTypeChangeReviewReason('');
      setTypeChangeConfirmed(false);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'The type-change request could not be submitted';
      showToast('error', message);
    }

    } catch (error) { showToast('error', error instanceof Error ? error.message : 'Save was not confirmed. Keep the form open and retry.'); }

    } finally { pendingSaveHandlers.current.delete('handleTypeChangeRequest'); }
  };

  const handleApproveTypeChange = async () => {
    if (pendingSaveHandlers.current.has('handleApproveTypeChange')) return;
    pendingSaveHandlers.current.add('handleApproveTypeChange');
    try {
    try {
    if (!typeChangeRoundId || !canForceStage || !typeChangeConfirmed) {
      showToast('error', 'Confirm the approval before applying the type change');
      return;
    }
    const round = productionRounds.find(item => item.id === typeChangeRoundId);
    if (!round) return;
    try {
      await reviewProductionRoundTypeChange(typeChangeRoundId, 'approve', typeChangeReviewReason);
      showToast('success', `${roundDisplayCode(round)} approved as ${round.typeChangeRequest?.to || typeChangeTarget}`);
      setShowTypeChangeModal(false);
      setTypeChangeRoundId(null);
      setTypeChangeReason('');
      setTypeChangeReviewReason('');
      setTypeChangeConfirmed(false);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'The type-change request could not be approved';
      showToast('error', message);
    }

    } catch (error) { showToast('error', error instanceof Error ? error.message : 'Save was not confirmed. Keep the form open and retry.'); }

    } finally { pendingSaveHandlers.current.delete('handleApproveTypeChange'); }
  };

  const handleRejectTypeChange = async () => {
    if (pendingSaveHandlers.current.has('handleRejectTypeChange')) return;
    pendingSaveHandlers.current.add('handleRejectTypeChange');
    try {
    try {
    if (!typeChangeRoundId || !canForceStage || typeChangeReviewReason.trim().length < 5) {
      showToast('error', 'Enter a rejection note of at least 5 characters');
      return;
    }
    const round = productionRounds.find(item => item.id === typeChangeRoundId);
    if (!round) return;
    try {
      await reviewProductionRoundTypeChange(typeChangeRoundId, 'reject', typeChangeReviewReason);
      showToast('success', `Type-change request for ${roundDisplayCode(round)} rejected; production can continue as ${round.type}`);
      setShowTypeChangeModal(false);
      setTypeChangeRoundId(null);
      setTypeChangeReason('');
      setTypeChangeReviewReason('');
      setTypeChangeConfirmed(false);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'The type-change request could not be rejected';
      showToast('error', message);
    }

    } catch (error) { showToast('error', error instanceof Error ? error.message : 'Save was not confirmed. Keep the form open and retry.'); }

    } finally { pendingSaveHandlers.current.delete('handleRejectTypeChange'); }
  };

  const getLatestActiveShift = () => {
    return productionShifts
      .filter(s => s.status === 'active' && s.milkLotId === selectedMilkLotId && !pendingCipForShift(s))
      .sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime())[0] || null;
  };

  const availableRoundShifts = productionShifts
    .filter(s => s.status === 'active' && s.milkLotId === selectedMilkLotId && !pendingCipForShift(s))
    .sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime());

  const openNewRoundModal = () => {
    const latestShift = getLatestActiveShift();
    if (!latestShift) {
      showToast('error', 'No active shift. Create a shift first.');
      openNewShiftModal();
      return;
    }
    const existingRoundsInShift = productionRounds.filter(r => r.shiftId === latestShift.id).length;
    setNewRound({
      shiftId: latestShift.id,
      roundNumber: existingRoundsInShift + 1,
      type: 'D',
      plannedInput: 500,
      team: '',
    });
    setShowNewRoundModal(true);
  };

  const handleCreateRound = async () => {
    if (pendingSaveHandlers.current.has('handleCreateRound')) return;
    pendingSaveHandlers.current.add('handleCreateRound');
    try {
    try {
    if (!newRound.shiftId || newRound.plannedInput <= 0) {
      showToast('error', 'Please select a shift and enter a positive milk quantity');
      return;
    }
    const shift = productionShifts.find(s => s.id === newRound.shiftId);
    if (!shift) return;
    if (shift.status !== 'active') {
      showToast('error', `Shift ${shift.shiftNumber} is closed. Create a round on the current active shift instead.`);
      return;
    }
    if (pendingCipForShift(shift)) {
      showToast('error', `Complete the handed-over CIP before adding rounds to Shift ${shift.shiftNumber}`);
      return;
    }
    const milkLot = milkLots.find(m => m.id === shift.milkLotId);
    if (milkLot?.status==='rejected') {showToast('error','This milk lot is rejected. Select another milk lot.');return;}
    if (milkLot?.productionClosed) {
      showToast('error', `Production for milk lot ${milkLot.lotCode} is closed`);
      return;
    }

    void await createProductionRound({
      milkLotId: shift.milkLotId,
      milkLotCode: shift.milkLotCode,
      shiftId: shift.id,
      shiftNumber: shift.shiftNumber,
      type: newRound.type,
      status: 'scheduled',
      team: newRound.team ? newRound.team.split(',').map(t => t.trim()).filter(Boolean) : shift.team,
      plannedInput: newRound.plannedInput,
      actualInput: 0,
      outputWeight: 0,
      startTime: new Date().toISOString(),
      locked: false,
    }).then((createdRound) => {
      if (createdRound) {
        showToast('success', `Round created: ${roundDisplayCode(createdRound)}`);
        setShowNewRoundModal(false);
      }
    }).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : 'The server could not create this round';
      showToast('error', `Round creation failed: ${message}`);
    });

    } catch (error) { showToast('error', error instanceof Error ? error.message : 'Save was not confirmed. Keep the form open and retry.'); }

    } finally { pendingSaveHandlers.current.delete('handleCreateRound'); }
  };

  const handleShiftChange = (shiftId: string) => {
    const existingRoundsInShift = productionRounds.filter(r => r.shiftId === shiftId).length;
    setNewRound({ ...newRound, shiftId, roundNumber: existingRoundsInShift + 1 });
  };

  const handleStageChange = async (roundId: string, nextStatus: string) => {
    if (pendingSaveHandlers.current.has('handleStageChange')) return;
    pendingSaveHandlers.current.add('handleStageChange');
    try {try {
    if (!canForceStage) return;
    const round = productionRounds.find(item => item.id === roundId);
    if (!round || round.status === nextStatus) return;
    if (round.spoilageApprovalStatus === 'pending') {
      showToast('error', 'This round is awaiting owner spoilage approval');
      return;
    }
    if (nextStatus === 'chiller_storage' && round.cuttingType !== 'Restaurant blocks') {
      showToast('error', 'Chiller storage is only available for Restaurant blocks');
      return;
    }
    if (!window.confirm(`Set ${roundDisplayCode(round)} to ${statusLabels[nextStatus] || nextStatus}?`)) return;
    const now = new Date().toISOString();
    const stageUpdates: any = { status: nextStatus, locked: nextStatus === 'handed_over' };
    if (nextStatus === 'pressing') stageUpdates.pressingStartedAt = now;
    if (nextStatus === 'cooling') {
      // Entering Cooling from the dropdown only opens the location choice.
      // The timer starts after Tank or Chiller is explicitly selected.
      stageUpdates.coolingLocation = undefined;
      stageUpdates.coolingStartedAt = undefined;
    }
    if (nextStatus === 'resting') stageUpdates.restingStartedAt = now;
    await recordProductionRoundActivity(roundId, stageUpdates, {
      type: 'stage_override',
      stage: 'Stage Override',
      occurredAt: now,
      details: `${statusLabels[round.status] || round.status} → ${statusLabels[nextStatus] || nextStatus}`,
      recordedBy: currentActor,
      source: 'override',
    });
    showToast('success', `Stage changed to ${statusLabels[nextStatus] || nextStatus}`);
  }catch(error){showToast('error',(error as Error).message);}
    } finally { pendingSaveHandlers.current.delete('handleStageChange'); }
  };

  const openBlockWeights = (roundId: string) => {
    const round = productionRounds.find(item => item.id === roundId);
    if (!round) return;
    const recordedWeights = round.blockWeights || [];
    const recordedCount = Math.max(round.numberOfBlocks || 0, recordedWeights.length);
    setBlockWeightsMode('review');
    setBlockWeightsRoundId(roundId);
    setBlockWeightsDraft(Array.from({ length: recordedCount }, (_, index) => recordedWeights[index] || 0));
  };

  const closeBlockWeights = () => {
    setBlockWeightsRoundId(null);
    setBlockWeightsMode('review');
  };

  const saveBlockWeights = async () => {try {
    if (!blockWeightsRoundId || !canForceStage) return;
    const round = productionRounds.find(item => item.id === blockWeightsRoundId);
    if (!round) return;
    if (blockWeightsDraft.length === 0) {
      showToast('error', 'Enter the correct number of blocks');
      return;
    }
    if (blockWeightsDraft.some(weight => !Number.isFinite(weight) || weight <= 0)) {
      showToast('error', 'Enter a positive weight for every corrected block');
      return;
    }
    const totalWeight = blockWeightsDraft.reduce((sum, weight) => sum + weight, 0);
    const sppBalance = round.sppRecordedWeight !== undefined ? Math.max(0, calculatePaneerRemainingBalance(totalWeight, round.sppRecordedWeight, [], round.paneerCuttingDetails?.clothKg ?? 0)) : undefined;
    const remainingBalance = calculatePaneerRemainingBalance(totalWeight, round.sppRecordedWeight, round.packedSkus || [], round.paneerCuttingDetails?.clothKg ?? 0);
    const previousBlockCount = round.numberOfBlocks || round.blockWeights?.length || 0;
    const previousTotalWeight = (round.blockWeights || []).reduce((sum, weight) => sum + weight, 0);
    await recordProductionRoundActivity(blockWeightsRoundId, {
      blockWeights: blockWeightsDraft,
      numberOfBlocks: blockWeightsDraft.length,
      outputWeight: totalWeight,
      remainingBalance,
      ...(sppBalance !== undefined ? { balancePaneerWeight: sppBalance } : {}),
    }, {
      type: 'block_weights_corrected',
      stage: 'Block Count / Weights Corrected',
      details: `${previousBlockCount} blocks / ${previousTotalWeight.toFixed(2)} kg → ${blockWeightsDraft.length} blocks / ${totalWeight.toFixed(2)} kg`,
      recordedBy: currentActor,
      source: 'correction',
    });
    closeBlockWeights();
    showToast('success', `Corrected to ${blockWeightsDraft.length} blocks (${totalWeight.toFixed(2)} kg)`);
  }catch(error){showToast('error',(error as Error).message);}};

  const openCreamModal = (roundId: string) => {
    setSelectedRound(roundId);
    setCreamEditRoundId(null);
    setCreamForm({ numberOfBuckets: 0, bucketWeights: [], recordedBy: '' });
    setShowCreamModal(true);
  };

  const openCreamDetails = (roundId: string) => {
    setSelectedRound(roundId);
    setShowCreamDetailsModal(true);
  };

  const beginCreamEdit = (roundId: string) => {
    if (!canEditCream) return;
    const round = productionRounds.find((item) => item.id === roundId);
    if (!round) return;
    const bucketWeights = (round.creamBucketWeights || []).map(roundToTwo);
    setSelectedRound(roundId);
    setCreamEditRoundId(roundId);
    setCreamForm({
      numberOfBuckets: bucketWeights.length,
      bucketWeights,
      recordedBy: round.creamRecoveredBy || '',
    });
    setShowCreamDetailsModal(false);
    setShowCreamModal(true);
  };

  // Each action lives with the value it changes: process controls under
  // Current Stage, cutting controls under Cut Into, packing under Packed Into,
  // and only the owner hand-over control remains in Actions.
  const renderCreamAction = (round: any) => {
    const creamStages = ['in_production', 'coagulation', 'pressing', 'cooling', 'resting', 'ready_cutting', 'cut', 'clingwrapped', 'frozen', 'packed'];
    if (round.type !== 'C/S' || round.creamRecovered !== undefined || !creamStages.includes(round.status)) return null;
    return <button onClick={() => openCreamModal(round.id)} className="mt-1 flex w-fit items-center rounded border border-amber-200 bg-amber-50 px-2 py-1 text-xs font-semibold text-amber-700 hover:bg-amber-100">+ Cream</button>;
  };

  const getStageActionButtons = (round: any) => {
    if (round.status === 'scheduled') {
      return <div className="mt-1 flex flex-wrap gap-1">
        <button onClick={() => handleVatSelection(round.id, 'vat2')} className="rounded bg-purple-500 px-2 py-1 text-xs text-white hover:bg-purple-600">Vat 2</button>
        <button onClick={() => handleVatSelection(round.id, 'vat3')} className="rounded bg-purple-500 px-2 py-1 text-xs text-white hover:bg-purple-600">Vat 3</button>
      </div>;
    }
    if (round.status === 'in_production') {
      return <div className="mt-1 flex flex-wrap gap-1"><button onClick={async () => { try { await handleStartCoagulation(round.id); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }} className="rounded bg-violet-500 px-2 py-1 text-xs text-white hover:bg-violet-600">Start Coagulation</button></div>;
    }
    if (round.status === 'coagulation') {
      return <div className="mt-1 flex flex-wrap gap-1"><button onClick={async () => { try { await handleStartPressing(round.id); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }} className="rounded bg-purple-500 px-2 py-1 text-xs text-white hover:bg-purple-600">Start Pressing</button></div>;
    }
    if (round.status === 'pressing') {
      return <PaneerCountdown round={round}>{timer => <div className="mt-1 flex flex-wrap items-center gap-2">
        <Timer className="h-4 w-4 text-purple-500" />
        <span className="font-mono text-xs font-bold">{formatTime(timer)}</span>
        {timer === 0 && <>
          <span className="text-xs font-bold text-emerald-600">✓ Ready for Cooling</span>
          <button onClick={async () => { try { await handleStartCooling(round.id, 'tank'); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }} className="rounded bg-cyan-600 px-2 py-1 text-xs text-white hover:bg-cyan-700">Cooling Tank (90 min)</button>
          <button onClick={async () => { try { await handleStartCooling(round.id, 'chiller'); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }} className="rounded bg-blue-600 px-2 py-1 text-xs text-white hover:bg-blue-700">Chiller (120 min)</button>
        </>}
      </div>}</PaneerCountdown>;
    }
    if (round.status === 'cooling' && (!round.coolingLocation || !round.coolingStartedAt)) {
      return <div className="mt-1 flex flex-wrap items-center gap-1">
        <span className="text-xs font-semibold text-cyan-700">Choose cooling location:</span>
        <button onClick={async () => { try { await handleStartCooling(round.id, 'tank'); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }} className="rounded bg-cyan-600 px-2 py-1 text-xs text-white hover:bg-cyan-700">Cooling Tank (90 min)</button>
        <button onClick={async () => { try { await handleStartCooling(round.id, 'chiller'); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }} className="rounded bg-blue-600 px-2 py-1 text-xs text-white hover:bg-blue-700">Chiller (120 min)</button>
      </div>;
    }
    if (round.status === 'resting') {
      return <PaneerCountdown round={round}>{timer => <div className="mt-1 flex flex-wrap items-center gap-2">
        <Timer className="h-4 w-4 text-teal-500" />
        <span className="font-mono text-xs font-bold">{formatTime(timer)}</span>
        {timer === 0 && <>
          <span className="text-xs font-bold text-emerald-600">✓ Ready for Cutting</span>
          <button onClick={async () => { try { await handleReadyForCutting(round.id); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }} className="rounded bg-amber-500 px-2 py-1 text-xs text-white hover:bg-amber-600">Start Cutting</button>
        </>}
      </div>}</PaneerCountdown>;
    }
    if (round.status === 'cut' && round.cuttingType !== 'SPP pieces') {
      return <div className="mt-1 flex flex-wrap gap-1">
        {round.cuttingType === 'Restaurant blocks' && <button onClick={async () => { try { await handleStoreInChiller(round.id); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }} className="rounded bg-cyan-600 px-2 py-1 text-xs text-white hover:bg-cyan-700">Store in Chiller</button>}
        <button onClick={async () => { try { await handleFreeze(round.id); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }} className="rounded bg-indigo-500 px-2 py-1 text-xs text-white hover:bg-indigo-600">Freeze</button>
      </div>;
    }
    return null;
  };

  const getCutActionButtons = (round: any) => {
    if (round.status === 'ready_cutting') {
      return <button onClick={() => openCutModal(round.id)} className="mt-1 flex w-fit items-center gap-1 rounded bg-orange-500 px-2 py-1 text-xs text-white hover:bg-orange-600"><Scissors className="h-3 w-3" /> Cut</button>;
    }
    if (round.status === 'clingwrapped') {
      return <button onClick={() => openCutModal(round.id)} className="mt-1 flex w-fit items-center gap-1 rounded bg-orange-500 px-2 py-1 text-xs text-white hover:bg-orange-600"><Scissors className="h-3 w-3" /> Final Cut</button>;
    }
    if (round.status === 'spp_pending' && round.cuttingType === 'SPP pieces') {
      return <button onClick={() => { setSelectedRound(round.id); setSppForm({ cutBy: round.cutBy || '', numberOfBlocks: round.numberOfBlocks || 0, recordedWeight: 0, balanceDisposition: '', balanceWeight: 0 }); setShowSppModal(true); }} className="mt-1 flex w-fit rounded bg-pink-600 px-2 py-1 text-xs font-medium text-white hover:bg-pink-700">Record SPP Weight</button>;
    }
    return null;
  };

  const getActionButtons = (round: any) => {
    if (round.spoilageApprovalStatus === 'pending') {
      const summary = <span className="rounded border border-red-200 bg-red-50 px-2 py-1 text-[10px] font-semibold text-red-700">Spoilage: {round.spoilageRequestedQuantity?.toFixed(2)} {round.spoilageUnit || 'kg'} · {round.spoilageReason || 'Reason not provided'} · {round.spoilageReportedBy || 'Staff'}</span>;
      if (!isOwner) return <div className="flex flex-wrap items-center gap-1">{summary}<span className="rounded border border-amber-200 bg-amber-50 px-2 py-1 text-[10px] font-semibold text-amber-700">Awaiting owner approval</span></div>;
      return <div className="flex flex-wrap items-center gap-1">{summary}<button onClick={async () => { try { await handleApproveSpoilage(round.id); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }} className="rounded bg-emerald-600 px-2 py-1 text-xs font-semibold text-white hover:bg-emerald-700">Approve</button><button onClick={async () => { try { await handleRejectSpoilage(round.id); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }} className="rounded bg-slate-600 px-2 py-1 text-xs font-semibold text-white hover:bg-slate-700">Reject</button></div>;
    }
    if (round.pan111ApprovalStatus === 'pending') {
      return canForceStage ? <div className="flex flex-wrap items-center gap-1"><span className="rounded border border-amber-200 bg-amber-50 px-2 py-1 text-[10px] font-semibold text-amber-700">PAN111 {round.pan111RequestedWeight?.toFixed(2)} kg · {round.pan111ApprovalReason}</span><button onClick={async () => { try { await handleApprovePan111(round.id); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }} className="rounded bg-emerald-600 px-2 py-1 text-xs font-semibold text-white hover:bg-emerald-700">Approve</button><button onClick={async () => { try { await handleRejectPan111(round.id); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }} className="rounded bg-red-600 px-2 py-1 text-xs font-semibold text-white hover:bg-red-700">Reject</button></div> : <span className="rounded border border-amber-200 bg-amber-50 px-2 py-1 text-[10px] font-semibold text-amber-700">Awaiting PAN111 approval</span>;
    }
    const canReport = !round.locked && !['cancelled', 'handed_over', 'spoiled', 'spoilage_pending'].includes(round.status);
    const reportButton = canReport ? <button onClick={() => openSpoilageModal(round.id)} className="flex w-fit items-center gap-1 rounded border border-red-200 bg-red-50 px-2 py-1 text-xs font-semibold text-red-700 hover:bg-red-100"><AlertTriangle className="h-3 w-3" /> Report Spoilage</button> : null;
    const linkedStock = reconciledFinishedStock.filter(stock => (stock.sourceRoundId === round.id||stock.mixedCaseParts?.some(p=>p.source.roundId===round.id))&&(stock.totalPackets>0||stock.cases>0||(stock.weightKg||0)>0||(stock.looseWeightKg||0)>0));
    const hasAwaitingStock = linkedStock.some(stock => stock.status === 'awaiting_handover'||stock.status==='returned');
    const hasHandedOverStock = linkedStock.length > 0 && linkedStock.every(stock => stock.status === 'handed_over');
    const distributionLabel = hasAwaitingStock
      ? <span className="rounded border border-emerald-200 bg-emerald-50 px-2 py-1 text-[10px] font-semibold text-emerald-700">{round.status === 'packed' ? 'Fully packed' : 'Packed stock'} · Awaiting distribution</span>
        : hasHandedOverStock
        ? <span className="rounded border border-slate-200 bg-slate-100 px-2 py-1 text-[10px] font-semibold text-slate-600">Handed to distribution</span>
        : round.status === 'packed'
          ? <span className="rounded border border-amber-200 bg-amber-50 px-2 py-1 text-[10px] font-semibold text-amber-700">Fully packed · Stock link needs review</span>
          : null;
    return distributionLabel ? <div className="flex flex-wrap items-center gap-1">{reportButton}{distributionLabel}</div> : reportButton;
  };

  const selectedPackRound = selectedRound ? productionRounds.find(r => r.id === selectedRound) : undefined;
  const allowedPackSkus = selectedPackRound && (selectedPackRound.type === 'D' || selectedPackRound.type === 'C/S')
    ? getAllowedPaneerSkus(selectedPackRound.type, selectedPackRound.cuttingType)
    : [];

  const handleExport = async () => {
    if (pendingSaveHandlers.current.has('handleExport')) return;
    pendingSaveHandlers.current.add('handleExport');
    try {
    if (!isOwner) {
      showToast('error', 'Only the owner can export operational records');
      return;
    }
    if (!activeMilkLot || isExporting) return;
    setIsExporting(true);
    try {
      await exportProductionBoardWorkbook({
        lot: activeMilkLot,
        shifts: productionShifts,
        rounds: productionRounds,
        cipRecords,
        crumbingBatches,
        finishedStock,
      });
      showToast('success', `Production Board for lot ${activeMilkLot.lotCode} exported to Excel`);
    } catch (error) {
      console.error('Production Board Excel export failed:', error);
      showToast('error', 'Could not create the Production Board Excel file');
    } finally {
      setIsExporting(false);
    }

    } finally { pendingSaveHandlers.current.delete('handleExport'); }
  };

  return (
    <div className="production-board-page min-w-0 w-full max-w-full space-y-4">
      {/* Header */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-lg font-bold text-slate-900">Digital Production Board</h2>
            <span className="px-2 py-0.5 bg-emerald-100 text-emerald-700 text-xs font-medium rounded-full">LIVE</span>
          </div>
          <p className="text-sm text-slate-500 mt-0.5">
            Milk Lot: <span className="font-medium text-slate-700">{activeMilkLot?.lotCode ?? 'No lot selected'}</span>
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          {isOwner && (
            <button
              type="button"
              onClick={handleExport}
              disabled={!activeMilkLot || isExporting}
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium border border-emerald-300 bg-white text-emerald-700 hover:bg-emerald-50 transition-colors disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Download className="w-4 h-4" /> {isExporting ? 'Exporting…' : 'Export Excel'}
            </button>
          )}
          <select
            value={selectedMilkLotId}
            onChange={(event) => setFilters(current => ({ ...current, milkLot: event.target.value, shift: 'all' }))}
            className="px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm font-medium text-slate-700"
            aria-label="Select production milk lot"
          >
            {milkLots.slice(0, 4).map((lot) => (
              <option key={lot.id} value={lot.id}>Lot {lot.lotCode}</option>
            ))}
            {milkLots.length > 4 && <option disabled>Older lots</option>}
            {milkLots.slice(4).map((lot) => (
              <option key={lot.id} value={lot.id}>Lot {lot.lotCode}</option>
            ))}
          </select>
          {activeTab === 'paneer' && (
            <button onClick={() => setShowPan111Modal(true)} className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium bg-amber-600 text-white hover:bg-amber-700 transition-colors">
              <AlertTriangle className="w-4 h-4" /> Record PAN111
            </button>
          )}
          {activeTab === 'paneer' && (
            <button onClick={() => setShowFilters(!showFilters)} className={`flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium border transition-colors ${showFilters ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'}`}>
              <Filter className="w-4 h-4" /> Filters{(filters.status !== 'all' || filters.type !== 'all' || filters.shift !== 'all' || filters.balance !== 'all' || filters.workflow !== 'all' || filters.query) ? ` · ${[filters.status !== 'all', filters.type !== 'all', filters.shift !== 'all', filters.balance !== 'all', filters.workflow !== 'all', Boolean(filters.query)].filter(Boolean).length}` : ''}
            </button>
          )}
          {activeTab === 'paneer' && (
            <button onClick={openNewShiftModal} className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium bg-indigo-600 text-white hover:bg-indigo-700 transition-colors">
              <Plus className="w-4 h-4" /> New Shift
            </button>
          )}
          {activeTab === 'paneer' && (
            <button onClick={openNewRoundModal} className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium bg-emerald-600 text-white hover:bg-emerald-700 transition-colors">
              <Plus className="w-4 h-4" /> New Round
            </button>
          )}
        </div>
      </div>

      {/* Master Product Tabs */}
      <div className="min-w-0 max-w-full overflow-hidden rounded-xl border border-slate-200 bg-white p-2">
        <div className="min-w-0 max-w-full overflow-x-auto overscroll-x-contain" role="region" aria-label="Production product tabs" tabIndex={0}>
        <div role="tablist" aria-label="Production product tabs" className="flex min-w-[840px] gap-1">
          <button
            onClick={() => setActiveTab('paneer')}
            role="tab"
            aria-selected={activeTab === 'paneer'}
            className={`min-w-0 flex-1 whitespace-nowrap px-4 py-2.5 rounded-lg text-sm font-semibold transition-all ${
              activeTab === 'paneer'
                ? 'bg-emerald-600 text-white shadow-sm'
                : 'bg-slate-50 text-slate-600 hover:bg-slate-100'
            }`}
          >
            🧀 Paneer
          </button>
          <button
            onClick={() => setActiveTab('halloumi')}
            role="tab"
            aria-selected={activeTab === 'halloumi'}
            className={`min-w-0 flex-1 whitespace-nowrap px-4 py-2.5 rounded-lg text-sm font-semibold transition-all ${
              activeTab === 'halloumi'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'bg-slate-50 text-slate-600 hover:bg-slate-100'
            }`}
          >
            🥙 Halloumi
          </button>
          <button
            onClick={() => setActiveTab('amassi')}
            role="tab"
            aria-selected={activeTab === 'amassi'}
            className={`min-w-0 flex-1 whitespace-nowrap px-4 py-2.5 rounded-lg text-sm font-semibold transition-all ${
              activeTab === 'amassi'
                ? 'bg-cyan-600 text-white shadow-sm'
                : 'bg-slate-50 text-slate-600 hover:bg-slate-100'
            }`}
          >
            🥛 Amassi
          </button>
          <button
            onClick={() => setActiveTab('butter')}
            role="tab"
            aria-selected={activeTab === 'butter'}
            className={`min-w-0 flex-1 whitespace-nowrap px-4 py-2.5 rounded-lg text-sm font-semibold transition-all ${
              activeTab === 'butter'
                ? 'bg-amber-600 text-white shadow-sm'
                : 'bg-slate-50 text-slate-600 hover:bg-slate-100'
            }`}
          >
            🧈 Butter
          </button>
          <button
            onClick={() => setActiveTab('ghee')}
            role="tab"
            aria-selected={activeTab === 'ghee'}
            className={`min-w-0 flex-1 whitespace-nowrap px-4 py-2.5 rounded-lg text-sm font-semibold transition-all ${
              activeTab === 'ghee'
                ? 'bg-orange-600 text-white shadow-sm'
                : 'bg-slate-50 text-slate-600 hover:bg-slate-100'
            }`}
          >
            🫙 Ghee
          </button>
          <button
            onClick={() => setActiveTab('crumbing')}
            role="tab"
            aria-selected={activeTab === 'crumbing'}
            className={`min-w-0 flex-1 whitespace-nowrap px-4 py-2.5 rounded-lg text-sm font-semibold transition-all ${
              activeTab === 'crumbing'
                ? 'bg-pink-600 text-white shadow-sm'
                : 'bg-slate-50 text-slate-600 hover:bg-slate-100'
            }`}
          >
            🍗 Crumbing
          </button>
          <button
            onClick={() => setActiveTab('breads')}
            role="tab"
            aria-selected={activeTab === 'breads'}
            className={`min-w-0 flex-1 whitespace-nowrap px-4 py-2.5 rounded-lg text-sm font-semibold transition-all ${
              activeTab === 'breads'
                ? 'bg-rose-600 text-white shadow-sm'
                : 'bg-slate-50 text-slate-600 hover:bg-slate-100'
            }`}
          >
            🫓 Breads
          </button>
        </div>
        </div>
      </div>

      {activeTab==='paneer'&&activeMilkLot&&<><PaneerBagStatus lotId={activeMilkLot.id}/><MixedPaneerCases lotId={activeMilkLot.id}/><PaneerTrayRetentionPanel lotId={activeMilkLot.id}/><PaneerScrambleReconciliation lotId={activeMilkLot.id} open={showPan111Modal} onClose={()=>setShowPan111Modal(false)}/></>}

      {/* Paneer Tab Content */}
      {activeTab === 'paneer' && (
        <>
      {!hasSelectedLotBoard && activeMilkLot && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <p className="text-sm font-semibold text-emerald-900">Fresh production board for lot {activeMilkLot.lotCode}</p>
            <p className="text-sm text-emerald-700 mt-1">
                  {activeMilkLot.receiptStatus === 'planned' ? 'Receipt volume pending' : `${activeMilkLot.litresReceived.toLocaleString()} L received`}. No shifts or rounds have been created for this lot yet.
            </p>
          </div>
          <button onClick={openNewShiftModal} className="shrink-0 flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium bg-indigo-600 text-white hover:bg-indigo-700 transition-colors">
            <Plus className="w-4 h-4" /> Create first shift
          </button>
        </div>
      )}
      {/* FIFO Warning Banner */}
      {hasFifoViolation && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 flex items-start gap-2">
          <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
          <div>
            <p className="text-sm font-medium text-amber-800">FIFO Notice</p>
            <p className="text-xs text-amber-700 mt-0.5">
              Older frozen stock exists. Consider packing oldest batches first.
            </p>
          </div>
        </div>
      )}

      {/* Filters */}
      {showFilters && (
        <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-5 gap-3">
          <div className="sm:col-span-2">
            <label className="text-xs font-medium text-slate-500 uppercase tracking-wide">Search rounds</label>
            <input value={filters.query} onChange={(e) => setFilters({ ...filters, query: e.target.value })} placeholder="Batch, S5/R2, cutter, team..." className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm" />
          </div>
          <div>
            <label className="text-xs font-medium text-slate-500 uppercase tracking-wide">Milk Lot</label>
            <select value={selectedMilkLotId} onChange={(e) => setFilters({ ...filters, milkLot: e.target.value, shift: 'all' })} className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white">
              {milkLots.map((lot) => <option key={lot.id} value={lot.id}>{lot.lotCode}</option>)}
            </select>
          </div>
          <div>
            <label className="text-xs font-medium text-slate-500 uppercase tracking-wide">Status</label>
            <select value={filters.status} onChange={(e) => setFilters({ ...filters, status: e.target.value })} className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white">
              <option value="all">All Statuses</option>
              {[...statusFlow, 'chiller_storage', 'spp_pending', 'pan111_pending', 'cancelled'].map((s) => <option key={s} value={s}>{statusLabels[s] || s}</option>)}
            </select>
          </div>
          <div>
            <label className="text-xs font-medium text-slate-500 uppercase tracking-wide">Type</label>
            <select value={filters.type} onChange={(e) => setFilters({ ...filters, type: e.target.value })} className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white">
              <option value="all">All Types</option>
              <option value="D">D (Malai)</option>
              <option value="C/S">C/S (Rozana)</option>
            </select>
          </div>
          <div>
            <label className="text-xs font-medium text-slate-500 uppercase tracking-wide">Shift</label>
            <select value={filters.shift} onChange={(e) => setFilters({ ...filters, shift: e.target.value })} className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white">
              <option value="all">All Shifts</option>
              {productionShifts.map(s => <option key={s.id} value={s.id}>Shift {s.shiftNumber}</option>)}
            </select>
          </div>
          <div>
            <label className="text-xs font-medium text-slate-500 uppercase tracking-wide">Packing balance</label>
            <select value={filters.balance} onChange={(e) => setFilters({ ...filters, balance: e.target.value })} className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white">
              <option value="all">All balances</option>
              <option value="balance_left">Balance left</option>
              <option value="overpacked">Over-packed</option>
              <option value="fully_packed">Fully packed</option>
              <option value="no_balance">No balance recorded</option>
              <option value="no_packing_recorded">No packing recorded</option>
            </select>
          </div>
          <div>
            <label className="text-xs font-medium text-slate-500 uppercase tracking-wide">Workflow</label>
            <select value={filters.workflow} onChange={(e) => setFilters({ ...filters, workflow: e.target.value })} className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white">
              <option value="all">All workflows</option>
              <option value="spp">SPP pieces</option>
              <option value="pan111">PAN111</option>
              <option value="clingwrapped">Clingwrapped</option>
            </select>
          </div>
          </div>
          <div className="flex items-center justify-between gap-3 border-t border-slate-100 pt-3">
            <p className="text-xs text-slate-500">Showing {paneerRounds.length} matching Paneer round{paneerRounds.length === 1 ? '' : 's'}.</p>
            <button onClick={() => setFilters({ milkLot: selectedMilkLotId, status: 'all', type: 'all', shift: 'all', balance: 'all', workflow: 'all', query: '' })} className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50">Clear filters</button>
          </div>
        </div>
      )}

      {/* Status legend */}
      <div className="bg-white rounded-xl border border-slate-200 p-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
          <span className="font-medium text-slate-500 mr-2">Status Flow:</span>
          {statusFlow.map((step) => (
            <span key={step} className="flex items-center gap-1">
              <span className={`w-2 h-2 rounded-full ${statusColors[step]}`} />
              <span className="text-slate-600">{statusLabels[step]}</span>
            </span>
          ))}
        </div>
      </div>

      <div className="bg-white rounded-xl border border-slate-200 p-4">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Cleaning & CIP</h2>
            <p className="text-xs text-slate-500 mt-0.5">Lot {activeMilkLot?.lotCode || '—'} · daily CIP is recorded at each shift change. Click a record to audit its checklist.</p>
          </div>
          <div className="flex items-center gap-2 text-xs">
            <span className="px-2 py-1 rounded-full bg-slate-100 text-slate-700">Daily records: {selectedLotDailyCips.length}</span>
            <span className={`px-2 py-1 rounded-full ${selectedLotWeeklyCip ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'}`}>
              Weekly: {selectedLotWeeklyCip ? 'Recorded' : 'Pending'}
            </span>
          </div>
        </div>
        {selectedLotPendingCip && (
          <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 flex flex-wrap items-center justify-between gap-3">
            <div className="text-sm text-amber-900">
              <p className="font-semibold">CIP handed over from Shift {selectedLotPendingCip.shiftNumber || '—'}</p>
              <p className="text-xs mt-0.5">{selectedLotPendingCip.completedSteps?.length || 0} checklist step(s) recorded. It must be accepted and completed before the receiving shift is closed.</p>
            </div>
            {(() => {
              const targetShift = productionShifts.find(shift =>
                shift.milkLotId === selectedLotPendingCip.milkLotId &&
                shift.status === 'active' &&
                (shift.id === selectedLotPendingCip.handoverToShiftId || shift.shiftNumber === selectedLotPendingCip.handoverToShiftNumber)
              );
              return targetShift ? (
                <button
                  type="button"
                  onClick={() => {
                    setDailyCipShiftId(targetShift.id);
                    setDailyCipRecordId(selectedLotPendingCip.id);
                    setDailyCipMode('resume');
                    setDailyCipForm(current => ({
                      ...current,
                      recordedBy: typeof window === 'undefined' ? current.recordedBy : window.localStorage.getItem('vejoy_user_username') || current.recordedBy,
                      supervisorName: '',
                      supervisorConfirmed: false,
                      completedSteps: selectedLotPendingCip.completedSteps || [],
                      notes: selectedLotPendingCip.notes || '',
                    }));
                    setShowDailyCipModal(true);
                  }}
                  className="px-3 py-2 rounded-lg bg-amber-600 text-white text-xs font-semibold hover:bg-amber-700"
                >
                  Accept & resume CIP
                </button>
              ) : (
                <span className="text-xs font-medium text-amber-800">Waiting for Shift {selectedLotPendingCip.handoverToShiftNumber || 'next'} to open</span>
              );
            })()}
          </div>
        )}
        {selectedLotCipRecords.length > 0 ? (
          <div className="mt-3 flex flex-wrap gap-2 max-h-32 overflow-y-auto">
            {selectedLotCipRecords.map(record => (
              <button
                key={record.id}
                type="button"
                onClick={() => { setSelectedCipRecordId(record.id); setShowCipDetailsModal(true); }}
                className="text-left text-xs px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-slate-600 hover:bg-indigo-50 hover:border-indigo-200 hover:text-indigo-700 transition-colors"
                title="Open CIP audit record"
              >
                {record.frequency === 'daily' ? `Shift ${record.shiftNumber || '—'} · ` : ''}{cipCycleLabel(record)} · {record.status === 'handed_over' ? 'Handed over' : 'Complete'}
              </button>
            ))}
          </div>
        ) : (
          <p className="text-xs text-slate-500 mt-3">No CIP records have been logged for this lot yet.</p>
        )}
      </div>

      {/* Production board grouped by shift */}
      <div className="grid min-w-0 grid-cols-2 gap-2 rounded-xl border border-violet-200 bg-violet-50 p-3 md:hidden" aria-label="Find a paneer round on phone">
        <label className="min-w-0 text-xs font-semibold text-violet-900">Find round<input aria-label="Find paneer round on phone" value={filters.query} onChange={e=>setFilters({...filters,query:e.target.value})} placeholder="e.g. S1/R2" className="mt-1 w-full min-w-0 rounded-lg border border-violet-200 bg-white px-2 py-2 text-base"/></label>
        <label className="min-w-0 text-xs font-semibold text-violet-900">Shift<select aria-label="Phone shift filter" value={filters.shift} onChange={e=>setFilters({...filters,shift:e.target.value})} className="mt-1 w-full min-w-0 rounded-lg border border-violet-200 bg-white px-2 py-2 text-base"><option value="all">All shifts</option>{productionShifts.filter(s=>s.milkLotId===selectedMilkLotId).map(s=><option key={s.id} value={s.id}>Shift {s.shiftNumber}</option>)}</select></label>
      </div>
      <div className="space-y-4">
        {activeShifts.map((shift) => {
          const rounds = groupedByShift[shift.id] || [];
          if (rounds.length === 0 && filters.shift === 'all' && filters.status === 'all') return null;
          
          const isCollapsed = collapsedShifts.has(shift.id);
          
          return (
            <div key={shift.id} className="bg-white rounded-xl border border-slate-200 overflow-hidden">
              {/* Shift header */}
              <div className={`px-3 py-3 border-b flex flex-col gap-3 sm:px-4 sm:flex-row sm:items-center sm:justify-between ${
                shift.status === 'active' ? 'bg-indigo-50 border-indigo-200' :
                shift.status === 'completed' ? 'bg-slate-50 border-slate-200' :
                'bg-amber-50 border-amber-200'
              }`}>
                <div className="flex items-center gap-3 flex-1">
                  <span className={`w-8 h-8 rounded-full text-white text-sm font-bold flex items-center justify-center ${
                    shift.status === 'active' ? 'bg-indigo-600' :
                    shift.status === 'completed' ? 'bg-slate-500' :
                    'bg-amber-500'
                  }`}>
                    {shift.shiftNumber}
                  </span>
                  <div className="flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-semibold text-slate-900">Shift {shift.shiftNumber}</span>
                      <span className={`px-1.5 py-0.5 rounded text-[10px] font-medium uppercase ${
                        shift.status === 'active' ? 'bg-indigo-100 text-indigo-700' :
                        shift.status === 'completed' ? 'bg-slate-200 text-slate-600' :
                        'bg-amber-100 text-amber-700'
                      }`}>
                        {shift.status === 'active' ? 'Open' : shift.status === 'completed' ? 'Closed' : 'Scheduled'}
                      </span>
                      <span className="text-xs text-slate-600 font-medium">Batch: {shift.milkLotCode}</span>
                    </div>
                    <div className="flex items-center gap-3 text-xs text-slate-500 mt-0.5 flex-wrap">
                      <span className="flex items-center gap-1">
                        <Users className="w-3 h-3" /> {shift.team.join(', ')}
                      </span>
                      <span className="flex items-center gap-1">
                        <Clock className="w-3 h-3" /> {new Date(shift.startedAt).toLocaleString('en-GB', { 
                          day: '2-digit', 
                          month: 'short',
                          hour: '2-digit', 
                          minute: '2-digit' 
                        })}
                      </span>
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                  <span className="text-xs text-slate-500">{rounds.length} round{rounds.length !== 1 ? 's' : ''}</span>
                  {canForceStage && !productionRounds.some(round => round.shiftId === shift.id) && (
                    <button onClick={async () => { try { await handleDeleteShift(shift.id); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }} className="flex items-center gap-1 px-2 py-1 rounded text-xs font-medium border border-red-200 bg-red-50 text-red-700 hover:bg-red-100 transition-colors">
                      <Trash2 className="w-3 h-3" /> Close unused shift
                    </button>
                  )}
                  {shift.status === 'active' && (
                    <button onClick={async () => { try { await handleEndShift(shift.id); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }} className="flex items-center gap-1 px-2 py-1 bg-slate-100 text-slate-700 rounded text-xs font-medium hover:bg-slate-200 transition-colors">
                      <Square className="w-3 h-3" /> End Shift
                    </button>
                  )}
                  <button 
                    onClick={() => {
                      const newCollapsed = new Set(collapsedShifts);
                      if (isCollapsed) {
                        newCollapsed.delete(shift.id);
                      } else {
                        newCollapsed.add(shift.id);
                      }
                      setCollapsedShifts(newCollapsed);
                    }}
                    className="flex items-center gap-1 px-2 py-1 bg-slate-100 text-slate-700 rounded text-xs font-medium hover:bg-slate-200 transition-colors"
                  >
                    {isCollapsed ? <ChevronDown className="w-3 h-3" /> : <ChevronUp className="w-3 h-3" />}
                    {isCollapsed ? 'Expand' : 'Collapse'}
                  </button>
                </div>
              </div>

              {/* Rounds table */}
              {!isCollapsed && rounds.length > 0 ? (
                <>
                <PaneerBoardView active={phoneBoard}>
                <div className="space-y-3 bg-slate-50 p-3 md:hidden">
                  {rounds.map((round) => {
                    const blockCount = round.numberOfBlocks ?? round.blockWeights?.length ?? 0;
                    const remainingBalance = getPaneerRoundRemainingBalance(round);
                    return (
                    <article key={round.id} className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
                      <div className="flex items-start justify-between gap-3 border-b border-slate-100 p-3">
                        <div className="min-w-0">
                          <button type="button" onClick={() => { setHistoryRoundId(round.id); setShowHistoryModal(true); }} className="font-mono text-base font-bold text-slate-900 hover:text-indigo-600">{roundDisplayCode(round)}</button>
                          <button type="button" onClick={() => { setHistoryRoundId(round.id); setShowHistoryModal(true); }} className="mt-1 block text-xs font-semibold text-indigo-600">View history</button>
                        </div>
                        <div className="flex shrink-0 flex-col items-end gap-1">
                          <span className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-sm font-bold text-slate-700">{round.type}</span>
                          {round.locked && <span className="inline-flex items-center gap-1 text-[10px] text-slate-500"><Lock className="h-3 w-3" /> Locked</span>}
                        </div>
                      </div>

                      <div className="phone-paneer-card min-w-0 space-y-4 p-3">
                        <section>
                          <p className="mb-1.5 text-[10px] font-bold uppercase tracking-wide text-slate-500">Current stage</p>
                          <div className="flex flex-wrap items-center gap-2">
                            {canForceStage && !round.locked ? (
                              <select value={round.status} onChange={async (event) => { try { await handleStageChange(round.id, event.target.value); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }} className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2 py-2 text-sm font-semibold text-slate-700" aria-label={`Current stage for round ${round.roundNumber}`}>
                                {editableStageOptions.map(stage => <option key={stage} value={stage}>{statusLabels[stage] || stage}</option>)}
                              </select>
                            ) : <span className="min-w-0 rounded-lg border border-slate-200 bg-white px-2 py-2 text-sm font-semibold text-slate-700">{statusLabels[round.status] || round.status}</span>}
                            <span className={`inline-flex rounded-full px-2 py-1 text-[10px] font-medium text-white ${statusColors[round.status]}`}>{statusLabels[round.status] || round.status}</span>
                          </div>
                          <div className="mt-3 max-w-full overflow-x-auto overscroll-x-contain pb-1"><StatusPipeline currentStatus={round.status} /></div>
                          {round.startTime && <div className="mt-2 text-[10px] text-slate-500">Started {new Date(round.startTime).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}</div>}
                          {round.status === 'cooling' && round.coolingStartedAt && round.coolingLocation && <PaneerCountdown round={round}>{timer => <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                            <span className="font-mono font-bold">{formatTime(timer)}</span>
                            <span className="text-slate-500">{round.coolingLocation === 'tank' ? 'Cooling Tank · 90 min' : 'Chiller · 120 min'}</span>
                            {timer === 0 && <button onClick={async () => { try { await handleStartResting(round.id); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }} className="rounded bg-teal-500 px-2 py-1 font-medium text-white">Start Resting</button>}
                          </div>}</PaneerCountdown>}
                          {getStageActionButtons(round)}
                        </section>
                        <section className="grid grid-cols-2 gap-2 rounded-lg bg-slate-50 p-2.5">
                          <label className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Milk quantity
                            <input type="number" min="1" value={(round.actualInput > 0 ? round.actualInput : round.plannedInput) || ''} onChange={async (event) => {try { const quantity = Math.max(1, parseInt(event.target.value) || 1); await updateProductionRound(round.id, { plannedInput: quantity, actualInput: quantity }); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); }}} className="mt-1 w-full min-w-0 rounded-lg border border-slate-200 bg-white px-2 py-2 text-sm font-medium text-slate-700" aria-label={`Milk quantity for round ${round.roundNumber}`} />
                          </label>
                          <div><p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Milk temperature</p><p className="mt-1 rounded-lg border border-slate-200 bg-white px-2 py-2 text-sm font-medium text-slate-700">{round.startingTemperature !== undefined ? `${round.startingTemperature}°C` : '—'}</p></div>
                          <div><p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Blocks</p>{round.blockWeights?.length ? <button onClick={() => openBlockWeights(round.id)} className="mt-1 w-full rounded-lg border border-indigo-200 bg-indigo-50 px-2 py-2 text-left text-sm font-semibold text-indigo-700">{blockCount} blocks · review</button> : <p className="mt-1 rounded-lg border border-slate-200 bg-white px-2 py-2 text-sm text-slate-500">{blockCount || '—'}</p>}</div>
                          <div><p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Block weight</p><p className="mt-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-2 text-sm font-bold text-emerald-700">{round.outputWeight > 0 ? `${round.outputWeight.toFixed(2)} kg` : '—'}</p></div>
                        </section>
                          <PaneerTraceReview round={round} lot={milkLots.find(l=>l.id===round.milkLotId)}/>


                        <section>
                          <p className="mb-1.5 text-[10px] font-bold uppercase tracking-wide text-slate-500">Type &amp; cream</p>
                          <div className="flex flex-wrap gap-1.5">
                            {canRequestTypeChange && (round.type === 'D' || round.type === 'C/S') && round.typeChangeRequest?.status === 'pending' && canForceStage && <button type="button" onClick={() => openTypeChangeModal(round.id)} className="flex items-center gap-1 rounded border border-amber-200 bg-amber-50 px-2 py-1.5 text-xs font-semibold text-amber-800"><ArrowLeftRight className="h-3 w-3" /> Review request</button>}
                            {canRequestTypeChange && (round.type === 'D' || round.type === 'C/S') && round.typeChangeRequest?.status === 'pending' && !canForceStage && <span className="flex items-center gap-1 rounded border border-amber-200 bg-amber-50 px-2 py-1.5 text-xs font-semibold text-amber-800"><Clock className="h-3 w-3" /> Change pending</span>}
                            {canRequestTypeChange && (round.type === 'D' || round.type === 'C/S') && round.typeChangeRequest?.status !== 'pending' && <button type="button" onClick={() => openTypeChangeModal(round.id)} className="flex items-center gap-1 rounded border border-indigo-200 bg-indigo-50 px-2 py-1.5 text-xs font-semibold text-indigo-700"><ArrowLeftRight className="h-3 w-3" /> Request type change</button>}
                            {round.creamRecovered !== undefined && <button type="button" onClick={() => openCreamDetails(round.id)} className="rounded border border-amber-200 bg-amber-50 px-2 py-1.5 text-xs font-semibold text-amber-700">Cream {round.creamRecovered.toFixed(2)} kg{round.creamRecoveredBy ? ` · ${round.creamRecoveredBy}` : ''}</button>}
                          </div>
                          {renderCreamAction(round)}
                        </section>

                        <section>
                          <p className="mb-1.5 text-[10px] font-bold uppercase tracking-wide text-slate-500">Cutting</p>
                          <div className="flex flex-wrap items-center gap-2">
                            {round.cuttingType || round.status === 'ready_cutting' ? <select value={round.cuttingType || ''} onChange={async (event) => { try { await updateProductionRound(round.id, { cuttingType: event.target.value || undefined }); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }} className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2 py-2 text-sm" aria-label={`Cutting option for round ${round.roundNumber}`}><option value="">Select cut</option><option value="400g cubes">400g cubes</option><option value="200g cubes">200g cubes</option><option value="Restaurant blocks">Restaurant blocks</option><option value="SPP pieces">SPP pieces</option><option value="Clingwrapped / Stored">Clingwrapped / Stored</option></select> : round.status === 'clingwrapped' ? <span className="rounded-lg border border-pink-200 bg-pink-50 px-2 py-1.5 text-xs font-medium text-pink-600">Clingwrapped</span> : <span className="text-sm text-slate-400">Not recorded</span>}
                            {round.cutBy && <span className="text-xs text-slate-500">By {round.cutBy}</span>}
                          </div>
                          {getCutActionButtons(round)}
                          <PaneerAfterCutting round={round}/>
                          <RoundTrayStatus round={round} rounds={productionRounds}/>
                        </section>

                        <section>
                          <p className="mb-1.5 text-[10px] font-bold uppercase tracking-wide text-slate-500">Packed SKUs</p>
                          {round.packedSkus?.length ? <div className="space-y-1.5">{round.packedSkus.map((pack, packIndex) => {
                            const historyEvent = getPackingAuditEvent(round, packIndex);
                            const recordedBy = pack.recordedBy || historyEvent?.recordedBy || 'Recorder not captured';
                            const recordedAtValue = pack.recordedAt || historyEvent?.occurredAt;
                            const recordedAt = recordedAtValue ? new Date(recordedAtValue).toLocaleString('en-GB') : 'timestamp not captured';
                            const packLabel = pack.weightKg !== undefined ? `${pack.sku}: ${pack.weightKg.toFixed(2)} kg` : pack.looseWeightKg !== undefined ? `${pack.sku}: ${pack.cases}c × ${(pack.caseWeightKg ?? getDefaultPaneerCaseWeightKg(paneerSkuByCode[pack.sku])).toFixed(2)} kg + ${pack.looseWeightKg.toFixed(2)} kg loose` : `${pack.sku}: ${pack.cases}c + ${loosePackingBalance(round,pack,packIndex,traceState).remaining} loose remaining`;
                            return <div key={`${pack.sku}-${packIndex}`} className="flex flex-wrap items-center gap-1"><button type="button" onClick={() => setPackingAuditSelection({ roundId: round.id, packIndex })} title={`Packed by ${recordedBy} on ${recordedAt}`} className="max-w-full rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1.5 text-left text-xs font-semibold text-emerald-700">{packLabel}</button>{isOwner && <button type="button" onClick={() => openPackingCorrection(round, packIndex)} className="rounded border border-amber-200 bg-amber-50 px-2 py-1.5 text-xs font-semibold text-amber-700">Correct</button>}</div>;
                          })}</div> : <p className="text-sm text-slate-400">Nothing packed yet</p>}
                          <RoundLooseStatus round={round} state={traceState}/>
                          {round.pan111ApprovalStatus === 'pending' && <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-2 py-1.5 text-xs font-semibold text-amber-700">PAN111 pending: {round.pan111RequestedWeight?.toFixed(2)} kg</div>}
                          {remainingBalance !== undefined && remainingBalance < -0.01 && <p className={`mt-2 text-xs font-semibold ${roundLossReviewWaived(round,traceState)?'text-violet-700':'text-red-700'}`}>Overpacked difference: {(-remainingBalance).toFixed(2)} kg · {roundLossReviewWaived(round,traceState)?'Review waived':'review source records'}</p>}
                          {['cut', 'chiller_storage', 'frozen', 'packed'].includes(round.status) && !round.locked && round.pan111ApprovalStatus !== 'pending' && <button onClick={() => { setSelectedRound(round.id); setEditingPackIndex(null); setPackForm(emptyPackForm); setShowPackModal(true); }} className="mt-2 flex w-full items-center justify-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-700"><Package className="h-3.5 w-3.5" />{round.packedSkus?.length ? '+ Add Packing' : 'Pack'}</button>}
                        </section>

                        {!round.locked && <section><p className="mb-1.5 text-[10px] font-bold uppercase tracking-wide text-slate-500">Actions</p><div className="flex flex-wrap gap-2">{getActionButtons(round)}{canForceStage && round.status === 'scheduled' && <button onClick={async () => { try { await handleDeleteRound(round.id); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }} className="flex items-center gap-1 rounded border border-red-200 bg-red-50 px-2 py-1.5 text-xs font-semibold text-red-700"><Trash2 className="h-3 w-3" />Cancel</button>}{canForceStage && round.status !== 'scheduled' && <button onClick={async () => { try { await handleCancelRound(round.id); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }} className="flex items-center gap-1 rounded border border-red-200 bg-red-50 px-2 py-1.5 text-xs font-semibold text-red-700"><XCircle className="h-3 w-3" />Cancel</button>}</div></section>}
                      </div>
                    </article>
                    );
                  })}
                </div>

                </PaneerBoardView>
                <PaneerBoardView active={!phoneBoard}>
                <div className="hidden w-full min-w-0 max-w-full overflow-x-auto md:block">
                  <table className="production-board-table w-full text-xs">
                    <colgroup>
                      <col style={{ width: '9rem' }} />
                      <col style={{ width: '9rem' }} />
                      <col style={{ width: '7rem' }} />
                      <col style={{ width: '11rem' }} />
                      <col style={{ width: '12rem' }} />
                      <col style={{ width: '7rem' }} />
                      <col style={{ width: '12rem' }} />
                      <col style={{ width: '9rem' }} />
                      <col style={{ width: '14rem' }} />
                      <col style={{ width: '16rem' }} />
                      <col style={{ width: '8rem' }} />
                    </colgroup>
                    <thead>
                      <tr className="border-b border-slate-100">
                        <th className="sticky left-0 z-20 bg-white px-2 py-2 text-left font-medium text-slate-500 text-[10px] uppercase tracking-wide shadow-[2px_0_3px_rgba(15,23,42,0.08)]">Batch ID</th>
                        <th className="px-2 py-2 text-left font-medium text-slate-500 text-[10px] uppercase tracking-wide">Milk Qty</th>
                        <th className="px-2 py-2 text-left font-medium text-slate-500 text-[10px] uppercase tracking-wide">Milk °C</th>
                        <th className="px-2 py-2 text-left font-medium text-slate-500 text-[10px] uppercase tracking-wide">Type</th>
                        <th className="px-2 py-2 text-left font-medium text-slate-500 text-[10px] uppercase tracking-wide">Current Stage</th>
                        <th className="px-2 py-2 text-left font-medium text-slate-500 text-[10px] uppercase tracking-wide">Blocks</th>
                        <th className="px-2 py-2 text-left font-medium text-slate-500 text-[10px] uppercase tracking-wide">Block Weights</th>
                        <th className="px-2 py-2 text-left font-medium text-slate-500 text-[10px] uppercase tracking-wide">Cut By</th>
                        <th className="px-2 py-2 text-left font-medium text-slate-500 text-[10px] uppercase tracking-wide">Cut Into</th>
                        <th className="px-2 py-2 text-left font-medium text-slate-500 text-[10px] uppercase tracking-wide">Packed Into</th>
                        <th className="px-2 py-2 text-left font-medium text-slate-500 text-[10px] uppercase tracking-wide">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rounds.map((round) => (
                        <Fragment key={round.id}>
                        <tr className="hover:bg-slate-50/50 transition-colors">
                          <td className="sticky left-0 z-10 bg-white px-1 py-1.5 whitespace-nowrap shadow-[2px_0_3px_rgba(15,23,42,0.08)]">
                            <button
                              onClick={() => {
                                setHistoryRoundId(round.id);
                                setShowHistoryModal(true);
                              }}
                              className="inline-flex rounded-lg border border-slate-200 bg-white px-2 py-1 font-mono text-sm font-bold text-slate-900 hover:border-indigo-300 hover:text-indigo-600 transition-colors cursor-pointer"
                              title="Click to view round history"
                            >
                              {roundDisplayCode(round)}
                            </button>
                            <button onClick={() => { setHistoryRoundId(round.id); setShowHistoryModal(true); }} className="mt-1 block text-xs font-semibold text-indigo-600 hover:text-indigo-800">History</button>
                            {round.locked && (
                              <span className="inline-flex items-center gap-0.5 text-[10px] text-slate-400">
                                <Lock className="w-2.5 h-2.5" /> Locked
                              </span>
                            )}
                          </td>
                          <td className="px-1 py-1.5 text-slate-600 text-sm">
                            <input type="number" min="1" value={(round.actualInput > 0 ? round.actualInput : round.plannedInput) || ''} onChange={async (e) => {try { const quantity = Math.max(1, parseInt(e.target.value) || 1); await updateProductionRound(round.id, { plannedInput: quantity, actualInput: quantity }); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); }}} className="w-20 px-2 py-1 border border-slate-200 rounded text-sm" aria-label={`Milk quantity for round ${round.roundNumber}`} />
                          </td>
                          <td className="px-1 py-1.5 text-sm">
                            {round.startingTemperature !== undefined ? (
                              <span className="inline-flex rounded-lg border border-slate-200 bg-white px-2 py-1 font-medium text-slate-700">{round.startingTemperature}°C</span>
                            ) : '—'}
                          </td>
                          <td className="px-2 py-1.5 text-sm">
                            <span className="inline-flex rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-sm font-bold text-slate-700">{round.type}</span>
                            {canRequestTypeChange && (round.type === 'D' || round.type === 'C/S') && round.typeChangeRequest?.status === 'pending' && canForceStage && <button type="button" onClick={() => openTypeChangeModal(round.id)} className="mt-1 flex w-fit items-center gap-1 rounded border border-amber-200 bg-amber-50 px-2 py-1 text-[10px] font-semibold text-amber-800 hover:bg-amber-100"><ArrowLeftRight className="h-3 w-3" /> Review request</button>}
                            {canRequestTypeChange && (round.type === 'D' || round.type === 'C/S') && round.typeChangeRequest?.status === 'pending' && !canForceStage && <span className="mt-1 flex w-fit items-center gap-1 rounded border border-amber-200 bg-amber-50 px-2 py-1 text-[10px] font-semibold text-amber-800"><Clock className="h-3 w-3" /> Change pending · production continues</span>}
                            {canRequestTypeChange && (round.type === 'D' || round.type === 'C/S') && round.typeChangeRequest?.status !== 'pending' && <button type="button" onClick={() => openTypeChangeModal(round.id)} className="mt-1 flex w-fit items-center gap-1 rounded border border-indigo-200 bg-indigo-50 px-2 py-1 text-[10px] font-semibold text-indigo-700 hover:bg-indigo-100"><ArrowLeftRight className="h-3 w-3" /> Request type change</button>}
                            {round.creamRecovered !== undefined && <button type="button" onClick={() => openCreamDetails(round.id)} className="mt-1 flex w-fit whitespace-nowrap rounded border border-amber-200 bg-amber-50 px-2 py-1 text-[10px] font-semibold text-amber-700 hover:bg-amber-100">Cream {round.creamRecovered.toFixed(2)} kg{round.creamRecoveredBy ? ` · ${round.creamRecoveredBy}` : ''}</button>}
                            {renderCreamAction(round)}
                          </td>
                          <td className="px-2 py-1.5 text-sm">
                            {canForceStage && !round.locked ? (
                              <select value={round.status} onChange={async (e) => { try { await handleStageChange(round.id, e.target.value); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }} className="w-36 rounded-lg border border-slate-200 bg-white px-2 py-1 text-sm font-semibold text-slate-700" aria-label={`Current stage for round ${round.roundNumber}`}>
                                {editableStageOptions.map(stage => <option key={stage} value={stage}>{statusLabels[stage] || stage}</option>)}
                              </select>
                            ) : <div className="inline-flex rounded-lg border border-slate-200 bg-white px-2 py-1 font-semibold text-slate-700">{statusLabels[round.status] || round.status}</div>}
                            {round.startTime && <div className="mt-1 text-[10px] text-slate-500">{new Date(round.startTime).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}</div>}
                            {round.status === 'cooling' && round.coolingStartedAt && round.coolingLocation && <PaneerCountdown round={round}>{timer => <div className="mt-1 flex items-center gap-2 text-[10px]">
                              <span className="font-mono font-bold">{formatTime(timer)}</span>
                              <span className="text-slate-500">{round.coolingLocation === 'tank' ? 'Cooling Tank · 90 min' : 'Chiller · 120 min'}</span>
                              {timer === 0 && <span className="font-bold text-emerald-600">✓ Ready for Resting</span>}
                              {timer === 0 && <button onClick={async () => { try { await handleStartResting(round.id); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }} className="rounded bg-teal-500 px-2 py-1 text-white font-medium hover:bg-teal-600">Start Resting</button>}
                            </div>}</PaneerCountdown>}
                            {getStageActionButtons(round)}
                          </td>
                          <td className="px-2 py-1.5 text-slate-600 text-sm">{round.blockWeights?.length ? <button onClick={() => openBlockWeights(round.id)} className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2 py-1 font-medium text-indigo-700 hover:bg-indigo-100" aria-haspopup="dialog" title="Review individual block weights">{round.blockWeights.length} blocks</button> : '—'}</td>
                          <td className="px-2 py-1.5 text-sm">
                            <div className="inline-flex rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1 font-bold text-emerald-700">{round.outputWeight > 0 ? `${round.outputWeight.toFixed(1)} kg` : '—'}</div>
                            {round.blockWeights?.length ? <div className="mt-1 text-[10px] text-slate-500">{round.blockWeights.length}/{round.numberOfBlocks || round.blockWeights.length} blocks</div> : null}
                            {round.blockWeights?.filter(weight => weight > 13).length ? <div className="mt-1 inline-flex rounded-lg border border-amber-200 bg-amber-50 px-2 py-1 text-[10px] font-semibold text-amber-700">{round.blockWeights.filter(weight => weight > 13).length} above-capacity anomalies</div> : null}
                            {round.sppRecordedWeight !== undefined && <div className="mt-1 text-[10px] text-pink-600">SPP {round.sppRecordedWeight.toFixed(1)} kg</div>}
                          </td>
                          <td className="px-2 py-1.5 text-sm">
                            {round.cutBy ? <span className="inline-flex rounded-lg border border-slate-200 bg-white px-2 py-1 text-sm text-slate-700">{round.cutBy}</span> : '—'}
                          </td>
                          <td className="px-2 py-1.5 text-sm">
                            {round.cuttingType || round.status === 'ready_cutting' ? (
                              <select value={round.cuttingType || ''} onChange={async (e) => { try { await updateProductionRound(round.id, { cuttingType: e.target.value || undefined }); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }} className="w-32 rounded-lg border border-slate-200 bg-white px-2 py-1 text-sm" aria-label={`Cutting option for round ${round.roundNumber}`}><option value="">Select cut</option><option value="400g cubes">400g cubes</option><option value="200g cubes">200g cubes</option><option value="Restaurant blocks">Restaurant blocks</option><option value="SPP pieces">SPP pieces</option><option value="Clingwrapped / Stored">Clingwrapped / Stored</option></select>
                            ) : round.status === 'clingwrapped' ? (
                              <span className="inline-flex rounded-lg border border-pink-200 bg-pink-50 px-2 py-1 text-xs font-medium text-pink-600">Clingwrapped</span>
                            ) : '—'}
                            {getCutActionButtons(round)}
                            <PaneerAfterCutting round={round}/>
                            <RoundTrayStatus round={round} rounds={productionRounds}/>
                          </td>
                          <td className="px-2 py-1.5 text-sm">
                            {round.packedSkus && round.packedSkus.length > 0 ? (
                              <div className="space-y-1">
                                {round.packedSkus.map((p, i) => {
                                  const historyEvent = getPackingAuditEvent(round, i);
                                  const recordedBy = p.recordedBy || historyEvent?.recordedBy || 'Recorder not captured';
                                  const recordedAtValue = p.recordedAt || historyEvent?.occurredAt;
                                  const recordedAt = recordedAtValue ? new Date(recordedAtValue).toLocaleString('en-GB') : 'timestamp not captured';
                                  const auditLabel = `${p.sku} · ${recordedBy} · ${recordedAt}`;
                                  return <div key={i} className="flex flex-wrap items-center gap-1">
                                    <button type="button" onClick={() => setPackingAuditSelection({ roundId: round.id, packIndex: i })} title={`Packed by ${recordedBy} on ${recordedAt}`} className="inline-flex rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1 text-left text-xs font-semibold text-emerald-700 hover:border-emerald-400 hover:bg-emerald-100 focus:outline-none focus:ring-2 focus:ring-emerald-300">{p.sku}: {p.weightKg !== undefined ? `${p.weightKg.toFixed(2)} kg` : p.looseWeightKg !== undefined ? `${p.cases}c × ${(p.caseWeightKg ?? getDefaultPaneerCaseWeightKg(paneerSkuByCode[p.sku])).toFixed(2)} kg + ${p.looseWeightKg.toFixed(2)} kg loose` : `${p.cases}c + ${loosePackingBalance(round,p,i,traceState).remaining} loose remaining`}<span className="sr-only"> ({auditLabel})</span></button>
                                    {isOwner && <button type="button" onClick={() => openPackingCorrection(round, i)} className="rounded border border-amber-200 bg-amber-50 px-1.5 py-1 text-[10px] font-semibold text-amber-700 hover:bg-amber-100">Correct</button>}
                                  </div>;
                                })}
                              </div>
                            ) : <span className="text-slate-400">—</span>}
                            <RoundLooseStatus round={round} state={traceState}/>
                          {round.pan111ApprovalStatus === 'pending' && <div className="mt-1 rounded-lg border border-amber-200 bg-amber-50 px-2 py-1 text-[10px] font-semibold text-amber-700">PAN111 pending: {round.pan111RequestedWeight?.toFixed(2)} kg</div>}
                            {round.remainingBalance !== undefined && (() => {
                              const balance = getPaneerRoundRemainingBalance(round) ?? 0;
                              return <div className={`mt-1 inline-flex rounded-lg border px-2 py-1 text-[10px] font-bold ${balance > 0 ? 'border-amber-200 bg-amber-50 text-amber-600' : balance < 0 ? 'border-red-200 bg-red-50 text-red-600' : 'border-slate-200 bg-slate-50 text-slate-400'}`}>Balance {balance.toFixed(2)} kg</div>;
                            })()}
                            {['cut', 'chiller_storage', 'frozen', 'packed'].includes(round.status) && !round.locked && round.pan111ApprovalStatus !== 'pending' && <button onClick={() => { setSelectedRound(round.id); setEditingPackIndex(null); setPackForm(emptyPackForm); setShowPackModal(true); }} className="mt-1 inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-2 py-1 text-[10px] font-semibold text-emerald-700 hover:bg-emerald-100"><Package className="h-3 w-3" />{round.packedSkus?.length ? '+ Add Packing' : 'Pack'}</button>}
                          </td>
                          <td className="px-2 py-1.5 text-sm">
                            {!round.locked && (
                              <div className="flex gap-1 flex-wrap">
                                {getActionButtons(round)}
                                {canForceStage && round.status === 'scheduled' && <button onClick={async () => { try { await handleDeleteRound(round.id); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }} className="flex items-center gap-1 rounded border border-red-200 bg-red-50 px-2 py-1 text-[10px] font-semibold text-red-700 hover:bg-red-100"><Trash2 className="h-3 w-3" />Cancel</button>}
                                {canForceStage && round.status !== 'scheduled' && <button onClick={async () => { try { await handleCancelRound(round.id); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }} className="flex items-center gap-1 rounded border border-red-200 bg-red-50 px-2 py-1 text-[10px] font-semibold text-red-700 hover:bg-red-100"><XCircle className="h-3 w-3" />Cancel</button>}
                              </div>
                            )}
                          </td>
                        </tr>
                        <tr key={`${round.id}-pipeline`} className="border-t-2 border-b border-slate-200 bg-slate-50/80">
                          <td colSpan={11} className="px-2 py-2">
                            <div className="grid min-w-[114rem] items-center" style={{ gridTemplateColumns: '9rem 9rem 7rem 11rem 12rem 7rem 12rem 9rem 14rem 16rem 8rem' }}>
                              <span className="px-2 text-[10px] font-semibold uppercase tracking-wide text-slate-500">Pipeline</span>
                              <div className="col-span-3 px-2"><StatusPipeline currentStatus={round.status} /></div>
                              <div className="px-2"><span className={`inline-flex w-fit items-center gap-1 rounded-full px-2 py-1 text-[10px] font-medium ${statusColors[round.status]} text-white`}>{statusLabels[round.status]}</span></div>
                            </div>
                          </td>
                        </tr>
                        <tr><td colSpan={11}><PaneerTraceReview round={round} lot={milkLots.find(l=>l.id===round.milkLotId)}/></td></tr>
                        </Fragment>
                      ))}
                    </tbody>
                  </table>
                </div>
                </PaneerBoardView>
                </>
              ) : (
                <div className="p-6 text-center text-slate-400 text-sm">
                  No rounds in this shift yet. <button onClick={openNewRoundModal} className="text-emerald-600 hover:text-emerald-700 font-medium">Add a round →</button>
                </div>
              )}
            </div>
          );
        })}
      </div>
        </>
      )}

      {/* Halloumi Tab Content */}
      {activeTab === 'halloumi' && (
        <HalloumiTab selectedMilkLotId={selectedMilkLotId} canForceStage={canForceStage} />
      )}

      {activeTab === 'amassi' && (
        <AmassiTab selectedMilkLotId={selectedMilkLotId} canForceStage={canForceStage} />
      )}

      {/* Butter Tab Content */}
      {activeTab === 'butter' && (
        <ButterTab selectedMilkLotId={selectedMilkLotId} />
      )}

      {/* Ghee Tab Content */}
      {activeTab === 'ghee' && (
        <GheeTab selectedMilkLotId={selectedMilkLotId} />
      )}

      {/* Crumbing Tab Content */}
      {activeTab === 'crumbing' && (
        <CrumbingTab crumbingBatches={crumbingBatches} setCrumbingBatches={setCrumbingBatches} selectedMilkLotId={selectedMilkLotId} />
      )}

      {activeTab === 'breads' && <BreadsTab />}

      {/* Modals - only show for paneer tab */}
      {activeTab === 'paneer' && (
      <>
      {/* Paneer type-change request/review */}
      <Modal isOpen={showTypeChangeModal} onClose={() => { setShowTypeChangeModal(false); setTypeChangeRoundId(null); }} title="Paneer type-change request">
        {typeChangeRoundId && (() => {
          const round = productionRounds.find(item => item.id === typeChangeRoundId);
          if (!round) return <p className="text-sm text-slate-500">Round not found.</p>;
          const pendingRequest = round.typeChangeRequest?.status === 'pending' ? round.typeChangeRequest : undefined;
          const typeChangeConflict = getProductionRoundTypeChangeConflict(round, intermediateLots, finishedStock);
          return <div className="space-y-4">
            <div className="rounded-lg border border-indigo-200 bg-indigo-50 p-3 text-sm text-indigo-900">
              <p className="font-semibold">{roundDisplayCode(round)} · Milk lot {round.milkLotCode}</p>
              <p className="mt-1 text-xs">The current type remains <strong>{round.type}</strong> while the request is reviewed. Production can continue normally.</p>
            </div>
            {pendingRequest && <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900"><strong>Pending request:</strong> {pendingRequest.from} → {pendingRequest.to} · requested by {pendingRequest.requestedBy} · {new Date(pendingRequest.requestedAt).toLocaleString('en-GB')}</div>}
            {typeChangeConflict
              ? <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-800">Approval is blocked because {typeChangeConflict}. Reject the request or correct the conflicting stock record first.</div>
              : <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800">Recorded cutting details, block weights and output will be retained. No cream or downstream stock conflict was found.</div>}
            <div>
              <label className="text-xs font-medium uppercase tracking-wide text-slate-600">Requested type</label>
              <select value={typeChangeTarget} onChange={(event) => setTypeChangeTarget(event.target.value as 'D' | 'C/S')} disabled={Boolean(pendingRequest)} className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm disabled:bg-slate-50">
                <option value="D">D · Direct / Malai Paneer</option>
                <option value="C/S">C/S · Rozana Paneer</option>
              </select>
            </div>
            <div>
              <label className="text-xs font-medium uppercase tracking-wide text-slate-600">Request reason</label>
              <textarea value={typeChangeReason} onChange={(event) => setTypeChangeReason(event.target.value)} disabled={Boolean(pendingRequest)} rows={3} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm disabled:bg-slate-50" placeholder="e.g. Round was entered as C/S by mistake before production started" />
            </div>
            {pendingRequest && canForceStage && <div><label className="text-xs font-medium uppercase tracking-wide text-slate-600">Admin/owner review note {typeChangeConflict ? '(required to reject)' : '(optional for approval)'}</label><textarea value={typeChangeReviewReason} onChange={(event) => setTypeChangeReviewReason(event.target.value)} rows={2} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" placeholder="Record the approval or rejection note" /></div>}
            <label className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
              <input type="checkbox" checked={typeChangeConfirmed} onChange={(event) => setTypeChangeConfirmed(event.target.checked)} className="mt-0.5" />
              <span>{pendingRequest && canForceStage ? 'I confirm I reviewed the request and the ingredient/stock implications.' : 'I confirm this is a data-entry correction request; production must continue using the current type until approval.'}</span>
            </label>
            <div className="flex gap-2 pt-2">
              {pendingRequest && canForceStage ? <><button type="button" onClick={async () => { try { void await handleApproveTypeChange(); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }} disabled={Boolean(typeChangeConflict) || !typeChangeConfirmed} className="flex-1 rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-slate-300">Approve request</button><button type="button" onClick={async () => { try { void await handleRejectTypeChange(); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }} disabled={typeChangeReviewReason.trim().length < 5} className="rounded-lg bg-red-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-red-700 disabled:cursor-not-allowed disabled:bg-slate-300">Reject</button></> : <button type="button" onClick={async () => { try { void await handleTypeChangeRequest(); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }} disabled={Boolean(pendingRequest) || !typeChangeConfirmed || typeChangeReason.trim().length < 5} className="flex-1 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:bg-slate-300">Submit for approval</button>}
              <button type="button" onClick={() => { setShowTypeChangeModal(false); setTypeChangeRoundId(null); }} className="rounded-lg bg-slate-100 px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-200">Cancel</button>
            </div>
          </div>;
        })()}
      </Modal>

      {/* Cut Modal */}
      <Modal isOpen={showCutModal} onClose={() => {if(!cutSaveInFlight.current)setShowCutModal(false);}} title={selectedRound && productionRounds.find(item => item.id === selectedRound)?.status === 'clingwrapped' ? 'Record Final Cutting' : 'Record Cutting'} size="lg">
        <div className="space-y-4">
          {selectedRound && productionRounds.find(item => item.id === selectedRound)?.status === 'clingwrapped' && (
            <div className="rounded-lg border border-pink-200 bg-pink-50 p-3 text-sm text-pink-900">
              The pressed-block count and weights recorded when this round was clingwrapped have been carried forward. Review them below; they do not need to be entered again.
            </div>
          )}
          <div>
            <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Cut By</label>
            <input type="text" value={cutForm.cutBy} onChange={(e) => setCutForm({ ...cutForm, cutBy: e.target.value })} className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm" placeholder="Worker name" />
          </div>
          <div>
            <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Cutting Type</label>
            <select value={cutForm.cuttingType} onChange={(e) => setCutForm({ ...cutForm, cuttingType: e.target.value })} className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white">
              <option value="">Select type</option>
              <option value="400g cubes">400g cubes</option>
              <option value="200g cubes">200g cubes</option>
              <option value="Restaurant blocks">Restaurant blocks</option>
              <option value="SPP pieces">SPP pieces</option>
              <option value="Clingwrapped / Stored">Clingwrapped / Stored</option>
            </select>
          </div>
          <div>
            <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">{selectedRound && productionRounds.find(item => item.id === selectedRound)?.status === 'clingwrapped' ? 'Recorded Number of Blocks' : 'Number of Blocks'}</label>
            <input type="number" value={cutForm.numberOfBlocks || ''} onChange={(e) => {
              if (selectedRound && productionRounds.find(item => item.id === selectedRound)?.status === 'clingwrapped') return;
              const num = parseInt(e.target.value);
              setCutForm({ ...cutForm, numberOfBlocks: num, blockWeights: Array(num).fill(0) });
            }} disabled={Boolean(selectedRound && productionRounds.find(item => item.id === selectedRound)?.status === 'clingwrapped')} className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm disabled:bg-slate-50 disabled:text-slate-600" min="0" />
          </div>
          {cutForm.blockWeights.length > 0 && (
            <div>
              <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">{selectedRound && productionRounds.find(item => item.id === selectedRound)?.status === 'clingwrapped' ? 'Recorded Block Weights (kg)' : 'Block Weights (kg)'}</label>
              <div className="space-y-2 mt-1">
                {cutForm.blockWeights.map((weight, index) => (
                  <div key={index} className="flex items-center gap-2">
                    <span className="text-sm w-20">Block {index + 1}:</span>
                    <input type="number" value={weight || ''} onChange={(e) => {
                      if (selectedRound && productionRounds.find(item => item.id === selectedRound)?.status === 'clingwrapped') return;
                      const newWeights = [...cutForm.blockWeights];
                      newWeights[index] = parseFloat(e.target.value) || 0;
                      setCutForm({ ...cutForm, blockWeights: newWeights });
                    }} disabled={Boolean(selectedRound && productionRounds.find(item => item.id === selectedRound)?.status === 'clingwrapped')} className="flex-1 px-3 py-1 border border-slate-200 rounded text-sm disabled:bg-slate-50 disabled:text-slate-600" step="0.1" min="0" />
                  </div>
                ))}
                <div className="text-sm font-medium mt-2 p-2 bg-slate-50 rounded">
                  Total: {cutForm.blockWeights.reduce((sum, w) => sum + w, 0).toFixed(2)} kg
                </div>
              </div>
            </div>
          )}
          <PaneerCutDetailsForm packetBatchCode={(()=>{const r=productionRounds.find(r=>r.id===selectedRound);return r?retentionPacketBatchCode(r,milkLots.find(l=>l.id===r.milkLotId),traceState):'';})()} value={cuttingStorageDefaults(productionRounds.find(r=>r.id===selectedRound)?.milkLotCode||'',cutTraceForm)} onChange={value=>{setCutTraceForm(value);setCutCheckWarning(false);setCutPendingAcknowledged(false);}} blockKg={cutForm.blockWeights.reduce((sum,w)=>sum+w,0)}/>
          {cutCheckWarning&&<div className="trace-cut-warning" role="alert"><strong>Before saving: these checks are still missing</strong><ul>{cuttingSaveDecision(cutTraceForm,false,'weighing').missing.map(item=><li key={item}>{item}</li>)}</ul><p>Complete them above, or explicitly leave them pending so production can continue. The missing checks and recorder will remain in the audit history.</p><label><input type="checkbox" checked={cutPendingAcknowledged} onChange={e=>setCutPendingAcknowledged(e.target.checked)}/> Leave the listed checks pending</label></div>}
          <div className="flex gap-2 pt-2">
            <button onClick={async () => { try { selectedRound && await handleCut(selectedRound); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }} disabled={cutSaving} className="flex-1 px-4 py-2.5 bg-orange-500 text-white rounded-lg text-sm font-medium hover:bg-orange-600 disabled:opacity-60" aria-busy={cutSaving}>{cutSaving?'Saving cutting…':cutCheckWarning&&cutPendingAcknowledged?'Save with pending checks':'Save cutting'}</button>
            <button onClick={() => setShowCutModal(false)} disabled={cutSaving} className="px-4 py-2.5 bg-slate-100 text-slate-700 rounded-lg text-sm font-medium hover:bg-slate-200 disabled:opacity-60">Cancel</button>
          </div>
        </div>
      </Modal>

      {/* Compact block-weight review and owner/admin correction modal */}
      <Modal isOpen={Boolean(blockWeightsRoundId)} onClose={closeBlockWeights} title={blockWeightsMode === 'correct' ? 'Correct block count and weights' : 'Block weights'}>
        {blockWeightsRoundId && (() => {
          const round = productionRounds.find(item => item.id === blockWeightsRoundId);
          if (!round) return null;
          const recordedWeights = round.blockWeights || [];
          const recordedTotal = recordedWeights.reduce((sum, weight) => sum + weight, 0);
          const recordedAverage = recordedWeights.length ? recordedTotal / recordedWeights.length : 0;
          const total = blockWeightsDraft.reduce((sum, weight) => sum + weight, 0);
          if (blockWeightsMode === 'review') {
            return <div className="space-y-4">
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <div className="text-sm font-semibold text-slate-800">{roundDisplayCode(round)} · Milk lot {round.milkLotCode}</div>
                <div className="mt-2 grid grid-cols-3 gap-2 text-center">
                  <div className="rounded-lg bg-white p-2"><div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Blocks</div><div className="mt-1 font-bold text-slate-800">{recordedWeights.length}</div></div>
                  <div className="rounded-lg bg-white p-2"><div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Total</div><div className="mt-1 font-bold text-emerald-700">{recordedTotal.toFixed(2)} kg</div></div>
                  <div className="rounded-lg bg-white p-2"><div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Average</div><div className="mt-1 font-bold text-slate-800">{recordedAverage.toFixed(2)} kg</div></div>
                </div>
              </div>
              {round.storedBlockWeights?.length && round.status !== 'clingwrapped' ? <div className="rounded-lg border border-pink-200 bg-pink-50 p-3 text-xs text-pink-900">Stored before final cutting: {round.storedBlockWeights.length} large blocks · {round.storedOutputWeight?.toFixed(2)} kg · by {round.storedCutBy || '—'}</div> : null}
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {recordedWeights.map((weight, index) => <div key={index} className={`rounded-lg border p-2.5 ${weight > 13 ? 'border-amber-300 bg-amber-50' : 'border-slate-200 bg-white'}`}>
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Block {index + 1}</div>
                  <div className="mt-1 text-base font-bold text-slate-800">{weight.toFixed(2)} <span className="text-xs font-medium text-slate-500">kg</span></div>
                  {weight > 13 && <div className="mt-1 text-[10px] font-semibold text-amber-700">Above capacity</div>}
                </div>)}
              </div>
              <div className="flex gap-2">
                {canForceStage && <button type="button" onClick={() => setBlockWeightsMode('correct')} className="flex-1 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-indigo-700">Correct count & weights</button>}
                <button type="button" onClick={closeBlockWeights} className={`${canForceStage ? '' : 'w-full'} rounded-lg bg-slate-100 px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-200`}>Close</button>
              </div>
            </div>;
          }
          return <div className="space-y-4">
            <p className="text-sm text-slate-600">{roundDisplayCode(round)} · Milk lot {round.milkLotCode}</p>
            {round.storedBlockWeights?.length && round.status !== 'clingwrapped' && <div className="bg-pink-50 border border-pink-200 rounded-lg p-3 text-xs text-pink-900">Stored before final cutting: {round.storedBlockWeights.length} large blocks · {round.storedOutputWeight?.toFixed(2)} kg · by {round.storedCutBy || '—'}</div>}
            <label className="block">
              <span className="text-xs font-medium text-slate-600 uppercase tracking-wide">Correct number of blocks</span>
              <input
                type="number"
                min="1"
                max="500"
                step="1"
                value={blockWeightsDraft.length || ''}
                onChange={(e) => {
                  if (!canForceStage) return;
                  const requestedCount = Math.min(500, Math.max(0, parseInt(e.target.value, 10) || 0));
                  setBlockWeightsDraft(current => Array.from({ length: requestedCount }, (_, index) => current[index] || 0));
                }}
                disabled={!canForceStage}
                className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm disabled:bg-slate-50"
              />
              <span className="mt-1 block text-xs text-slate-500">Reducing the count removes weights from the end. Increasing it adds new weight fields that must be completed.</span>
            </label>
            <div className="space-y-2">{blockWeightsDraft.map((weight, index) => <label key={index} className="flex items-center gap-3 text-sm"><span className="w-20">Block {index + 1}</span><input type="number" min="0" step="0.01" value={weight || ''} onChange={(e) => { if (!canForceStage) return; const next = [...blockWeightsDraft]; next[index] = parseFloat(e.target.value) || 0; setBlockWeightsDraft(next); }} disabled={!canForceStage} className="flex-1 px-3 py-2 border border-slate-200 rounded-lg text-sm disabled:bg-slate-50" /><span>kg</span></label>)}</div>
            <div className="bg-slate-50 rounded-lg p-3 text-sm font-medium">Corrected record: {blockWeightsDraft.length} blocks · {total.toFixed(2)} kg{round?.sppRecordedWeight !== undefined && <div className="text-pink-600 mt-1">SPP: {round.sppRecordedWeight.toFixed(2)} kg · Balance: {Math.max(0, total - round.sppRecordedWeight).toFixed(2)} kg</div>}</div>
            {canForceStage ? <div className="flex gap-2"><button onClick={saveBlockWeights} className="flex-1 px-4 py-2.5 bg-indigo-600 text-white rounded-lg text-sm font-medium">Save correction</button><button onClick={() => setBlockWeightsMode('review')} className="px-4 py-2.5 bg-slate-100 text-slate-700 rounded-lg text-sm">Cancel</button></div> : <button onClick={closeBlockWeights} className="w-full px-4 py-2.5 bg-slate-100 text-slate-700 rounded-lg text-sm">Close</button>}
          </div>;
        })()}
      </Modal>

      {/* SPP weight and balance modal */}
      <Modal isOpen={showSppModal} onClose={() => setShowSppModal(false)} title="Record SPP Weight">
        {selectedRound && (() => {
          const round = productionRounds.find(item => item.id === selectedRound);
          const totalWeight = (round?.blockWeights || []).reduce((sum, weight) => sum + weight, 0);
          const balance = Math.max(0, calculatePaneerRemainingBalance(totalWeight, sppForm.recordedWeight, [], round?.paneerCuttingDetails?.clothKg ?? 0));
          return <div className="space-y-4">
            <div className="bg-pink-50 border border-pink-200 rounded-lg p-3 text-xs text-pink-900">
              Total Paneer for this round: <strong>{totalWeight.toFixed(2)} kg</strong>
            </div>
            <label className="block"><span className="text-xs font-medium text-slate-600 uppercase tracking-wide">Name of cutter</span><input value={sppForm.cutBy} onChange={(e) => setSppForm({ ...sppForm, cutBy: e.target.value })} className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm" /></label>
            <label className="block"><span className="text-xs font-medium text-slate-600 uppercase tracking-wide">No. of blocks cut in SPP pieces</span><input type="number" min="1" value={sppForm.numberOfBlocks || ''} onChange={(e) => setSppForm({ ...sppForm, numberOfBlocks: parseInt(e.target.value) || 0 })} className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm" /></label>
            <label className="block"><span className="text-xs font-medium text-slate-600 uppercase tracking-wide">Recorded Paneer weight for SPP (kg)</span><input type="number" min="0" step="0.01" value={sppForm.recordedWeight || ''} onChange={(e) => setSppForm({ ...sppForm, recordedWeight: parseFloat(e.target.value) || 0 })} className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm" /></label>
            <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-sm">Balance Paneer: <strong>{balance.toFixed(2)} kg</strong></div>
            {balance > 0.01 && <label className="block"><span className="text-xs font-medium text-slate-600 uppercase tracking-wide">Balance disposition</span><select value={sppForm.balanceDisposition} onChange={(e) => setSppForm({ ...sppForm, balanceDisposition: e.target.value })} className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white"><option value="">Select what happened to balance</option><option value="400g cubes">Cut in 400g</option><option value="200g cubes">Cut in 200g</option><option value="Restaurant blocks">Restaurant blocks</option><option value="PAN111">Went into PAN111</option></select></label>}
            <div className="flex gap-2 pt-2"><button onClick={async () => { try { selectedRound && await handleRecordSppWeight(selectedRound); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }} className="flex-1 px-4 py-2.5 bg-pink-600 text-white rounded-lg text-sm font-medium">Save SPP record</button><button onClick={() => setShowSppModal(false)} className="px-4 py-2.5 bg-slate-100 text-slate-700 rounded-lg text-sm font-medium">Cancel</button></div>
          </div>;
        })()}
      </Modal>

      {/* Spoilage report modal */}
      <Modal isOpen={showSpoilageModal} onClose={() => setShowSpoilageModal(false)} title="Report Spoilage">
        {selectedRound && (() => {
          const round = productionRounds.find(item => item.id === selectedRound);
          if (!round) return <div className="text-sm text-slate-500">Round not found</div>;
          return <div className="space-y-4">
            <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
              <strong>{roundDisplayCode(round)}</strong> · {round.type} · Milk lot {round.milkLotCode}
              <p className="mt-1 text-xs text-red-700">This report will remain pending until an owner approves it. Approval closes the round and adds the quantity to Waste &amp; Yield.</p>
            </div>
            <label className="block"><span className="text-xs font-medium uppercase tracking-wide text-slate-600">Spoiled quantity</span><div className="mt-1 flex gap-2"><input type="number" min="0" step="0.01" value={spoilageForm.quantity || ''} onChange={(e) => setSpoilageForm({ ...spoilageForm, quantity: parseFloat(e.target.value) || 0 })} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" /><select value={spoilageForm.unit} onChange={(e) => setSpoilageForm({ ...spoilageForm, unit: e.target.value as 'kg' | 'L' })} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm"><option value="kg">kg</option><option value="L">L</option></select></div><span className="mt-1 block text-xs text-slate-500">Enter the quantity physically spoiled for this round.</span></label>
            <label className="block"><span className="text-xs font-medium uppercase tracking-wide text-slate-600">Reason</span><select value={spoilageForm.reason} onChange={(e) => setSpoilageForm({ ...spoilageForm, reason: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm"><option value="">Select reason</option><option value="Contamination">Contamination</option><option value="Texture defect">Texture defect</option><option value="Temperature failure">Temperature failure</option><option value="Equipment failure">Equipment failure</option><option value="Process error">Process error</option><option value="Other">Other</option></select></label>
            <label className="block"><span className="text-xs font-medium uppercase tracking-wide text-slate-600">Details / remarks</span><textarea value={spoilageForm.notes} onChange={(e) => setSpoilageForm({ ...spoilageForm, notes: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" rows={2} placeholder="What happened?" /></label>
            <label className="block"><span className="text-xs font-medium uppercase tracking-wide text-slate-600">Reported by</span><input value={spoilageForm.reportedBy} onChange={(e) => setSpoilageForm({ ...spoilageForm, reportedBy: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" placeholder="Staff name" /></label>
            <div className="flex gap-2 pt-2"><button onClick={async () => { try { await handleReportSpoilage(round.id); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }} className="flex-1 rounded-lg bg-red-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-red-700">Submit for owner approval</button><button onClick={() => setShowSpoilageModal(false)} className="rounded-lg bg-slate-100 px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-200">Cancel</button></div>
          </div>;
        })()}
      </Modal>

      {/* Pack Modal */}
      <Modal isOpen={showPackModal} onClose={() => { if (!packingInFlight.current) { setShowPackModal(false); setEditingPackIndex(null); } }} title={editingPackIndex !== null ? "Correct Packing" : selectedRound && productionRounds.find(r => r.id === selectedRound)?.packedSkus?.length ? "+Add Packing" : "Record Packing"}>
        <div className="space-y-4">
          {selectedRound && (() => {
            const round = productionRounds.find(r => r.id === selectedRound);
            const existingPacking = round?.packedSkus || [];
            const balance = round
              ? calculatePaneerRemainingBalance(
                round.outputWeight,
                round.sppRecordedWeight,
                editingPackIndex !== null
                  ? existingPacking.filter((_, index) => index !== editingPackIndex)
                  : existingPacking,
                round.paneerCuttingDetails?.clothKg ?? 0,
              )
              : 0;
            return (
              <>
                <div className="bg-amber-50 border border-amber-200 rounded-lg p-3">
                  <p className="text-xs text-amber-800">
                    <strong>{editingPackIndex !== null ? 'Available after correcting this entry:' : 'Available Balance:'}</strong> {balance.toFixed(2)} kg
                  </p>
                  {round?.paneerCuttingDetails?.clothKg != null && <p className="mt-1 text-xs text-amber-800">Blocks {round.outputWeight.toFixed(3)} kg − cloth {round.paneerCuttingDetails.clothKg.toFixed(3)} kg = {(round.outputWeight-round.paneerCuttingDetails.clothKg).toFixed(3)} kg net, before SPP and packing deductions.</p>}
                  {editingPackIndex !== null && <p className="mt-1 text-[11px] text-amber-700">Owner correction: set cases and loose quantity to zero to void this packing entry. The original entry remains in the audit history.</p>}
                </div>
                {existingPacking.length > 0 && (
                  <div className="bg-blue-50 border border-blue-200 rounded-lg p-3">
                    <p className="text-xs text-blue-800 font-medium mb-2">Previous Packing Sessions:</p>
                    <div className="space-y-1">
                      {existingPacking.map((pack, idx) => (
                        <div key={idx} className="text-xs text-blue-700">
                        Session {idx + 1}: {pack.sku} - {pack.weightKg !== undefined ? `${pack.weightKg.toFixed(2)} kg` : pack.looseWeightKg !== undefined ? `${pack.cases} cases × ${(pack.caseWeightKg ?? getDefaultPaneerCaseWeightKg(paneerSkuByCode[pack.sku])).toFixed(2)} kg/case + ${pack.looseWeightKg.toFixed(2)} kg loose` : `${pack.cases} cases + ${pack.loose} loose`}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </>
            );
          })()}
          <div>
            <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">SKU</label>
            <select value={packForm.sku} onChange={(e) => {
              const sku = e.target.value;
              const definition = paneerSkuByCode[sku];
              setPackForm({ ...packForm, sku, caseWeightKg: definition?.packMode === 'weight_loose' ? getDefaultPaneerCaseWeightKg(definition) : 0 });
            }} className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white">
              <option value="">Select SKU</option>
              {allowedPackSkus.map(definition => <option key={definition.sku} value={definition.sku}>{definition.sku} - {definition.productName}{definition.packMode === 'weight_only' ? ' (weight only)' : definition.packMode === 'weight_loose' ? ' (loose by weight)' : ` (${((definition.unitsPerCase || 0) * definition.unitWeightKg).toFixed(2)} kg/case)`}</option>)}
            </select>
          </div>
          <PackingLabelPreview key={`${selectedRound}:${packForm.sku}:${editingPackIndex}`} round={selectedPackRound} lot={milkLots.find(l=>l.id===selectedPackRound?.milkLotId)} sku={packForm.sku} savedPack={editingPackIndex!==null?selectedPackRound?.packedSkus?.[editingPackIndex]:undefined}/>
          {packForm.sku && paneerSkuByCode[packForm.sku]?.packMode === 'weight_loose' && <div>
            <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Case weight (kg)</label>
            <input type="number" value={packForm.caseWeightKg || ''} onChange={(e) => setPackForm({ ...packForm, caseWeightKg: parseFloat(e.target.value) || 0 })} className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm" min="0.01" step="0.01" />
            <p className="mt-1 text-[11px] text-slate-500">Default is {getDefaultPaneerCaseWeightKg(paneerSkuByCode[packForm.sku]).toFixed(2)} kg per case. Change this entry when cases have a different weight.</p>
          </div>}
          {packForm.sku && paneerSkuByCode[packForm.sku]?.packMode !== 'weight_only' && <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Cases</label>
              <input type="number" value={packForm.cases || ''} onChange={(e) => setPackForm({ ...packForm, cases: parseInt(e.target.value) || 0 })} className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm" min="0" />
            </div>
            {paneerSkuByCode[packForm.sku]?.packMode === 'weight_loose' ? <div>
              <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Loose weight (kg)</label>
              <input type="number" value={packForm.looseWeightKg || ''} onChange={(e) => setPackForm({ ...packForm, looseWeightKg: parseFloat(e.target.value) || 0 })} className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm" min="0" step="0.01" />
            </div> : <div>
              <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Loose Packets</label>
              <input type="number" value={packForm.loose || ''} onChange={(e) => setPackForm({ ...packForm, loose: parseInt(e.target.value) || 0 })} className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm" min="0" />
            </div>}
          </div>}
          {packForm.sku && paneerSkuByCode[packForm.sku]?.packMode === 'weight_only' && <div className="space-y-3"><label className="block"><span className="text-xs font-medium text-slate-600 uppercase tracking-wide">PAN111 weight (kg)</span><input type="number" value={packForm.weightKg || ''} onChange={(e) => setPackForm({ ...packForm, weightKg: parseFloat(e.target.value) || 0 })} className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm" min="0" step="0.01" /></label><label className="block"><span className="text-xs font-medium text-slate-600 uppercase tracking-wide">Reason (required for approval)</span><textarea value={packForm.reason} onChange={(e) => setPackForm({ ...packForm, reason: e.target.value })} className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm" rows={2} placeholder="Explain why this paneer is being recorded as PAN111" /></label></div>}
          {editingPackIndex!==null&&paneerSkuByCode[packForm.sku]?.packMode!=='weight_only'&&<label className="block text-sm">Correction reason (required when linked to mixed cases)<input value={packForm.reason} onChange={e=>setPackForm({...packForm,reason:e.target.value})} className="mt-1 w-full rounded border border-slate-200 p-2"/></label>}
          {packForm.sku && selectedRound && (() => {
            const round = productionRounds.find(r => r.id === selectedRound);
            const balance = round
              ? calculatePaneerRemainingBalance(
                round.outputWeight,
                round.sppRecordedWeight,
                editingPackIndex !== null
                  ? (round.packedSkus || []).filter((_, index) => index !== editingPackIndex)
                  : round.packedSkus || [],
                round.paneerCuttingDetails?.clothKg ?? 0,
              )
              : 0;
            const totalWeightPacked = getPaneerPackWeight(paneerSkuByCode[packForm.sku], packForm.cases, packForm.loose, packForm.looseWeightKg, packForm.weightKg, packForm.caseWeightKg);
            const newBalance = balance - totalWeightPacked;
            
            return (
              <div className={`rounded-lg p-3 ${newBalance < 0 ? 'bg-red-50 border border-red-200' : 'bg-slate-50'}`}>
                <p className="text-xs text-slate-600">
                  <strong>Packing Preview:</strong>{' '}
                  {totalWeightPacked.toFixed(2)} kg will be packed
                </p>
                <p className={`text-xs mt-1 ${newBalance < 0 ? 'text-red-700 font-medium' : 'text-slate-500'}`}>
                  New balance: {newBalance.toFixed(2)} kg
                  {newBalance < 0 && ' (over-packing)'}
                </p>
              </div>
            );
          })()}
          <div className="flex gap-2 pt-2">
            <button disabled={isSavingPacking} onClick={async () => { try { selectedRound && await handlePack(selectedRound); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }} className="flex-1 px-4 py-2.5 bg-emerald-500 text-white rounded-lg text-sm font-medium hover:bg-emerald-600 disabled:opacity-50">{isSavingPacking ? 'Saving…' : 'Save Packing'}</button>
            <button disabled={isSavingPacking} onClick={() => setShowPackModal(false)} className="px-4 py-2.5 bg-slate-100 text-slate-700 rounded-lg text-sm font-medium disabled:opacity-50">Cancel</button>
          </div>
        </div>
      </Modal>



      {/* Cream details */}
      <Modal isOpen={showCreamDetailsModal} onClose={() => setShowCreamDetailsModal(false)} title="Cream recovery details">
        {(() => {
          const round = selectedRound ? productionRounds.find((item) => item.id === selectedRound) : undefined;
          if (!round || round.creamRecovered === undefined) {
            return <p className="text-sm text-slate-500">Cream recovery record not found.</p>;
          }
          const bucketWeights = round.creamBucketWeights || [];
          return (
            <div className="space-y-4">
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
                <strong>{roundDisplayCode(round)}</strong> · {round.creamRecovered.toFixed(2)} kg total cream
                {round.creamRecoveredBy && <div className="mt-1 text-xs">Recorded by {round.creamRecoveredBy}</div>}
              </div>
              {bucketWeights.length > 0 ? (
                <div>
                  <p className="mb-2 text-xs font-medium uppercase tracking-wide text-slate-600">Individual bucket weights</p>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                    {bucketWeights.map((weight, index) => <div key={index} className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-semibold text-slate-700">Bucket {index + 1}<span className="float-right">{roundToTwo(weight).toFixed(2)} kg</span></div>)}
                  </div>
                </div>
              ) : (
                <p className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-500">No individual bucket weights were saved for this historical record.</p>
              )}
              <div className="flex gap-2 pt-2">
                {canEditCream && <button type="button" onClick={() => beginCreamEdit(round.id)} className="flex-1 rounded-lg bg-amber-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-amber-700">Edit bucket weights</button>}
                <button type="button" onClick={() => setShowCreamDetailsModal(false)} className="rounded-lg bg-slate-100 px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-200">Close</button>
              </div>
              {!canEditCream && <p className="text-xs text-slate-500">Only an admin or owner can edit cream recovery records.</p>}
            </div>
          );
        })()}
      </Modal>

      {/* Cream Modal */}
      <Modal isOpen={showCreamModal} onClose={() => { setShowCreamModal(false); setCreamEditRoundId(null); }} title={creamEditRoundId ? "Edit Cream Recovery" : "Record Cream Recovery (C/S Rounds Only)"}>
        <div className="space-y-4">
          <div className="bg-amber-50 border border-amber-200 rounded-lg p-3">
            <p className="text-xs text-amber-700">
              <strong>Note:</strong> Cream is recovered from C/S (Rozana) rounds only. Record the weight of each bucket.
            </p>
          </div>
          <div>
            <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Number of Buckets</label>
            <input 
              type="number" 
              value={creamForm.numberOfBuckets || ''}
              onChange={(e) => {
                const num = parseInt(e.target.value) || 0;
                setCreamForm({ ...creamForm, numberOfBuckets: num, bucketWeights: Array(num).fill(0) });
              }} 
              className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm" 
              min="0" 
              placeholder="e.g., 3"
            />
          </div>
          {creamForm.numberOfBuckets > 0 && (
            <div>
              <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Bucket Weights (kg)</label>
              <div className="space-y-2 mt-1">
                {creamForm.bucketWeights.map((weight, index) => (
                  <div key={index} className="flex items-center gap-2">
                    <span className="text-sm w-24">Bucket {index + 1}:</span>
                    <input 
                      type="number" 
                      value={weight || ''}
                      onChange={(e) => {
                        const newWeights = [...creamForm.bucketWeights];
                        const parsedWeight = parseFloat(e.target.value);
                        newWeights[index] = Number.isFinite(parsedWeight) ? roundToTwo(parsedWeight) : 0;
                        setCreamForm({ ...creamForm, bucketWeights: newWeights });
                      }} 
                      className="flex-1 px-3 py-1 border border-slate-200 rounded text-sm" 
                      step="0.01"
                      min="0"
                      placeholder="Weight in kg"
                    />
                  </div>
                ))}
                <div className="text-sm font-medium mt-2 p-2 bg-slate-50 rounded">
                  Total: {creamForm.bucketWeights.reduce((sum, w) => sum + w, 0).toFixed(2)} kg
                </div>
              </div>
            </div>
          )}
          <div>
            <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Recorded By</label>
            <input 
              type="text" 
              value={creamForm.recordedBy} 
              onChange={(e) => setCreamForm({ ...creamForm, recordedBy: e.target.value })} 
              className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm" 
              placeholder="Worker name" 
            />
          </div>
          <div className="flex gap-2 pt-2">
            <button onClick={handleRecordCream} className="flex-1 px-4 py-2.5 bg-amber-600 text-white rounded-lg text-sm font-medium hover:bg-amber-700">{creamEditRoundId ? 'Save cream changes' : 'Record Cream'}</button>
            <button onClick={() => { setShowCreamModal(false); setCreamEditRoundId(null); }} className="px-4 py-2.5 bg-slate-100 text-slate-700 rounded-lg text-sm font-medium hover:bg-slate-200">Cancel</button>
          </div>
        </div>
      </Modal>

      {/* Temperature Modal */}
      <Modal isOpen={showTemperatureModal} onClose={() => { setShowTemperatureModal(false); setStartingTemperature(null); setSelectedVat(null); }} title="Record Starting Temperature">
        <div className="space-y-4">
          {selectedRound && (() => { const round = productionRounds.find(item => item.id === selectedRound); return round ? <PaneerRecipePanel round={round} preview /> : null; })()}
          <div className="bg-blue-50 border border-blue-200 rounded-lg p-3">
            <p className="text-sm text-blue-800">
              <strong>Vat:</strong> {selectedVat === 'vat2' ? 'Vat 2' : 'Vat 3'}
            </p>
          </div>
          <div>
            <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Starting Temperature (°C)</label>
            <input 
              type="number" 
              value={startingTemperature || ''} 
              onChange={(e) => setStartingTemperature(parseFloat(e.target.value) || null)} 
              className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm" 
              step="0.1"
              placeholder="e.g., 4.5"
              autoFocus
            />
            <p className="text-xs text-slate-500 mt-1">Enter the milk temperature when production starts</p>
          </div>
          <div className="flex gap-2 pt-2">
            <button onClick={handleRecordTemperature} className="flex-1 px-4 py-2.5 bg-purple-600 text-white rounded-lg text-sm font-medium hover:bg-purple-700">Start Production</button>
            <button onClick={() => { setShowTemperatureModal(false); setStartingTemperature(null); setSelectedVat(null); }} className="px-4 py-2.5 bg-slate-100 text-slate-700 rounded-lg text-sm font-medium hover:bg-slate-200">Cancel</button>
          </div>
        </div>
      </Modal>

      {/* Round History Modal */}
      <Modal isOpen={Boolean(packingAuditSelection)} onClose={() => setPackingAuditSelection(null)} title="Packing audit details">
        {packingAuditSelection && (() => {
          const round = productionRounds.find(item => item.id === packingAuditSelection.roundId);
          const pack = round?.packedSkus?.[packingAuditSelection.packIndex];
          if (!round || !pack) return <p className="text-sm text-slate-500">Packing entry not found.</p>;
          const historyEvent = getPackingAuditEvent(round, packingAuditSelection.packIndex);
          const recordedBy = pack.recordedBy || historyEvent?.recordedBy;
          const recordedAtValue = pack.recordedAt || historyEvent?.occurredAt;
          const recordedAt = recordedAtValue ? new Date(recordedAtValue).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : undefined;
          return <div className="space-y-3 text-sm">
            <div className="rounded-lg bg-slate-50 p-3">
              <p className="font-semibold text-slate-900">{pack.sku}</p>
              <p className="mt-1 text-slate-600">{pack.weightKg !== undefined ? `${pack.weightKg.toFixed(2)} kg` : pack.looseWeightKg !== undefined ? `${pack.cases} cases + ${pack.looseWeightKg.toFixed(2)} kg loose` : `${pack.cases} cases + ${pack.loose || 0} loose`}</p>
              <p className="mt-1 text-xs text-slate-500">{roundDisplayCode(round)} · Milk lot {round.milkLotCode}</p>
            </div>
            <div className="rounded-lg border border-indigo-100 bg-indigo-50 p-3 text-indigo-900">
              <p><strong>Recorded by:</strong> {recordedBy || 'Not captured for this legacy entry'}</p>
              <p className="mt-1"><strong>Recorded at:</strong> {recordedAt || 'Not captured for this legacy entry'}</p>
            </div>
            {!recordedBy && <p className="text-xs text-amber-700">This packing was saved before per-entry recorder tracking was added. New and corrected packing entries will always show the signed-in username and timestamp.</p>}
          </div>;
        })()}
      </Modal>

      <Modal isOpen={showHistoryModal} onClose={() => { setShowHistoryModal(false); setHistoryRoundId(null); }} title="Round History">
        {historyRoundId && (() => {
          const round = productionRounds.find(r => r.id === historyRoundId);
          if (!round) return <div className="text-slate-500">Round not found</div>;
          
          const history = buildProductionRoundHistory(round);
          
          return (
            <div className="space-y-3">
              <div className="bg-slate-50 rounded-lg p-3 mb-4">
                <p className="text-sm font-medium text-slate-900">{roundDisplayCode(round)} • {round.type}</p>
                <p className="text-xs text-slate-500 mt-1">Team: {round.team.join(', ')}</p>
              </div>
              <div className="space-y-2">
                <PaneerRecipePanel round={round} />
                {history.map((item) => (
                  <div key={item.key} className="flex gap-3 pb-3 border-b border-slate-100 last:border-0">
                    <div className="flex-shrink-0 w-2 h-2 rounded-full bg-indigo-500 mt-1.5"></div>
                    <div className="flex-1">
                      <div className="flex items-center justify-between">
                        <p className="text-sm font-medium text-slate-900">{item.stage}</p>
                        <p className={`text-right text-xs ${item.legacyTimestampMissing ? 'font-medium text-amber-700' : 'text-slate-500'}`}>{formatRoundHistoryTime(item.occurredAt)}</p>
                      </div>
                      <p className="text-xs text-slate-600 mt-0.5">{item.details}</p>
                      {item.recordedBy && <p className="mt-0.5 text-[11px] text-slate-400">Recorded by {item.recordedBy}</p>}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          );
        })()}
      </Modal>

      {/* Daily CIP Modal */}
      <Modal
        isOpen={showDailyCipModal}
        onClose={() => { setShowDailyCipModal(false); setDailyCipShiftId(null); setDailyCipRecordId(null); }}
        title={`${dailyCipMode === 'handover' ? 'Hand over CIP' : dailyCipMode === 'resume' ? 'Resume handed-over CIP' : 'Daily CIP'} · Shift ${productionShifts.find(shift => shift.id === dailyCipShiftId)?.shiftNumber || ''}`}
      >
        <div className="space-y-4">
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-3">
            <p className="text-sm font-medium text-amber-900">
              {dailyCipMode === 'handover' ? 'The outgoing shift can hand over an unfinished CIP.' : dailyCipMode === 'resume' ? 'This CIP was handed over by the previous shift.' : 'CIP is required before the shift can be closed.'}
            </p>
            <p className="text-xs text-amber-800 mt-1">Daily SH8000 cycle: 200 L water at 80°C + 5 L SH8000, circulated for 45 minutes. Tick each step actually completed.</p>
          </div>
          {dailyCipMode !== 'resume' && (
            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={() => setDailyCipMode('complete')} className={`px-3 py-2 rounded-lg border text-xs font-semibold ${dailyCipMode === 'complete' ? 'border-indigo-300 bg-indigo-50 text-indigo-700' : 'border-slate-200 bg-white text-slate-600'}`}>Complete CIP</button>
              <button type="button" onClick={() => { setDailyCipMode('handover'); setDailyCipHandoverToShiftId(''); setDailyCipHandoverToShiftNumber(dailyCipNextShiftNumber ? String(dailyCipNextShiftNumber) : ''); }} className={`px-3 py-2 rounded-lg border text-xs font-semibold ${dailyCipMode === 'handover' ? 'border-amber-300 bg-amber-50 text-amber-800' : 'border-slate-200 bg-white text-slate-600'}`}>Hand over to next shift</button>
            </div>
          )}
          <div className="space-y-2">
            <p className="text-xs font-medium text-slate-600 uppercase tracking-wide">Daily checklist</p>
            {dailyCipSteps.map(step => (
              <label key={step.id} className="flex items-start gap-2 rounded-lg border border-slate-200 p-2.5 text-sm text-slate-700 cursor-pointer hover:bg-slate-50">
                <input
                  type="checkbox"
                  checked={dailyCipForm.completedSteps.includes(step.id)}
                  onChange={(e) => setDailyCipForm(current => ({
                    ...current,
                    completedSteps: e.target.checked
                      ? [...current.completedSteps, step.id]
                      : current.completedSteps.filter(id => id !== step.id),
                  }))}
                  className="mt-0.5"
                />
                <span>{step.label}{step.required === false ? ' (only if needed)' : ''}</span>
              </label>
            ))}
          </div>
          <div>
            <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Verified / recorded by</label>
            <input value={dailyCipForm.recordedBy} onChange={(e) => setDailyCipForm({ ...dailyCipForm, recordedBy: e.target.value })} className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm" placeholder="Name or username" />
          </div>
          {dailyCipMode === 'handover' ? (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 space-y-3">
              <div>
                <label className="text-xs font-medium text-amber-900 uppercase tracking-wide">Hand over to a later shift</label>
                <select value={dailyCipHandoverToShiftId || (dailyCipHandoverToShiftNumber === String(dailyCipNextShiftNumber) ? '__future_next__' : '')} onChange={(e) => {
                  if (e.target.value === '__future_next__') {
                    setDailyCipHandoverToShiftId('');
                    setDailyCipHandoverToShiftNumber(dailyCipNextShiftNumber ? String(dailyCipNextShiftNumber) : '');
                  } else {
                    setDailyCipHandoverToShiftId(e.target.value);
                    setDailyCipHandoverToShiftNumber('');
                  }
                }} className="mt-1 w-full px-3 py-2 border border-amber-200 rounded-lg text-sm bg-white">
                  <option value="">Select an existing later shift</option>
                  {dailyCipHandoverTargets.map(target => <option key={target.id} value={target.id}>Shift {target.shiftNumber} · {target.status === 'active' ? 'active' : 'scheduled'}</option>)}
                  {dailyCipNextShiftNumber !== null && !dailyCipHandoverTargets.some(target => target.shiftNumber === dailyCipNextShiftNumber) && <option value="__future_next__">Shift {dailyCipNextShiftNumber} · not created yet</option>}
                </select>
              </div>
              <div>
                <label className="text-xs font-medium text-amber-900 uppercase tracking-wide">Next shift number (can be created later)</label>
                <input type="number" min={1} value={dailyCipHandoverToShiftNumber} onChange={(e) => { setDailyCipHandoverToShiftNumber(e.target.value); setDailyCipHandoverToShiftId(''); }} className="mt-1 w-full px-3 py-2 border border-amber-200 rounded-lg text-sm" placeholder="e.g. 2" />
              </div>
              <p className="text-xs text-amber-800">You can select an existing later shift or record the next shift number before it is created. The receiving shift will see this pending CIP and must accept it, finish the checklist, and obtain supervisor sign-off.</p>
            </div>
          ) : (
            <div>
              <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Supervisor sign-off</label>
              <input value={dailyCipForm.supervisorName} onChange={(e) => setDailyCipForm({ ...dailyCipForm, supervisorName: e.target.value })} className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm" placeholder="Supervisor name" />
              <label className="flex items-start gap-2 mt-2 text-xs text-slate-600 cursor-pointer">
                <input type="checkbox" checked={dailyCipForm.supervisorConfirmed} onChange={(e) => setDailyCipForm({ ...dailyCipForm, supervisorConfirmed: e.target.checked })} className="mt-0.5" />
                <span>I confirm the CIP checks were reviewed and signed off.</span>
              </label>
            </div>
          )}
          <div>
            <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Notes (optional)</label>
            <textarea value={dailyCipForm.notes} onChange={(e) => setDailyCipForm({ ...dailyCipForm, notes: e.target.value })} className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm" rows={3} placeholder="Observations or corrective action" />
          </div>
          <div className="flex gap-2 pt-2">
            <button onClick={handleRecordDailyCip} className={`flex-1 px-4 py-2.5 text-white rounded-lg text-sm font-medium ${dailyCipMode === 'handover' ? 'bg-amber-600 hover:bg-amber-700' : 'bg-indigo-600 hover:bg-indigo-700'}`}>{dailyCipMode === 'handover' ? 'Save handover & end shift' : dailyCipMode === 'resume' ? 'Complete CIP handover' : 'Record CIP & end shift'}</button>
            <button onClick={() => { setShowDailyCipModal(false); setDailyCipShiftId(null); setDailyCipRecordId(null); }} className="px-4 py-2.5 bg-slate-100 text-slate-700 rounded-lg text-sm font-medium hover:bg-slate-200">Cancel</button>
          </div>
        </div>
      </Modal>

      {/* CIP Audit Details Modal */}
      <Modal
        isOpen={showCipDetailsModal}
        onClose={() => { setShowCipDetailsModal(false); setSelectedCipRecordId(null); }}
        title={selectedCipRecord ? `CIP audit · ${cipCycleLabel(selectedCipRecord)}` : 'CIP audit'}
        size="lg"
      >
        {selectedCipRecord && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 rounded-lg bg-slate-50 border border-slate-200 p-3 text-xs">
              <div><p className="text-slate-500 uppercase tracking-wide">Milk lot</p><p className="font-semibold text-slate-900 mt-1">{selectedCipRecord.milkLotCode}</p></div>
              <div><p className="text-slate-500 uppercase tracking-wide">Frequency</p><p className="font-semibold text-slate-900 mt-1 capitalize">{selectedCipRecord.frequency}</p></div>
              {selectedCipRecord.shiftNumber && <div><p className="text-slate-500 uppercase tracking-wide">Shift</p><p className="font-semibold text-slate-900 mt-1">{selectedCipRecord.shiftNumber}</p></div>}
              <div><p className="text-slate-500 uppercase tracking-wide">Status</p><p className={`font-semibold mt-1 ${selectedCipRecord.status === 'handed_over' ? 'text-amber-700' : 'text-emerald-700'}`}>{selectedCipRecord.status === 'handed_over' ? 'Handed over · pending' : 'Completed'}</p></div>
              <div><p className="text-slate-500 uppercase tracking-wide">Performed</p><p className="font-semibold text-slate-900 mt-1">{new Date(selectedCipRecord.performedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}</p></div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div className="rounded-lg border border-slate-200 p-3"><p className="text-slate-500">SH8000 water</p><p className="font-semibold text-slate-900 mt-1">{selectedCipRecord.waterVolumeLitres || '—'} L at {selectedCipRecord.waterTemperatureC || '—'} deg C</p></div>
              <div className="rounded-lg border border-slate-200 p-3"><p className="text-slate-500">SH8000 chemical</p><p className="font-semibold text-slate-900 mt-1">{selectedCipRecord.chemicalVolumeLitres || '—'} L {selectedCipRecord.chemicalName || ''}</p></div>
              <div className="rounded-lg border border-slate-200 p-3"><p className="text-slate-500">Circulation</p><p className="font-semibold text-slate-900 mt-1">{selectedCipRecord.circulationMinutes || '—'} min{selectedCipRecord.extensionMinutes ? ` + ${selectedCipRecord.extensionMinutes} min` : ''}</p></div>
              {selectedCipRecord.frequency === 'weekly' && <div className="rounded-lg border border-slate-200 p-3"><p className="text-slate-500">Acid cycle</p><p className="font-semibold text-slate-900 mt-1">{selectedCipRecord.acidChemicalVolumeLitres || '—'} L {selectedCipRecord.acidChemicalName || 'Scale Bright'} at {selectedCipRecord.acidWaterTemperatureC || '—'} deg C</p></div>}
            </div>

            {selectedCipRecord.frequency === 'weekly' ? (
              <>
                <CipAuditChecklist title="Part 1 · Daily SH8000 cycle" steps={dailyCipSteps} completedSteps={selectedCipRecord.completedSteps || []} />
                <CipAuditChecklist title="Part 2 · Weekly acid cycle" steps={weeklyAcidCipSteps} completedSteps={selectedCipRecord.completedSteps || []} />
              </>
            ) : (
              <CipAuditChecklist title="Daily SH8000 checklist" steps={dailyCipSteps} completedSteps={selectedCipRecord.completedSteps || []} />
            )}

            <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">
              <p><strong>Recorded by:</strong> {selectedCipRecord.recordedBy}</p>
              {selectedCipRecord.handedOverAt && <p><strong>Handed over:</strong> Shift {selectedCipRecord.handoverToShiftNumber || 'next'} by {selectedCipRecord.handedOverBy || selectedCipRecord.recordedBy} on {new Date(selectedCipRecord.handedOverAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}</p>}
              {selectedCipRecord.handoverAcceptedAt && <p><strong>Accepted by:</strong> {selectedCipRecord.handoverAcceptedBy || '—'} on {new Date(selectedCipRecord.handoverAcceptedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}</p>}
              {selectedCipRecord.completedBy && <p><strong>Completed by:</strong> {selectedCipRecord.completedBy}{selectedCipRecord.completionShiftNumber ? ` · Shift ${selectedCipRecord.completionShiftNumber}` : ''}</p>}
              <p><strong>Supervisor:</strong> {selectedCipRecord.supervisorName || 'Not recorded'}</p>
              {selectedCipRecord.supervisorSignedOffAt && <p><strong>Signed off:</strong> {new Date(selectedCipRecord.supervisorSignedOffAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}</p>}
            </div>
            {selectedCipRecord.notes && <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700"><strong>Notes:</strong> {selectedCipRecord.notes}</div>}
            <button onClick={() => { setShowCipDetailsModal(false); setSelectedCipRecordId(null); }} className="w-full px-4 py-2.5 bg-slate-100 text-slate-700 rounded-lg text-sm font-medium hover:bg-slate-200">Close audit</button>
          </div>
        )}
      </Modal>

      {/* New Shift Modal */}
      <Modal isOpen={showNewShiftModal} onClose={() => setShowNewShiftModal(false)} title="Create New Shift">
        <div className="space-y-4">
          <div>
            <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Milk Lot</label>
            <select value={newShift.milkLotId} onChange={(e) => setNewShift({ ...newShift, milkLotId: e.target.value })} className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white">
              <option value="">Select milk lot</option>
              {milkLots.map(lot => <option key={lot.id} value={lot.id}>{lot.lotCode}</option>)}
            </select>
          </div>
          <div>
            <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Shift Number</label>
            <input type="number" value={newShift.shiftNumber} onChange={(e) => setNewShift({ ...newShift, shiftNumber: parseInt(e.target.value) })} className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm" min="1" />
          </div>
          <div>
            <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Team (comma-separated)</label>
            <input type="text" value={newShift.team} onChange={(e) => setNewShift({ ...newShift, team: e.target.value })} className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm" placeholder="e.g. Rajesh, Amit, Suresh" />
          </div>
          <div className="flex gap-2 pt-2">
            <button onClick={handleCreateShift} className="flex-1 px-4 py-2.5 bg-indigo-600 text-white rounded-lg text-sm font-medium hover:bg-indigo-700">Create Shift</button>
            <button onClick={() => setShowNewShiftModal(false)} className="px-4 py-2.5 bg-slate-100 text-slate-700 rounded-lg text-sm font-medium hover:bg-slate-200">Cancel</button>
          </div>
        </div>
      </Modal>

      {/* New Round Modal */}
      <Modal isOpen={showNewRoundModal} onClose={() => setShowNewRoundModal(false)} title="Create New Round">
        <div className="space-y-4">
          <div>
            <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Shift</label>
            <select value={newRound.shiftId} onChange={(e) => handleShiftChange(e.target.value)} className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white">
              <option value="">Select shift</option>
              {availableRoundShifts.map((shift, index) => (
                <option key={shift.id} value={shift.id}>
                  Shift {shift.shiftNumber} - {shift.milkLotCode}{index === 0 ? ' (Latest)' : ''}
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Round #</label>
              <input type="number" value={newRound.roundNumber} onChange={(e) => setNewRound({ ...newRound, roundNumber: parseInt(e.target.value) })} className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm" min="1" />
            </div>
            <div>
              <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Type</label>
              <select value={newRound.type} onChange={(e) => setNewRound({ ...newRound, type: e.target.value as any })} className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white">
                <option value="D">D (Malai)</option>
                <option value="C/S">C/S (Rozana)</option>
                <option value="Halloumi">Halloumi</option>
              </select>
            </div>
          </div>
          <div>
            <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Planned Input (L)</label>
            <input type="number" value={newRound.plannedInput || ''} onChange={(e) => setNewRound({ ...newRound, plannedInput: Math.max(1, parseInt(e.target.value) || 1) })} className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm" min="1" />
          </div>
          <div>
            <div className="rounded-lg border border-blue-200 bg-blue-50 p-3">
              <p className="text-xs font-semibold text-blue-900">Automatic vessel deduction</p>
              <p className="mt-1 text-xs text-blue-800">When this round starts, its recorded milk quantity is deducted in order: Direct to production → BMC #2 → Silo → BMC #1 → BMC #3 → Auxiliary → IBCs.</p>
            </div>
          </div>
          <div className="flex gap-2 pt-2">
            <button onClick={handleCreateRound} className="flex-1 px-4 py-2.5 bg-emerald-600 text-white rounded-lg text-sm font-medium hover:bg-emerald-700">Create Round</button>
            <button onClick={() => setShowNewRoundModal(false)} className="px-4 py-2.5 bg-slate-100 text-slate-700 rounded-lg text-sm font-medium hover:bg-slate-200">Cancel</button>
          </div>
        </div>
      </Modal>
      </>
      )}
    </div>
  );
}
