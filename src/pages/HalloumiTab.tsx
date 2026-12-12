import {useRef as useSaveOperationRef} from 'react';
import {v4 as uuidv4} from 'uuid';
import {supabase} from '../lib/supabase';
import type {StateMutation} from '../lib/persistStateRecords';
import { useState, useEffect } from 'react';
import { useApp } from '../store/AppContext';
import { useToast } from '../components/Toast';
import { Modal } from '../components/Modal';
import { Plus, Clock, Package, Scissors, CheckCircle2, Thermometer, Beaker, ShieldAlert } from 'lucide-react';
import { getHalloumiBatchCode } from '../data/mockData';

// Halloumi-specific status flow
const halloumiStatusFlow = [
  'scheduled',
  'cacl2_added',
  'heating_34c',
  'rennet_added',
  'curd_setting',
  'curd_cut',
  'heating_42c',
  'presses',
  'whey_heating',
  'boiling',
  'salted',
  'chiller_storage',
  'weighed',
  'vacuum_packed',
  'sent_to_hcp',
  'handed_over',
] as const;

type HalloumiStatus = typeof halloumiStatusFlow[number];

const halloumiStatusLabels: Record<string, string> = {
  scheduled: 'Scheduled',
  cacl2_added: 'CaCl2 Added',
  heating_34c: 'Heating to 34°C',
  rennet_added: 'Rennet Added',
  curd_setting: 'Curd Setting',
  curd_cut: 'Curd Cut',
  heating_42c: 'Heating to 42°C',
  presses: 'Presses',
  whey_heating: 'Whey Heating to 90°C',
  boiling: 'Halloumi Boiling',
  salted: 'Salted',
  chiller_storage: 'Chiller Storage',
  weighed: 'Weighed',
  vacuum_packed: 'Vacuum Packed',
  sent_to_hcp: 'Sent to HCP',
  handed_over: 'Handed Over',
};

const halloumiStatusColors: Record<string, string> = {
  scheduled: 'bg-slate-400',
  cacl2_added: 'bg-blue-400',
  heating_34c: 'bg-blue-500',
  rennet_added: 'bg-indigo-400',
  curd_setting: 'bg-indigo-500',
  curd_cut: 'bg-purple-400',
  heating_42c: 'bg-purple-600',
  presses: 'bg-purple-700',
  whey_heating: 'bg-orange-500',
  boiling: 'bg-orange-600',
  salted: 'bg-teal-500',
  chiller_storage: 'bg-cyan-500',
  weighed: 'bg-emerald-400',
  vacuum_packed: 'bg-emerald-600',
  sent_to_hcp: 'bg-pink-500',
  handed_over: 'bg-emerald-700',
};

// Recipe details for each stage
const stageRecipes: Record<string, { title: string; details: string[] }> = {
  cacl2_added: {
    title: 'Add CaCl2 Solution',
    details: ['192g CaCl2 in 3.8L water', 'Add to milk and stir gently'],
  },
  heating_34c: {
    title: 'Heat to 34°C',
    details: ['Heat milk slowly to 34°C', 'Monitor temperature carefully'],
  },
  rennet_added: {
    title: 'Add Rennet',
    details: ['15ml rennet in 500ml water', 'Add to milk and stir gently'],
  },
  curd_setting: {
    title: 'Curd Setting',
    details: ['Let curd set for 30 minutes', 'Do not disturb during this time'],
  },
  curd_cut: {
    title: 'Curd Cutting',
    details: ['Cut curd into pieces', 'Ready for heating'],
  },
  heating_42c: {
    title: 'Heating to 42°C (40 min)',
    details: ['Heat slowly to 42°C over 40 minutes', 'Gently lift curd while heating', 'This separates whey from curd'],
  },
  presses: {
    title: 'Presses',
    details: ['Remove curd into presses', 'Press until firm'],
  },
  whey_heating: {
    title: 'Whey Heating to 90°C',
    details: ['Whey remains in vessel', 'Heat whey to 90°C'],
  },
  boiling: {
    title: 'Halloumi Boiling',
    details: ['Cut pressed halloumi to smaller pieces', 'Cook in hot whey until floating', 'Monitor until pieces float'],
  },
  salted: {
    title: 'Salted',
    details: ['Remove from whey', 'Cool and salt'],
  },
  chiller_storage: {
    title: 'Chiller Storage',
    details: ['Store in chiller', 'Hold for 4-6 hours'],
  },
  weighed: {
    title: 'Record Weight',
    details: ['Weigh final product', 'Record output weight'],
  },
};

