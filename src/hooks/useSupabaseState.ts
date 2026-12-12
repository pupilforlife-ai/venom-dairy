import { useEffect, useRef, useState } from 'react';
import {v4 as uuidv4} from 'uuid';
import { supabase } from '../lib/supabase';
import {changedRecords} from '../traceability/server/commit';
import {applyRecordPatch,type StateRecordPatch} from '../lib/stateRecordPatch';

interface AppStateRow<T> {
  key: string;
  value: T;
  version: number;
}

// Realtime can omit a large JSONB column from a change notification. Never
// treat that notification as a complete app_state row: doing so replaces an
// array with undefined and crashes every view that reads it.
export function isCompleteAppStateRow<T>(row: unknown, key: string, initialValue: T): row is AppStateRow<T> {
  if (!isRecord(row) || row.key !== key || typeof row.version !== 'number' || !Number.isFinite(row.version)) return false;
  if (!Object.prototype.hasOwnProperty.call(row, 'value')) return false;
  if (Array.isArray(initialValue)) return Array.isArray(row.value);
  if (isRecord(initialValue)) return isRecord(row.value);
  return row.value !== undefined && typeof row.value === typeof initialValue;
}

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function jsonEqual(left: unknown, right: unknown) {
  if (left === right) return true;
  return JSON.stringify(left) === JSON.stringify(right);
}

// Merge a local edit onto the latest server snapshot. State is stored as one
// JSON array per collection, so replacing the whole array from a stale tab
// can otherwise erase another user's round update. We preserve server items
// that the local edit did not touch and merge object fields independently.
export function mergePersistedValue<T>(base: T, next: T, remote: T): T {
  if (Array.isArray(base) && Array.isArray(next) && Array.isArray(remote)) {
    const hasStableIds = [...base, ...next, ...remote].every(item => isRecord(item) && typeof item.id === 'string');
    if (hasStableIds) {
      const baseById = new Map(base.map(item => [String((item as JsonRecord).id), item]));
      const nextById = new Map(next.map(item => [String((item as JsonRecord).id), item]));
      const remoteById = new Map(remote.map(item => [String((item as JsonRecord).id), item]));
      const merged = remote.filter(item => {
        const id = String((item as JsonRecord).id);
        // A deletion is honoured only when the remote item is still the same
        // item the local edit started from; otherwise preserve the newer edit.
        if (!nextById.has(id) && baseById.has(id)) {
          return !jsonEqual(remoteById.get(id), baseById.get(id));
        }
        return true;
      }).map(item => {
        const id = String((item as JsonRecord).id);
        const baseItem = baseById.get(id);
        const nextItem = nextById.get(id);
        if (!baseItem || !nextItem || jsonEqual(baseItem, nextItem)) return item;
        return mergePersistedValue(baseItem, nextItem, item);
      });

      // Preserve locally added records that are not on the server yet.
      next.forEach(item => {
        const id = String((item as JsonRecord).id);
        if (!remoteById.has(id) && !baseById.has(id)) merged.push(item);
      });
      return merged as T;
    }
  }

  if (isRecord(base) && isRecord(next) && isRecord(remote)) {
    const merged: JsonRecord = { ...remote };
    const keys = new Set([...Object.keys(base), ...Object.keys(next)]);
    keys.forEach(key => {
      const baseHas = Object.prototype.hasOwnProperty.call(base, key);
      const nextHas = Object.prototype.hasOwnProperty.call(next, key);
      const baseValue = base[key];
      const nextValue = next[key];
      const remoteValue = remote[key];

      if (!nextHas && baseHas) {
        if (jsonEqual(remoteValue, baseValue)) delete merged[key];
        return;
      }
      if (!nextHas || jsonEqual(baseValue, nextValue)) return;
      if (nextValue === undefined) {
        if (jsonEqual(remoteValue, baseValue)) delete merged[key];
        return;
      }
      if ((baseValue === undefined || isRecord(baseValue)) && isRecord(nextValue) && isRecord(remoteValue)) {
        // A first-time optional audit map can be added on two devices at once.
        // Merge its distinct receipt IDs rather than losing the remote receipt.
        merged[key] = mergePersistedValue(baseValue ?? {}, nextValue, remoteValue);
      } else {
        merged[key] = nextValue;
      }
    });
    return merged as T;
  }

  return next;
}

