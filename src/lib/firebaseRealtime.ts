/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Targeted Low-Latency Firebase Realtime Database & Firestore Listeners.
 *
 * Design Principles:
 * - Push-based real-time subscriptions ONLY — zero polling loops.
 * - Strictly scoped paths (`livePools/{tenantId}/{poolId}`, `liveSeats/{tenantId}/{buildingId}`,
 *   `presence/{tenantId}/{scope}/{uid}`, `userSignals/{tenantId}/{uid}`).
 * - Never broadcasts the entire database to clients.
 * - Never caches mutable allocation state (seats, queue position, active turn, priority, penalties).
 * - Deduplicates rapid identical updates via monotonically increasing `updatedAt` / version guard.
 * - Cleans up listeners deterministically on unmount and uses RTDB `onDisconnect().remove()`
 *   for office-staff collaboration presence.
 */

import {
  ref,
  onValue,
  set,
  onDisconnect,
  remove,
  serverTimestamp,
  type Unsubscribe,
} from 'firebase/database';
import {
  doc,
  onSnapshot,
  query,
  collection,
  where,
  limit,
  orderBy,
  type Unsubscribe as FirestoreUnsubscribe,
} from 'firebase/firestore';
import { getFirebaseServices, handleFirestoreError, OperationType } from './firebaseClient';

export interface LivePoolFeed {
  cycleId: string;
  poolCode: 'GENERAL' | 'MERIT';
  maxTotalAdmissions: number;
  standardCapBeforeRelease: number;
  reservedPriorityPlaces: number;
  admittedStandardCount: number;
  admittedPriorityCount: number;
  totalAdmittedCount: number;
  priorityWindowOpen: boolean;
  activeTurnStudentId: string | null;
  turnExpiresAt: string | null;
  waitingCount: number;
  updatedAt: number;
}

export interface LiveSeatDelta {
  buildingId: string;
  availableCount: number;
  occupiedCount: number;
  updatedAt: number;
}

export interface RealtimeSubscriptionOptions<T> {
  onData: (data: T) => void;
  onError?: (err: Error) => void;
  onConnectionStateChange?: (connected: boolean) => void;
}

/**
 * Drops duplicate and out-of-order realtime events using monotonically increasing
 * `updatedAt` timestamps and optional `version` numbers.
 * Never persists authoritative allocation data to localStorage or sessionStorage.
 */
export function createRealtimeEventDeduper<
  T extends { updatedAt?: number; version?: number; eventId?: string }
>(cb: (data: T) => void): (payload: T) => boolean {
  let lastSeenTs = -1;
  let lastSeenVersion = -1;
  const seenEventIds = new Set<string>();
  const MAX_REMEMBERED_IDS = 128;

  return (payload: T): boolean => {
    if (payload?.eventId) {
      if (seenEventIds.has(payload.eventId)) return false;
      seenEventIds.add(payload.eventId);
      if (seenEventIds.size > MAX_REMEMBERED_IDS) {
        const oldest = seenEventIds.values().next().value;
        if (oldest) seenEventIds.delete(oldest);
      }
    }

    const ts = typeof payload?.updatedAt === 'number' ? payload.updatedAt : -1;
    const version = typeof payload?.version === 'number' ? payload.version : -1;

    if (version >= 0 && lastSeenVersion >= 0) {
      if (version <= lastSeenVersion) return false;
      lastSeenVersion = version;
      if (ts >= 0) lastSeenTs = Math.max(lastSeenTs, ts);
      cb(payload);
      return true;
    }

    if (ts >= 0) {
      if (ts < lastSeenTs) return false;
      if (ts === lastSeenTs && version < 0) return false;
      lastSeenTs = ts;
    }
    if (version >= 0) lastSeenVersion = version;
    cb(payload);
    return true;
  };
}

/**
 * Tracks RTDB connection state via `.info/connected` so UI can display stale-connection
 * warnings and re-fetch authoritative state from `/api/allocation/*` on reconnect.
 */
export function subscribeRealtimeConnectionState(
  onChange: (connected: boolean) => void
): Unsubscribe {
  const services = getFirebaseServices();
  if (!services?.rtdb) {
    onChange(false);
    return () => undefined;
  }
  const connectedRef = ref(services.rtdb, '.info/connected');
  return onValue(connectedRef, (snap) => {
    onChange(snap.val() === true);
  });
}

/**
 * Subscribes to a single pool's live allocation counters & active turn via RTDB push.
 */