export default function HalloumiTab({ selectedMilkLotId, canForceStage }: { selectedMilkLotId: string; canForceStage: boolean }) {
  const pendingSaveHandlers = useSaveOperationRef(new Set<string>());
  const halloumiAttempts=useSaveOperationRef(new Map<string,{signature:string;request:StateMutation}>());
  const { productionRounds, productionShifts, milkLots, updateProductionRound, updateMilkLot, addProductionRound, addProductionShift, forceAdvanceRoundStatus, commitProductionRecords } = useApp();
  const { showToast } = useToast();

  const [showNewShiftModal, setShowNewShiftModal] = useState(false);
  const [showNewRoundModal, setShowNewRoundModal] = useState(false);
  const [showWeightModal, setShowWeightModal] = useState(false);
  const [showVacuumPackModal, setShowVacuumPackModal] = useState(false);
  const [showSaleModal, setShowSaleModal] = useState(false);
  const [selectedRound, setSelectedRound] = useState<string | null>(null);
  const [weightInput, setWeightInput] = useState(0);
  const [vacuumPackInput, setVacuumPackInput] = useState(0);
  const [saleInput, setSaleInput] = useState(0);

  // Timer state
  const [timers, setTimers] = useState<Record<string, number>>({});

  // Filter halloumi rounds only
  const halloumiRounds = productionRounds.filter(r => r.type === 'Halloumi' && r.milkLotId === selectedMilkLotId);
  // Show ALL active shifts, not just those with halloumi rounds
  const halloumiShifts = productionShifts.filter(s => s.status === 'active' && s.milkLotId === selectedMilkLotId);

  // Group by shift
  const groupedByShift = halloumiRounds.reduce((acc, round) => {
    if (!acc[round.shiftId]) acc[round.shiftId] = [];
    acc[round.shiftId].push(round);
    return acc;
  }, {} as Record<string, typeof halloumiRounds>);

  const activeMilkLot = milkLots.find(m => m.id === selectedMilkLotId);

  // Update timers every second
  useEffect(() => {
    const interval = setInterval(() => {
      setTimers(prev => {
        const updated = { ...prev };
        halloumiRounds.forEach(round => {
          if (round.status === 'curd_setting' && round.curdSettingStartedAt) {
            const elapsed = Math.floor((Date.now() - new Date(round.curdSettingStartedAt).getTime()) / 1000);
            updated[round.id] = Math.max(0, 1800 - elapsed); // 30 minutes
          } else if (round.status === 'heating_42c' && round.curdCuttingStartedAt) {
            const elapsed = Math.floor((Date.now() - new Date(round.curdCuttingStartedAt).getTime()) / 1000);
            updated[round.id] = Math.max(0, 2400 - elapsed); // 40 minutes
          }
        });
        return updated;
      });
    }, 1000);
    
    return () => clearInterval(interval);
  }, [halloumiRounds]);

  const formatTime = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  };

  // New shift form
  const [newShift, setNewShift] = useState({
    milkLotId: activeMilkLot?.id || '',
    shiftNumber: 1,
    team: '',
    startedAt: new Date().toISOString().slice(0, 16),
  });

  // New round form
  const [newRound, setNewRound] = useState({
    shiftId: '',
    roundNumber: 1,
    plannedInput: 240,
    team: '',
  });

  const handleCreateShift = async () => {
    if (pendingSaveHandlers.current.has('handleCreateShift')) return;
    pendingSaveHandlers.current.add('handleCreateShift');
    try {
    if (!newShift.milkLotId) {
      showToast('error', 'Please select a milk lot');
      return;
    }
    const milkLot = milkLots.find(m => m.id === newShift.milkLotId);
    if (!milkLot) return;
    if (milkLot.productionClosed) {
      showToast('error', `Production for milk lot ${milkLot.lotCode} is closed`);
      return;
    }

    const created = await addProductionShift({
      milkLotId: newShift.milkLotId,
      milkLotCode: milkLot.lotCode,
      shiftNumber: newShift.shiftNumber,
      startedAt: new Date(newShift.startedAt).toISOString(),
      team: newShift.team.split(',').map(t => t.trim()).filter(Boolean),
      status: 'active',
    });
    if (!created) {
      showToast('error', `Shift ${newShift.shiftNumber} already exists for milk lot ${milkLot.lotCode}`);
      return;
    }
    showToast('success', `Halloumi Shift ${newShift.shiftNumber} created`);
    setShowNewShiftModal(false);
    setNewShift({ milkLotId: activeMilkLot?.id || '', shiftNumber: 1, team: '', startedAt: new Date().toISOString().slice(0, 16) });

    } catch (error) { showToast('error', error instanceof Error ? error.message : 'Save was not confirmed. Keep the form open and retry.'); } finally { pendingSaveHandlers.current.delete('handleCreateShift'); }
  };

  const handleCreateRound = async () => {
    if (pendingSaveHandlers.current.has('handleCreateRound')) return;
    pendingSaveHandlers.current.add('handleCreateRound');
    try {
    if (!newRound.shiftId || newRound.plannedInput <= 0) {
      showToast('error', 'Please select a shift and enter a positive milk quantity');
      return;
    }
    const shift = productionShifts.find(s => s.id === newRound.shiftId);
    if (!shift) return;
    const milkLot = milkLots.find(m => m.id === shift.milkLotId);
    if (milkLot?.productionClosed) {
      showToast('error', `Production for milk lot ${milkLot.lotCode} is closed`);
      return;
    }

    await addProductionRound({
      milkLotId: shift.milkLotId,
      milkLotCode: shift.milkLotCode,
      shiftId: shift.id,
      shiftNumber: shift.shiftNumber,
      roundNumber: newRound.roundNumber,
      type: 'Halloumi',
      status: 'scheduled',
      team: newRound.team ? newRound.team.split(',').map(t => t.trim()).filter(Boolean) : shift.team,
      plannedInput: newRound.plannedInput,
      actualInput: newRound.plannedInput,
      outputWeight: 0,
      startTime: new Date().toISOString(),
      locked: false,
      batchCode: getHalloumiBatchCode(shift.milkLotCode),
      sourceBatchCode: shift.milkLotCode,
    });
    showToast('success', `Halloumi round created: ${getHalloumiBatchCode(shift.milkLotCode)}/S${shift.shiftNumber}/R${newRound.roundNumber}`);
    setShowNewRoundModal(false);
    setNewRound({ shiftId: '', roundNumber: 1, plannedInput: 240, team: '' });

    } catch (error) { showToast('error', error instanceof Error ? error.message : 'Save was not confirmed. Keep the form open and retry.'); } finally { pendingSaveHandlers.current.delete('handleCreateRound'); }
  };

  const handleStatusChange = async (roundId: string, newStatus: HalloumiStatus) => {
    if (pendingSaveHandlers.current.has('handleStatusChange')) return;
    pendingSaveHandlers.current.add('handleStatusChange');
    try {
    const updates: any = { status: newStatus };
    
    if (newStatus === 'curd_setting') {
      updates.curdSettingStartedAt = new Date().toISOString();
    } else if (newStatus === 'heating_42c') {
      updates.curdCuttingStartedAt = new Date().toISOString();
    }

    await updateProductionRound(roundId, updates);
    showToast('success', `Status: ${halloumiStatusLabels[newStatus]}`);

    } catch (error) { showToast('error', error instanceof Error ? error.message : 'Save was not confirmed. Keep the form open and retry.'); } finally { pendingSaveHandlers.current.delete('handleStatusChange'); }
  };

  const handleRecordWeight = async () => {
    if (pendingSaveHandlers.current.has('handleRecordWeight')) return;
    pendingSaveHandlers.current.add('handleRecordWeight');
    try {
    if (!selectedRound || weightInput <= 0) {
      showToast('error', 'Please enter a valid weight');
      return;
    }

    const round = halloumiRounds.find(item => item.id === selectedRound);
    const milkLot = round ? milkLots.find(lot => lot.id === round.milkLotId) : undefined;
    if (!round || !milkLot) return;

    const existingPool = milkLot.halloumiPool || {
      batchId: getHalloumiBatchCode(milkLot.lotCode),
      milkLotId: milkLot.id,
      totalProduced: 0,
      vacuumPacked: 0,
      soldWeight: 0,
      usedInCrumbing: 0,
      availableForCrumbing: 0,
      roundsContributed: [],
    };

    const attemptKey=`weight:${round.id}`,signature=String(weightInput),previous=halloumiAttempts.current.get(attemptKey);
    if(previous&&previous.signature!==signature)throw Error('Retry the earlier output quantity first so its save can be confirmed.');
    const nextPool={...existingPool,...(!supabase?{totalProduced:Math.max(0,existingPool.totalProduced+weightInput-(round.outputWeight||0))}:{}),batchId:existingPool.batchId||getHalloumiBatchCode(milkLot.lotCode),roundsContributed:existingPool.roundsContributed.includes(round.id)?existingPool.roundsContributed:[...existingPool.roundsContributed,round.id]};
    const request:StateMutation=previous?.request||{id:uuidv4(),groups:[
      {key:'vejoy_productionRounds',records:[{id:round.id,before:round,after:{...round,outputWeight:weightInput,status:'weighed'}}]},
      {key:'vejoy_milkLots',records:[{id:milkLot.id,before:milkLot,after:{...milkLot,halloumiPool:nextPool}}]},
    ]};
    halloumiAttempts.current.set(attemptKey,{signature,request});
    try{await commitProductionRecords(request);}catch(error){if(!(error as {uncertain?:boolean}).uncertain)halloumiAttempts.current.delete(attemptKey);throw error;}
    halloumiAttempts.current.delete(attemptKey);
    showToast('success', `Weight recorded: ${weightInput} kg`);
    setShowWeightModal(false);
    setWeightInput(0);

    } catch (error) { showToast('error', error instanceof Error ? error.message : 'Save was not confirmed. Keep the form open and retry.'); } finally { pendingSaveHandlers.current.delete('handleRecordWeight'); }
  };

  const handleVacuumPack = async () => {
    if (pendingSaveHandlers.current.has('handleVacuumPack')) return;
    pendingSaveHandlers.current.add('handleVacuumPack');
    try {
    if (!selectedRound || vacuumPackInput <= 0) {
      showToast('error', 'Please enter a valid vacuum-packed quantity');
      return;
    }
    const round = halloumiRounds.find(item => item.id === selectedRound);
    const milkLot = round ? milkLots.find(lot => lot.id === round.milkLotId) : undefined;
    if (!round || !milkLot) return;
    const attemptKey=`vacuum:${round.id}`,signature=String(vacuumPackInput),previous=halloumiAttempts.current.get(attemptKey);
    if(previous&&previous.signature!==signature)throw Error('Retry the earlier vacuum-packed quantity first so its save can be confirmed.');
    const alreadyPacked = round.vacuumPackedWeight || 0;
    const remainingFromRound = Math.max(0, (round.outputWeight || 0) - alreadyPacked);
    if (!previous && vacuumPackInput > remainingFromRound) {
      showToast('error', `Only ${remainingFromRound.toFixed(2)} kg remains available from this round`);
      return;
    }
    const existingPool = milkLot.halloumiPool;
    if (!existingPool) {
      showToast('error', 'Record the Halloumi output weight before vacuum packing');
      return;
    }


    const request:StateMutation=previous?.request||{id:uuidv4(),groups:[{key:'vejoy_productionRounds',records:[{id:round.id,before:round,after:{...round,status:'vacuum_packed',vacuumPackedWeight:alreadyPacked+vacuumPackInput}}]},...(!supabase?[{key:'vejoy_milkLots',records:[{id:milkLot.id,before:milkLot,after:{...milkLot,halloumiPool:{...existingPool,vacuumPacked:existingPool.vacuumPacked+vacuumPackInput,availableForCrumbing:Math.max(0,existingPool.availableForCrumbing||0)+vacuumPackInput}}}]}]:[])]};
    halloumiAttempts.current.set(attemptKey,{signature,request});
    try{await commitProductionRecords(request);}catch(error){if(!(error as {uncertain?:boolean}).uncertain)halloumiAttempts.current.delete(attemptKey);throw error;}
    halloumiAttempts.current.delete(attemptKey);
    showToast('success', `${vacuumPackInput.toFixed(2)} kg vacuumed and stored in the Halloumi pool`);
    setShowVacuumPackModal(false);
    setVacuumPackInput(0);

    } catch (error) { showToast('error', error instanceof Error ? error.message : 'Save was not confirmed. Keep the form open and retry.'); } finally { pendingSaveHandlers.current.delete('handleVacuumPack'); }
  };

  const handleRecordSale = async () => {
    if (pendingSaveHandlers.current.has('handleRecordSale')) return;
    pendingSaveHandlers.current.add('handleRecordSale');
    try {
    if (saleInput <= 0) {
      showToast('error', 'Enter a valid quantity sold');
      return;
    }
    if (!activeMilkLot?.halloumiPool) {
      showToast('error', 'There is no Halloumi pool for this milk lot');
      return;
    }
    const pool = activeMilkLot.halloumiPool;
    const available = Math.max(0, pool.availableForCrumbing || 0);
    if (saleInput > available + 0.01) {
      showToast('error', `Only ${available.toFixed(2)} kg is available for sale or crumbing`);
      return;
    }
    await updateMilkLot(activeMilkLot.id, {
      halloumiPool: {
        ...pool,
        soldWeight: (pool.soldWeight || 0) + saleInput,
        usedInCrumbing: pool.usedInCrumbing || 0,
        availableForCrumbing: Math.max(0, available - saleInput),
      },
    });
    showToast('success', `${saleInput.toFixed(2)} kg recorded as sold Halloumi`);
    setShowSaleModal(false);
    setSaleInput(0);

    } catch (error) { showToast('error', error instanceof Error ? error.message : 'Save was not confirmed. Keep the form open and retry.'); } finally { pendingSaveHandlers.current.delete('handleRecordSale'); }
  };

  const getActionButtons = (round: any) => {
    const buttons = [];

    if (canForceStage && round.status !== 'handed_over') {
      buttons.push(<button key="force" onClick={() => { if (window.confirm('Force this Halloumi round to the next stage?')) void forceAdvanceRoundStatus(round.id).then((ok) => showToast(ok ? 'success' : 'error', ok ? 'Round advanced by admin override' : 'Server rejected the override')); }} className="flex items-center gap-1 px-3 py-1.5 bg-amber-600 text-white rounded text-xs font-medium hover:bg-amber-700"><ShieldAlert className="w-3 h-3" /> Force next stage</button>);
    }

    if (round.status === 'scheduled') {
      buttons.push(
        <button
          key="cacl2"
          onClick={async () => { try { await handleStatusChange(round.id, 'cacl2_added'); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }}
          className="px-3 py-1.5 bg-blue-500 text-white rounded text-xs font-medium hover:bg-blue-600"
        >
          <Beaker className="w-3 h-3 inline mr-1" />
          Add CaCl2
        </button>
      );
    } else if (round.status === 'cacl2_added') {
      buttons.push(
        <button
          key="heat"
          onClick={async () => { try { await handleStatusChange(round.id, 'heating_34c'); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }}
          className="px-3 py-1.5 bg-blue-600 text-white rounded text-xs font-medium hover:bg-blue-700"
        >
          <Thermometer className="w-3 h-3 inline mr-1" />
          Heat to 34°C
        </button>
      );
    } else if (round.status === 'heating_34c') {
      buttons.push(
        <button
          key="rennet"
          onClick={async () => { try { await handleStatusChange(round.id, 'rennet_added'); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }}
          className="px-3 py-1.5 bg-indigo-500 text-white rounded text-xs font-medium hover:bg-indigo-600"
        >
          <Beaker className="w-3 h-3 inline mr-1" />
          Add Rennet
        </button>
      );
    } else if (round.status === 'rennet_added') {
      buttons.push(
        <button
          key="curd_set"
          onClick={async () => { try { await handleStatusChange(round.id, 'curd_setting'); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }}
          className="px-3 py-1.5 bg-indigo-600 text-white rounded text-xs font-medium hover:bg-indigo-700"
        >
          Start Curd Setting (30 min)
        </button>
      );
    } else if (round.status === 'curd_setting') {
      const timer = timers[round.id] || 0;
      buttons.push(
        <div key="curd_timer" className="flex items-center gap-2">
          <Clock className="w-4 h-4 text-indigo-500" />
          <span className="text-xs font-mono font-bold text-indigo-700">{formatTime(timer)}</span>
          {timer === 0 && (
            <button
              onClick={async () => { try { await handleStatusChange(round.id, 'curd_cut'); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }}
              className="px-3 py-1.5 bg-purple-400 text-white rounded text-xs font-medium hover:bg-purple-500"
            >
              <Scissors className="w-3 h-3 inline mr-1" />
              Cut Curd
            </button>
          )}
        </div>
      );
    } else if (round.status === 'curd_cut') {
      buttons.push(
        <button
          key="start_heating"
          onClick={async () => { try { await handleStatusChange(round.id, 'heating_42c'); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }}
          className="px-3 py-1.5 bg-purple-500 text-white rounded text-xs font-medium hover:bg-purple-600"
        >
          <Thermometer className="w-3 h-3 inline mr-1" />
          Start Heating to 42°C (40 min)
        </button>
      );
    } else if (round.status === 'heating_42c') {
      const timer = timers[round.id] || 0;
      buttons.push(
        <div key="heating_timer" className="flex items-center gap-2">
          <Clock className="w-4 h-4 text-purple-600" />
          <span className="text-xs font-mono font-bold text-purple-700">{formatTime(timer)}</span>
          {timer === 0 && (
            <button
              onClick={async () => { try { await handleStatusChange(round.id, 'presses'); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }}
              className="px-3 py-1.5 bg-purple-700 text-white rounded text-xs font-medium hover:bg-purple-800"
            >
              To Presses
            </button>
          )}
        </div>
      );
    } else if (round.status === 'presses') {
      buttons.push(
        <button
          key="whey"
          onClick={async () => { try { await handleStatusChange(round.id, 'whey_heating'); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }}
          className="px-3 py-1.5 bg-orange-500 text-white rounded text-xs font-medium hover:bg-orange-600"
        >
          <Thermometer className="w-3 h-3 inline mr-1" />
          Heat Whey to 90°C
        </button>
      );
    } else if (round.status === 'whey_heating') {
      buttons.push(
        <button
          key="boil"
          onClick={async () => { try { await handleStatusChange(round.id, 'boiling'); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }}
          className="px-3 py-1.5 bg-orange-600 text-white rounded text-xs font-medium hover:bg-orange-700"
        >
          Start Boiling
        </button>
      );
    } else if (round.status === 'boiling') {
      buttons.push(
        <button
          key="salt"
          onClick={async () => { try { await handleStatusChange(round.id, 'salted'); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }}
          className="px-3 py-1.5 bg-teal-500 text-white rounded text-xs font-medium hover:bg-teal-600"
        >
          Salt
        </button>
      );
    } else if (round.status === 'salted') {
      buttons.push(
        <button
          key="chiller"
          onClick={async () => { try { await handleStatusChange(round.id, 'chiller_storage'); } catch(error) { showToast('error',error instanceof Error?error.message:'Save was not confirmed.'); } }}
          className="px-3 py-1.5 bg-cyan-500 text-white rounded text-xs font-medium hover:bg-cyan-600"
        >
          Store in Chiller
        </button>
      );
    } else if (round.status === 'chiller_storage') {
      buttons.push(
        <button
          key="weigh"
          onClick={() => {
            setSelectedRound(round.id);
            setShowWeightModal(true);
          }}
          className="px-3 py-1.5 bg-emerald-400 text-white rounded text-xs font-medium hover:bg-emerald-500"
        >
          Record Weight
        </button>
      );
    } else if (round.status === 'weighed') {
      buttons.push(
        <div key="final" className="flex gap-2">
          <button
            onClick={() => {
              setSelectedRound(round.id);
              setVacuumPackInput(0);
              setShowVacuumPackModal(true);
            }}
            className="flex items-center gap-1 px-3 py-1.5 bg-emerald-600 text-white rounded text-xs font-medium hover:bg-emerald-700"
          >
            <Package className="w-3 h-3" /> Vacuum &amp; Store
          </button>
        </div>
      );
    } else if (round.status === 'vacuum_packed' || round.status === 'sent_to_hcp') {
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

  const getStageRecipe = (status: string) => {
    return stageRecipes[status];
  };

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-lg font-bold text-slate-900">Halloumi Production</h3>
          <p className="text-sm text-slate-500">
            Milk Lot: <span className="font-medium text-slate-700">{activeMilkLot?.lotCode}</span> • Input: 240L
          </p>
        </div>
        <div className="flex gap-2">
          <button
            onClick={() => setShowNewShiftModal(true)}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium bg-indigo-600 text-white hover:bg-indigo-700"
          >
            <Plus className="w-4 h-4" /> New Shift
          </button>
          <button
            onClick={() => setShowNewRoundModal(true)}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium bg-emerald-600 text-white hover:bg-emerald-700"
          >
            <Plus className="w-4 h-4" /> New Round
          </button>
        </div>
      </div>

      {activeMilkLot?.halloumiPool && (
        <div className="bg-gradient-to-r from-cyan-50 to-blue-50 border border-cyan-200 rounded-xl p-4">
          <h4 className="text-sm font-semibold text-cyan-900 mb-3">🧀 Common Halloumi Pool</h4>
          <div className="grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-sm">
            <div className="bg-white rounded-lg border border-cyan-100 p-3"><p className="text-xs text-slate-500">Pool batch</p><p className="font-bold text-slate-900">{activeMilkLot.halloumiPool.batchId}</p><p className="text-[11px] text-slate-500">Milk lot {activeMilkLot.lotCode}</p></div>
            <div className="bg-white rounded-lg border border-cyan-100 p-3"><p className="text-xs text-slate-500">Total produced</p><p className="font-bold text-slate-900">{activeMilkLot.halloumiPool.totalProduced.toFixed(2)} kg</p></div>
            <div className="bg-white rounded-lg border border-cyan-100 p-3"><p className="text-xs text-slate-500">Total vacuum packed</p><p className="font-bold text-cyan-700">{activeMilkLot.halloumiPool.vacuumPacked.toFixed(2)} kg</p></div>
            <div className="bg-white rounded-lg border border-cyan-100 p-3"><p className="text-xs text-slate-500">Sold</p><p className="font-bold text-emerald-700">{(activeMilkLot.halloumiPool.soldWeight || 0).toFixed(2)} kg</p></div>
            <div className="bg-white rounded-lg border border-cyan-100 p-3"><p className="text-xs text-slate-500">Used in crumbing</p><p className="font-bold text-pink-700">{(activeMilkLot.halloumiPool.usedInCrumbing || 0).toFixed(2)} kg</p></div>
            <div className="bg-white rounded-lg border border-cyan-100 p-3"><p className="text-xs text-slate-500">Available for sale / crumbing</p><p className="font-bold text-blue-700">{activeMilkLot.halloumiPool.availableForCrumbing.toFixed(2)} kg</p></div>
          </div>
          {(activeMilkLot.halloumiPool.hcpAccountingVersion || 0) >= 1 && <div className="mt-3 rounded-lg border border-cyan-100 bg-white p-3 text-xs text-cyan-900">
            <p className="font-semibold">Available balance · reconciled from production and HCP records</p>
            <p className="mt-1">{Math.max(activeMilkLot.halloumiPool.vacuumPacked, activeMilkLot.halloumiPool.hcpLegacyStockBasisKg || 0).toFixed(2)} kg recorded stock − {(activeMilkLot.halloumiPool.hcpAllocatedKg || 0).toFixed(2)} kg issued to HCP + {(activeMilkLot.halloumiPool.hcpReturnedKg || 0).toFixed(2)} kg returned to chiller − {((activeMilkLot.halloumiPool.soldWeight || 0) + (activeMilkLot.halloumiPool.handedOverWeight || 0)).toFixed(2)} kg sold / transferred − {((activeMilkLot.halloumiPool.hcpLegacyUsedKg || 0) + (activeMilkLot.halloumiPool.hcpOtherAllocatedKg || 0)).toFixed(2)} kg legacy / discrepancy allocations = {activeMilkLot.halloumiPool.availableForCrumbing.toFixed(2)} kg</p>
            {((activeMilkLot.halloumiPool.hcpOverdrawKg || 0) > 0 || activeMilkLot.halloumiPool.hcpAccountingWarnings?.length) ? <p role="alert" className="mt-2 font-semibold text-red-700">Owner review required. {(activeMilkLot.halloumiPool.hcpOverdrawKg || 0) > 0 ? `Overdraw: ${activeMilkLot.halloumiPool.hcpOverdrawKg!.toFixed(2)} kg. ` : ''}{activeMilkLot.halloumiPool.hcpAccountingWarnings?.join(' ')}</p> : null}
          </div>}
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-cyan-800">Vacuuming only preserves Halloumi in the chiller. It does not record a sale; the unallocated vacuumed balance can later be sold, handed to Distribution, or used in HCP crumbing.</p>
            <p className="mt-1 text-[11px] text-cyan-700">Handed to Distribution: {(activeMilkLot.halloumiPool.handedOverWeight || 0).toFixed(2)} kg</p>
            {activeMilkLot.halloumiPool.availableForCrumbing > 0 && <button type="button" onClick={() => { setSaleInput(0); setShowSaleModal(true); }} className="rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-700">Record sold quantity</button>}
          </div>
        </div>
      )}

      {/* Production Board */}
      <div className="space-y-4">
        {Object.entries(groupedByShift).map(([shiftId, rounds]) => {
          const shift = productionShifts.find(s => s.id === shiftId);
          if (!shift) return null;

          return (
            <div key={shiftId} className="bg-white rounded-xl border border-slate-200 overflow-hidden">
              {/* Shift Header */}
              <div className="px-4 py-3 bg-indigo-50 border-b border-indigo-200">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <span className="w-8 h-8 rounded-full bg-indigo-600 text-white text-sm font-bold flex items-center justify-center">
                      {shift.shiftNumber}
                    </span>
                    <div>
                      <div className="text-sm font-semibold text-slate-900">Shift {shift.shiftNumber}</div>
                      <div className="text-xs text-slate-500">Team: {shift.team.join(', ')}</div>
                    </div>
                  </div>
                  <span className="text-xs text-slate-500">{rounds.length} round{rounds.length !== 1 ? 's' : ''}</span>
                </div>
              </div>

              {/* Rounds Table */}
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-slate-100">
                      <th className="px-4 py-2 text-left font-medium text-slate-500 text-xs uppercase tracking-wide w-36">Batch ID</th>
                      <th className="px-4 py-2 text-left font-medium text-slate-500 text-xs uppercase tracking-wide">Status</th>
                      <th className="px-4 py-2 text-left font-medium text-slate-500 text-xs uppercase tracking-wide">Recipe / Instructions</th>
                      <th className="px-4 py-2 text-left font-medium text-slate-500 text-xs uppercase tracking-wide w-20">Output</th>
                      <th className="px-4 py-2 text-left font-medium text-slate-500 text-xs uppercase tracking-wide">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-50">
                    {rounds.map((round) => {
                      const recipe = getStageRecipe(round.status);
                      return (
                        <tr key={round.id} className="hover:bg-slate-50/50">
                          <td className="px-4 py-3">
                            <div className="font-mono text-xs font-bold text-slate-900">
                              HAL S{round.shiftNumber}/R{round.roundNumber}
                            </div>
                            <div className="text-xs text-slate-500">{round.plannedInput}L input</div>
                          </td>
                          <td className="px-4 py-3">
                            <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium text-white ${halloumiStatusColors[round.status]}`}>
                              {halloumiStatusLabels[round.status]}
                            </span>
                          </td>
                          <td className="px-4 py-3">
                            {recipe ? (
                              <div className="bg-blue-50 border border-blue-200 rounded p-2">
                                <p className="text-xs font-medium text-blue-900">{recipe.title}</p>
                                <ul className="text-xs text-blue-700 mt-1 space-y-0.5">
                                  {recipe.details.map((detail, i) => (
                                    <li key={i}>• {detail}</li>
                                  ))}
                                </ul>
                              </div>
                            ) : (
                              <span className="text-xs text-slate-400">—</span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-slate-600 text-xs">
                            {round.outputWeight > 0 ? `${round.outputWeight} kg` : '—'}
                          </td>
                          <td className="px-4 py-3">
                            <div className="flex gap-1 flex-wrap">
                              {getActionButtons(round)}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          );
        })}

        {halloumiRounds.length === 0 && (
          <div className="bg-white rounded-xl border border-slate-200 p-8 text-center">
            <p className="text-slate-500">No halloumi rounds yet. Create a shift and round to begin.</p>
          </div>
        )}
      </div>

      {/* New Shift Modal */}
      <Modal isOpen={showNewShiftModal} onClose={() => setShowNewShiftModal(false)} title="Create New Halloumi Shift">
        <div className="space-y-4">
          <div>
            <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Milk Lot</label>
            <select
              value={newShift.milkLotId}
              onChange={(e) => setNewShift({ ...newShift, milkLotId: e.target.value })}
              className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white"
            >
              <option value="">Select milk lot</option>
              {milkLots.map(lot => (
                <option key={lot.id} value={lot.id}>{lot.lotCode}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Shift Number</label>
            <input
              type="number"
              value={newShift.shiftNumber}
              onChange={(e) => setNewShift({ ...newShift, shiftNumber: parseInt(e.target.value) })}
              className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm"
              min="1"
            />
          </div>
          <div>
            <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Team (comma-separated)</label>
            <input
              type="text"
              value={newShift.team}
              onChange={(e) => setNewShift({ ...newShift, team: e.target.value })}
              className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm"
              placeholder="e.g. Rajesh, Amit, Suresh"
            />
          </div>
          <div className="flex gap-2 pt-2">
            <button
              onClick={handleCreateShift}
              className="flex-1 px-4 py-2.5 bg-indigo-600 text-white rounded-lg text-sm font-medium hover:bg-indigo-700"
            >
              Create Shift
            </button>
            <button
              onClick={() => setShowNewShiftModal(false)}
              className="px-4 py-2.5 bg-slate-100 text-slate-700 rounded-lg text-sm font-medium hover:bg-slate-200"
            >
              Cancel
            </button>
          </div>
        </div>
      </Modal>

      {/* New Round Modal */}
      <Modal isOpen={showNewRoundModal} onClose={() => setShowNewRoundModal(false)} title="Create New Halloumi Round">
        <div className="space-y-4">
          <div className="bg-blue-50 border border-blue-200 rounded-lg p-3">
            <p className="text-xs text-blue-800">
              <strong>Note:</strong> Halloumi rounds default to 240L milk. Adjust the input quantity when needed.
            </p>
          </div>
          <div>
            <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Shift</label>
            <select
              value={newRound.shiftId}
              onChange={(e) => {
                const shiftId = e.target.value;
                const existingRounds = halloumiRounds.filter(r => r.shiftId === shiftId).length;
                setNewRound({ ...newRound, shiftId, roundNumber: existingRounds + 1 });
              }}
              className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white"
            >
              <option value="">Select shift</option>
              {halloumiShifts.filter(s => s.status === 'active').map(s => (
                <option key={s.id} value={s.id}>Shift {s.shiftNumber} - {s.milkLotCode}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Round Number</label>
            <input
              type="number"
              value={newRound.roundNumber}
              onChange={(e) => setNewRound({ ...newRound, roundNumber: parseInt(e.target.value) })}
              className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm"
              min="1"
            />
          </div>
          <div>
            <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Input Quantity (L)</label>
            <input type="number" value={newRound.plannedInput || ''} onChange={(e) => setNewRound({ ...newRound, plannedInput: Math.max(1, parseInt(e.target.value) || 1) })} className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm" min="1" />
          </div>
          <div>
            <div className="rounded-lg border border-blue-200 bg-blue-50 p-3">
              <p className="text-xs font-semibold text-blue-900">Automatic vessel deduction</p>
              <p className="mt-1 text-xs text-blue-800">When this round starts, its recorded milk quantity is deducted in order: Direct to production → BMC #2 → Silo → BMC #1 → BMC #3 → Auxiliary → IBCs.</p>
            </div>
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
          {newRound.shiftId && (
            <div className="bg-slate-50 rounded-lg p-3">
              <p className="text-xs text-slate-500">Batch ID will be:</p>
              <p className="font-mono text-sm font-bold text-slate-900 mt-1">
                HAL S{productionShifts.find(s => s.id === newRound.shiftId)?.shiftNumber}/R{newRound.roundNumber}
              </p>
              <p className="text-xs text-slate-500 mt-1">Input: {newRound.plannedInput}L milk</p>
            </div>
          )}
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

      {/* Weight Recording Modal */}
      <Modal isOpen={showWeightModal} onClose={() => setShowWeightModal(false)} title="Record Final Weight">
        <div className="space-y-4">
          <div>
            <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Final Product Weight (kg)</label>
            <input
              type="number"
              value={weightInput || ''}
              onChange={(e) => setWeightInput(parseFloat(e.target.value) || 0)}
              className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm"
              step="0.1"
              min="0"
              placeholder="e.g., 26.5"
            />
          </div>
          <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-3">
            <p className="text-xs text-emerald-800">
              <strong>Expected yield:</strong> 24-28 kg from 240L milk
            </p>
          </div>
          <div className="flex gap-2 pt-2">
            <button
              onClick={handleRecordWeight}
              className="flex-1 px-4 py-2.5 bg-emerald-600 text-white rounded-lg text-sm font-medium hover:bg-emerald-700"
            >
              Record Weight
            </button>
            <button
              onClick={() => setShowWeightModal(false)}
              className="px-4 py-2.5 bg-slate-100 text-slate-700 rounded-lg text-sm font-medium hover:bg-slate-200"
            >
              Cancel
            </button>
          </div>
        </div>
      </Modal>

      <Modal isOpen={showVacuumPackModal} onClose={() => setShowVacuumPackModal(false)} title="Vacuum & Store Halloumi">
        <div className="space-y-4">
          <p className="text-xs text-slate-500">Enter the quantity being vacuumed and stored in the chiller. This is preserved stock for a future sale, Distribution handover, or HCP crumbing; it is not recorded as sold.</p>
          <div>
            <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Quantity to vacuum &amp; store (kg)</label>
            <input type="number" value={vacuumPackInput} onChange={(e) => setVacuumPackInput(parseFloat(e.target.value) || 0)} className="mt-1 w-full px-3 py-2 border border-slate-200 rounded-lg text-sm" step="0.1" min="0" placeholder="e.g., 18.5" />
          </div>
          <div className="bg-cyan-50 border border-cyan-200 rounded-lg p-3 text-xs text-cyan-800">
            The unselected balance remains unallocated. It can be vacuumed later, sold from the pool, handed to Distribution, or allocated to HCP crumbing once vacuumed.
          </div>
          <div className="flex gap-2 pt-2">
            <button onClick={handleVacuumPack} className="flex-1 px-4 py-2.5 bg-emerald-600 text-white rounded-lg text-sm font-medium hover:bg-emerald-700">Save vacuum allocation</button>
            <button onClick={() => setShowVacuumPackModal(false)} className="px-4 py-2.5 bg-slate-100 text-slate-700 rounded-lg text-sm font-medium">Cancel</button>
          </div>
        </div>
      </Modal>

      <Modal isOpen={showSaleModal} onClose={() => setShowSaleModal(false)} title="Record Halloumi Sale">
        <div className="space-y-4">
          <p className="text-xs text-slate-500">Record only the quantity leaving the common Halloumi pool as sold product. Vacuuming alone does not count as a sale.</p>
          <div>
            <label className="text-xs font-medium text-slate-600 uppercase tracking-wide">Sold quantity (kg)</label>
            <input type="number" value={saleInput || ''} onChange={(e) => setSaleInput(parseFloat(e.target.value) || 0)} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" step="0.1" min="0" placeholder="e.g., 18.5" />
          </div>
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800">
            Available for sale or crumbing: {(activeMilkLot?.halloumiPool?.availableForCrumbing || 0).toFixed(2)} kg
          </div>
          <div className="flex gap-2 pt-2">
            <button type="button" onClick={handleRecordSale} className="flex-1 rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-emerald-700">Record sale</button>
            <button type="button" onClick={() => setShowSaleModal(false)} className="rounded-lg bg-slate-100 px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-200">Cancel</button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