function readLocalValue<T>(key: string, initialValue: T): T {
  try {
    const item = window.localStorage.getItem(key);
    return item ? JSON.parse(item) as T : initialValue;
  } catch (error) {
    console.error(`Error loading ${key} from localStorage:`, error);
    return initialValue;
  }
}

export function useSupabaseState<T>(key: string, initialValue: T) {
  // When Supabase is enabled, browser localStorage is only a cache. Never use
  // an old demo/cache snapshot as the initial production source of truth.
  // Local demo mode is the only path that intentionally reads localStorage.
  const [storedValue, setStoredValue] = useState<T>(() => supabase
    ? (Array.isArray(initialValue) ? [] as T : initialValue)
    : readLocalValue(key, initialValue));
  const [hasLoaded, setHasLoaded] = useState(!supabase);
  const valueRef = useRef(storedValue);
  // Supabase writes replace the complete JSON document for a key. Serialise
  // them so a slower request cannot finish after a newer edit and restore an
  // older snapshot (this was especially visible when saving several rounds).
  const writeQueueRef = useRef<Promise<void>>(Promise.resolve());
  const localWriteVersionRef = useRef(0);
  const serverValueRef = useRef<T | undefined>(undefined);
  const serverVersionRef = useRef(0);
  const pendingWritesRef = useRef(0);
  const unconfirmedSaveRef = useRef<{base:T;next:T;version:number;id:string}|null>(null);
  const deferredRealtimeRowRef = useRef<AppStateRow<T> | null>(null);
  // Some older RPCs return a record without its collection version. The next
  // equal-version event must still be allowed to reconcile that optimistic view.
  const unversionedCommitRef = useRef(false);

  const applyServerValue = (row: AppStateRow<T>, restoreRejectedEdit = false) => {
    if (!isCompleteAppStateRow(row, key, initialValue)) {
      console.error(`Incomplete ${key} app_state row was not applied`);
      return;
    }
    if (row.version < serverVersionRef.current) return;
    if (!restoreRejectedEdit && !unversionedCommitRef.current && serverValueRef.current !== undefined
      && row.version === serverVersionRef.current && jsonEqual(row.value, serverValueRef.current)) return;
    unversionedCommitRef.current = false;
    serverValueRef.current = row.value;
    serverVersionRef.current = row.version || 0;
    valueRef.current = row.value;
    setStoredValue(row.value);
  };

  // RPCs have already committed their change. Reflect the returned record in
  // this browser without issuing a second whole-collection write.
  const applyCommittedValue = (value: T | ((currentValue: T) => T)) => {
    unversionedCommitRef.current = true;
    const nextValue = value instanceof Function ? value(valueRef.current) : value;
    valueRef.current = nextValue;
    serverValueRef.current = nextValue;
    setStoredValue(nextValue);
  };

  const queuePersist = (baseValue: T, nextValue: T, localVersion: number, operationId: string) => {
    const client = supabase;
    if (!client) return Promise.resolve();
    pendingWritesRef.current += 1;

    writeQueueRef.current = writeQueueRef.current
      .catch(() => undefined)
      .then(async () => {
        if (Array.isArray(baseValue) && Array.isArray(nextValue)) {
          const records=changedRecords(baseValue,nextValue);
          if(!records.length)return;
          const request={id:operationId,key,records};
          // One logical operation, including transport retry after a lost reply.
          // There is no whole-collection fetch/write loop on this path.
          const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),15_000);
          try{for(let attempt=0;attempt<2;attempt++){
            const call=client.rpc('commit_app_state_records',{request});
            const {data,error}=await call.abortSignal(controller.signal);
            if(error){
              const definitive=/^[0-9A-Z]{5}$/.test(error.code||'');
              if(!definitive&&attempt===0)continue;
              throw Object.assign(new Error(error.message||'The server did not confirm this save.'),{uncertain:!definitive});
            }
            const patch=data?.patches?.find((p:StateRecordPatch)=>p.key===key);
            if(!data?.ok||!patch)throw Object.assign(new Error('Incomplete save confirmation. Keep the form open.'),{uncertain:true});
            unconfirmedSaveRef.current=null;
            if(patch.version>=serverVersionRef.current){
              const contiguous=patch.baseVersion===serverVersionRef.current;
              const value=applyRecordPatch(serverValueRef.current??baseValue,patch);
              if(contiguous){
                if(localWriteVersionRef.current===localVersion)applyServerValue({key,value,version:patch.version});
                else {serverValueRef.current=value;serverVersionRef.current=patch.version;}
              }else {
                // Do not pretend a partial result fills any missed version gap.
                const {data:full,error:refreshError}=await client.from('app_state').select('key,value,version').eq('key',key).maybeSingle<AppStateRow<T>>();
                if(!refreshError&&isCompleteAppStateRow(full,key,initialValue)){
                  if(localWriteVersionRef.current===localVersion)applyServerValue(full);
                  else {serverValueRef.current=full.value;serverVersionRef.current=full.version;}
                }else {
                  // The mutation IS confirmed. Keep its returned records visible,
                  // then let version/realtime recovery refresh the missed state.
                  unversionedCommitRef.current=true;serverValueRef.current=value;
                  if(localWriteVersionRef.current===localVersion){valueRef.current=value;setStoredValue(value);}
                }
              }
            }
            if(Array.isArray(data.versions))window.dispatchEvent(new CustomEvent('vejoy:server-state-versions',{detail:data.versions}));
            return;
          }}finally{clearTimeout(timer);}
          return;
        }
        let lastError: unknown;
        for (let attempt = 0; attempt < 2; attempt += 1) {
          const { data: remoteRow, error: readError } = await client
            .from('app_state')
            .select('key, value, version')
            .eq('key', key)
            .maybeSingle<AppStateRow<T>>();
          if (readError) throw readError;

          if (remoteRow && !isCompleteAppStateRow(remoteRow, key, initialValue)) {
            throw new Error(`Incomplete ${key} app_state read; save was not attempted`);
          }
          const remoteValue = remoteRow?.value ?? serverValueRef.current ?? baseValue;
          const mergedValue = mergePersistedValue(baseValue, nextValue, remoteValue);

          // An older tab can submit an edit that has already been committed.
          // Avoid running all whole-document guards for an unchanged document.
          if (remoteRow && jsonEqual(mergedValue, remoteRow.value)) {
            if (localWriteVersionRef.current === localVersion) applyServerValue(remoteRow);
            else serverValueRef.current = remoteRow.value;
            return;
          }

          if (!remoteRow) {
            const { data: insertedRow, error: insertError } = await client
              .from('app_state')
              .insert({ key, value: mergedValue })
              .select('key, value, version')
              .single<AppStateRow<T>>();
            if (insertError) {
              lastError = insertError;
              if (insertError.code === '23505') continue;
              throw insertError;
            }
            serverValueRef.current = insertedRow.value;
            if (localWriteVersionRef.current === localVersion) applyServerValue(insertedRow);
            return;
          }

          // Compare-and-swap: if another device updates this collection after
          // our read, zero rows match and we retry against its newer snapshot.
          const { data: savedRow, error: saveError } = await client
            .from('app_state')
            .update({ value: mergedValue })
            .eq('key', key)
            .eq('version', remoteRow.version)
            .select('key, value, version')
            .maybeSingle<AppStateRow<T>>();
          if (saveError) throw saveError;
          if (!savedRow) continue;

          serverValueRef.current = savedRow.value;
          if (localWriteVersionRef.current === localVersion) applyServerValue(savedRow);
          return;
        }
        throw lastError || new Error(`Could not save ${key} after concurrent updates`);
      })
      .catch(async (error) => {
        console.error(`Error saving ${key} to Supabase:`, error);
        if(error?.uncertain)unconfirmedSaveRef.current={base:baseValue,next:nextValue,version:localVersion,id:operationId};
        // A rejected write must not leave a false local-only view. Reload the
        // authoritative server copy when this was the most recent edit.
        if (localWriteVersionRef.current !== localVersion) throw error;
        const { data } = await client
          .from('app_state')
          .select('key, value, version')
          .eq('key', key)
          .maybeSingle<AppStateRow<T>>();
        if (data) applyServerValue(data, true);
        throw error;
      })
      .finally(() => {
        pendingWritesRef.current = Math.max(0, pendingWritesRef.current - 1);
        if (pendingWritesRef.current === 0) {
          const deferredRow = deferredRealtimeRowRef.current;
          deferredRealtimeRowRef.current = null;
          if (deferredRow && deferredRow.version > serverVersionRef.current) {
            applyServerValue(deferredRow);
          }
        }
      });
    // Ignored legacy callers do not cause an unhandled rejection; awaited
    // operational forms still receive the original rejecting Promise.
    void writeQueueRef.current.catch(() => undefined);
    return writeQueueRef.current;
  };

  useEffect(() => {
    let cancelled = false;
    const loadVersion = localWriteVersionRef.current;
    const client = supabase;

    const loadValue = async () => {
      if (!client) return;

      const { data, error } = await client
        .from('app_state')
        .select('key, value, version')
        .eq('key', key)
        .maybeSingle<AppStateRow<T>>();

      if (cancelled) return;

      if (error) {
        console.error(`Error loading ${key} from Supabase:`, error);
        return;
      }

      if (data) {
        if (!isCompleteAppStateRow(data, key, initialValue)) {
          console.error(`Incomplete ${key} app_state read; retaining current view`);
          return;
        }
        // Do not let a slow initial read overwrite an edit made while that
        // read was in flight. The edit is already queued for persistence.
        if (localWriteVersionRef.current !== loadVersion) {
          setHasLoaded(true);
          return;
        }
        applyServerValue(data);
        setHasLoaded(true);
        return;
      }

      // Do not seed a missing production key with mock/demo data. The first
      // real user edit will create the row through setValue/queuePersist.
      setHasLoaded(true);
    };

    void loadValue();

    if (!client) return undefined;

    let refreshInFlight = false;
    let refreshRequestedVersion = 0;
    const refreshAfterIncompleteEvent = (version: number) => {
      refreshRequestedVersion = Math.max(refreshRequestedVersion, version);
      if (refreshInFlight) return;
      refreshInFlight = true;
      void (async () => {
        // A second change can arrive while the first full read is in flight.
        // Read again if that response predates the newest notification.
        for (let attempt = 0; attempt < 3 && !cancelled; attempt += 1) {
          const { data, error } = await client.from('app_state')
            .select('key, value, version').eq('key', key).maybeSingle<AppStateRow<T>>();
          if (cancelled) return;
          if (error || !isCompleteAppStateRow(data, key, initialValue)) {
            console.error(`Could not refresh complete ${key} state after a partial realtime event`, error);
            return;
          }
          if (data.version >= refreshRequestedVersion && data.version >= serverVersionRef.current) {
            if (pendingWritesRef.current > 0) {
              if (!deferredRealtimeRowRef.current || data.version > deferredRealtimeRowRef.current.version) {
                deferredRealtimeRowRef.current = data;
              }
            } else {
              applyServerValue(data);
              setHasLoaded(true);
            }
          }
          if (data.version >= refreshRequestedVersion) return;
        }
      })().finally(() => { refreshInFlight = false; });
    };

    const committed = (event: Event) => {
      const row = (event as CustomEvent<unknown>).detail;
      if (!isRecord(row) || row.key !== key || typeof row.version !== 'number' || row.version < serverVersionRef.current) return;
      if (!isCompleteAppStateRow(row, key, initialValue)) {
        refreshAfterIncompleteEvent(row.version);
        return;
      }
      if (!unversionedCommitRef.current && row.version === serverVersionRef.current && jsonEqual(row.value, serverValueRef.current)) return;
      if (pendingWritesRef.current > 0) {
        if (!deferredRealtimeRowRef.current || row.version > deferredRealtimeRowRef.current.version) deferredRealtimeRowRef.current = row;
      } else {
        localWriteVersionRef.current += 1;
        applyServerValue(row);
        setHasLoaded(true);
      }
    };
    window.addEventListener('vejoy:committed-app-state', committed);
    const committedPatch = (event:Event) => {
      const patch=(event as CustomEvent<StateRecordPatch>).detail;
      if(patch?.key!==key||typeof patch.version!=='number'||patch.version<serverVersionRef.current)return;
      if(patch.version===serverVersionRef.current&&!unversionedCommitRef.current)return;
      if(patch.baseVersion!==serverVersionRef.current||pendingWritesRef.current>0){refreshAfterIncompleteEvent(patch.version);return;}
      try{applyServerValue({key,value:applyRecordPatch(serverValueRef.current??initialValue,patch),version:patch.version});setHasLoaded(true);}
      catch(error){console.error('Invalid committed record patch',error);refreshAfterIncompleteEvent(patch.version);}
    };
    window.addEventListener('vejoy:committed-app-patch',committedPatch);

    // Compact responses advertise all committed versions. Recover only a
    // collection this browser missed while offline or during another save.
    const refreshVersions = (event: Event) => {
      const versions = (event as CustomEvent<{key: string; version: number}[]>).detail;
      const advertised = Array.isArray(versions) ? versions.find(row => row.key === key) : undefined;
      if (!advertised || typeof advertised.version !== 'number') return;
      if (advertised.version <= Math.max(serverVersionRef.current, deferredRealtimeRowRef.current?.version || 0)
        && !unversionedCommitRef.current) return;
      refreshAfterIncompleteEvent(advertised.version);
    };
    window.addEventListener('vejoy:server-state-versions', refreshVersions);

    const channel = client
      .channel(`app-state-${key}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'app_state', filter: `key=eq.${key}` },
        (payload) => {
          const row: unknown = payload.new;
          if (!isRecord(row) || row.key !== key || typeof row.version !== 'number' || row.version < serverVersionRef.current) return;
          if (!isCompleteAppStateRow(row, key, initialValue)) {
            if (row.version <= serverVersionRef.current && !unversionedCommitRef.current) return;
            refreshAfterIncompleteEvent(row.version);
            return;
          }
          if (!unversionedCommitRef.current && row.version === serverVersionRef.current && jsonEqual(row.value, serverValueRef.current)) return;
          if (pendingWritesRef.current === 0) {
            applyServerValue(row);
          } else if (!deferredRealtimeRowRef.current || row.version > deferredRealtimeRowRef.current.version) {
            deferredRealtimeRowRef.current = row;
          }
        },
      )
      .subscribe();

    return () => {
      cancelled = true;
      window.removeEventListener('vejoy:committed-app-state', committed);
      window.removeEventListener('vejoy:committed-app-patch',committedPatch);
      window.removeEventListener('vejoy:server-state-versions', refreshVersions);
      void client.removeChannel(channel);
    };
  }, [key]);

  const setValue = (value: T | ((currentValue: T) => T)) => {
    const baseValue = valueRef.current;
    const nextValue = value instanceof Function ? value(baseValue) : value;
    const unknown=unconfirmedSaveRef.current;
    if(unknown){
      const recovery=queuePersist(unknown.base,unknown.next,unknown.version,unknown.id).then(()=>{
        if(!jsonEqual(nextValue,unknown.next))throw Error('The earlier save is now confirmed. Review its recorded entry before submitting another.');
      });
      void recovery.catch(()=>undefined);return recovery;
    }
    if (jsonEqual(baseValue, nextValue)) return Promise.resolve();
    localWriteVersionRef.current += 1;
    const localVersion = localWriteVersionRef.current;
    valueRef.current = nextValue;
    setStoredValue(nextValue);

    // Production reads its authoritative state from Supabase on every load.
    // Serializing each large collection into browser storage during a save or
    // realtime update blocks the main thread without aiding recovery.
    if (!supabase) {
      try {
        window.localStorage.setItem(key, JSON.stringify(nextValue));
      } catch (error) {
        console.error(`Error saving ${key} to localStorage:`, error);
      }
    }

    return queuePersist(baseValue, nextValue, localVersion,uuidv4());
  };

  return [storedValue, setValue, hasLoaded, applyCommittedValue] as const;
}