export function subscribeLivePool(
  tenantId: string,
  poolId: string,
  opts: RealtimeSubscriptionOptions<LivePoolFeed | null>
): Unsubscribe {
  const services = getFirebaseServices();
  if (!services?.rtdb) {
    return () => undefined;
  }
  const unsubConn = opts.onConnectionStateChange
    ? subscribeRealtimeConnectionState(opts.onConnectionStateChange)
    : null;
  const poolRef = ref(services.rtdb, `livePools/${tenantId}/${poolId}`);
  const emit = createRealtimeEventDeduper<LivePoolFeed>((val) => opts.onData(val));
  const unsubPool = onValue(
    poolRef,
    (snapshot) => {
      if (!snapshot.exists()) {
        opts.onData(null);
        return;
      }
      emit(snapshot.val() as LivePoolFeed);
    },
    (err) => opts.onError?.(err instanceof Error ? err : new Error(String(err)))
  );
  return () => {
    unsubPool();
    unsubConn?.();
  };
}

/**
 * Subscribes to live seat availability summary for a single building via RTDB push.
 */
export function subscribeLiveBuildingSeats(
  tenantId: string,
  buildingId: string,
  opts: RealtimeSubscriptionOptions<LiveSeatDelta | null>
): Unsubscribe {
  const services = getFirebaseServices();
  if (!services?.rtdb) {
    return () => undefined;
  }
  const seatsRef = ref(services.rtdb, `liveSeats/${tenantId}/${buildingId}`);
  const emit = createRealtimeEventDeduper<LiveSeatDelta>((val) => opts.onData(val));
  return onValue(
    seatsRef,
    (snapshot) => {
      if (!snapshot.exists()) {
        opts.onData(null);
        return;
      }
      emit(snapshot.val() as LiveSeatDelta);
    },
    (err) => opts.onError?.(err instanceof Error ? err : new Error(String(err)))
  );
}

/**
 * Subscribes to a student's own unread notifications (bounded query, zero full-collection scan).
 */
export function subscribeStudentNotifications(
  tenantId: string,
  studentId: string,
  onNotifications: (items: Array<Record<string, unknown>>) => void
): FirestoreUnsubscribe {
  const services = getFirebaseServices();
  if (!services) {
    return () => undefined;
  }
  const colPath = `tenants/${tenantId}/notifications`;
  const q = query(
    collection(services.db, colPath),
    where('recipientStudentId', '==', studentId),
    orderBy('createdAt', 'desc'),
    limit(25)
  );
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      onNotifications(items);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, colPath);
    }
  );
}

/**
 * Subscribes to a single waiting room entry owned by the authenticated student.
 */
export function subscribeStudentQueueEntry(
  tenantId: string,
  entryId: string,
  onEntry: (entry: Record<string, unknown> | null) => void
): FirestoreUnsubscribe {
  const services = getFirebaseServices();
  if (!services) {
    return () => undefined;
  }
  const docPath = `tenants/${tenantId}/waitingRoom/${entryId}`;
  return onSnapshot(
    doc(services.db, docPath),
    (snap) => {
      onEntry(snap.exists() ? { id: snap.id, ...snap.data() } : null);
    },
    (error) => {
      handleFirestoreError(error, OperationType.GET, docPath);
    }
  );
}

export function assertSafeRtdbSegment(label: string, value: string): string {
  const cleaned = String(value || '').trim();
  if (!cleaned || !/^[A-Za-z0-9_:-]{1,128}$/.test(cleaned)) {
    throw new Error(`Invalid RTDB path segment for ${label}.`);
  }
  return cleaned;
}

/**
 * Registers ephemeral office-staff editor presence in RTDB with automatic disconnect cleanup.
 * Keeps high-churn heartbeats completely off Firestore's daily write quota.
 */
export async function publishEditorPresence(
  tenantId: string,
  scope: string,
  uid: string,
  displayName: string
): Promise<() => Promise<void>> {
  const services = getFirebaseServices();
  if (!services?.rtdb) {
    return async () => undefined;
  }
  const safeTenantId = assertSafeRtdbSegment('tenantId', tenantId);
  const safeScope = assertSafeRtdbSegment('scope', scope);
  const safeUid = assertSafeRtdbSegment('uid', uid);
  const safeName = String(displayName || '').trim().slice(0, 120) || 'Staff';
  const presenceRef = ref(services.rtdb, `presence/${safeTenantId}/${safeScope}/${safeUid}`);
  const disconnectHandle = onDisconnect(presenceRef);
  await disconnectHandle.remove();
  await set(presenceRef, {
    displayName: safeName,
    updatedAt: serverTimestamp(),
  });
  return async () => {
    await disconnectHandle.cancel().catch(() => undefined);
    await remove(presenceRef);
  };
}
