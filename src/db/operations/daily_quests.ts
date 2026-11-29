import {
  db,
  supabase,
  canUseSupabase,
  canUseDrizzle,
  recordSupabaseSuccess,
  recordSupabaseFailure,
  recordDrizzleSuccess,
  recordDrizzleFailure,
  withTimeout,
  isValidUuid,
} from './shared.js';
import { daily_quest_progress } from '../../data/model/daily_quest.js';
import { awardUserCurrencyAndXp, getProfile, resolveUserUuid } from './user.js';
import { and, eq, gte } from 'drizzle-orm';

export type DailyQuestStatus = 'not_started' | 'in_progress' | 'completed' | 'claimed';

export type DailyQuestEventType = 'lesson' | 'challenge' | 'pvp_duel' | 'custom';

export interface DailyQuestDefinitionRecord {
  id: string;
  emoji: string;
  title: string;
  description: string;
  target: number;
  rewardXp: number;
  rewardCoins: number;
  accentHex: string;
  category: 'math' | 'pvp' | 'science' | 'literature' | 'any_subject';
}

export interface DailyQuestStateItem {
  id: string;
  emoji: string;
  title: string;
  description: string;
  target: number;
  progress: number;
  rewardXp: number;
  rewardCoins: number;
  accentHex: string;
  category: string;
  isCompleted: boolean;
  isClaimed: boolean;
  canClaim: boolean;
  status: DailyQuestStatus;
  claimedAt: string | null;
}

export interface DailyQuestSummary {
  total: number;
  badgeCount: number;
  claimableCount: number;
  completedCount: number;
  claimedCount: number;
}

export interface DailyQuestSnapshot {
  userId: string;
  resetDateKey: string;
  nextResetAtMs: number;
  serverNowMs: number;
  persistence: 'supabase' | 'drizzle' | 'memory';
  quests: DailyQuestStateItem[];
  summary: DailyQuestSummary;
}

export interface DailyQuestProgressResult {
  snapshot: DailyQuestSnapshot;
  incremented: Record<string, number>;
  deduplicated: boolean;
}

export interface DailyQuestClaimResult {
  claimed: boolean;
  alreadyClaimed: boolean;
  notCompleted: boolean;
  invalidQuest: boolean;
  error?: string;
  xpAwarded: number;
  coinsAwarded: number;
  questTitle: string;
  oldLevel?: number;
  newLevel?: number;
  leveledUp?: boolean;
  profile?: any;
  snapshot: DailyQuestSnapshot;
}

export const DAILY_QUEST_DEFINITIONS: readonly DailyQuestDefinitionRecord[] = [
  {
    id: 'knowledge_seeker',
    emoji: '📚',
    title: 'Knowledge Seeker',
    description: 'Complete 3 Mathematics lessons.',
    target: 3,
    rewardXp: 100,
    rewardCoins: 20,
    accentHex: '#F2CA50',
    category: 'math',
  },
  {
    id: 'battle_ready',
    emoji: '⚔️',
    title: 'Battle Ready',
    description: 'Complete 1 PVP Duel.',
    target: 1,
    rewardXp: 150,
    rewardCoins: 30,
    accentHex: '#FB923C',
    category: 'pvp',
  },
  {
    id: 'science_explorer',
    emoji: '🔬',
    title: 'Science Explorer',
    description: 'Complete 2 Physics or Chemistry challenges.',
    target: 2,
    rewardXp: 100,
    rewardCoins: 20,
    accentHex: '#38BDF8',
    category: 'science',
  },
  {
    id: 'literature_master',
    emoji: '📖',
    title: 'Literature Master',
    description: 'Complete 2 English lessons.',
    target: 2,
    rewardXp: 100,
    rewardCoins: 20,
    accentHex: '#C084FC',
    category: 'literature',
  },
  {
    id: 'daily_champion',
    emoji: '🏆',
    title: 'Daily Champion',
    description: 'Complete 5 educational challenges from any subject.',
    target: 5,
    rewardXp: 250,
    rewardCoins: 50,
    accentHex: '#4ADE80',
    category: 'any_subject',
  },
];

const DEFINITIONS_BY_ID = new Map<string, DailyQuestDefinitionRecord>(
  DAILY_QUEST_DEFINITIONS.map((d) => [d.id, d])
);

interface StoredQuestRow {
  progress: number;
  isClaimed: boolean;
  claimedAt: string | null;
  updatedAt: string;
}

// Per-user, per-date in-memory store (`${userId}:${resetDateKey}` -> Map<questId, StoredQuestRow>)
const dailyQuestMemoryStore = new Map<string, Map<string, StoredQuestRow>>();

// Bounded event deduplication sets (`${userId}:${resetDateKey}` -> Set<eventId>)
const processedEventIds = new Map<string, string[]>();
const MAX_EVENTS_PER_DAY = 200;

// Async mutex per user so concurrent progress/claim requests cannot double-claim
const userLocks = new Map<string, Promise<void>>();

// Separate cooldown if daily_quest_progress SQL migration has not yet been applied
let supabaseQuestTableMissingUntil = 0;
let drizzleQuestTableMissingUntil = 0;
const TABLE_MISSING_COOLDOWN_MS = 60_000;

function isTableMissingError(err: any): boolean {
  const code = String(err?.code || '');
  const msg = String(err?.message || '').toLowerCase();
  return (
    code === 'PGRST205' ||
    code === '42P01' ||
    msg.includes('could not find the table') ||
    msg.includes('does not exist')
  );
}

async function withUserLock<T>(userId: string, action: () => Promise<T>): Promise<T> {
  const previous = userLocks.get(userId) || Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = previous.then(() => current);
  userLocks.set(userId, chained);

  await previous;
  try {
    return await action();
  } finally {
    release();
    if (userLocks.get(userId) === chained) {
      userLocks.delete(userId);
    }
  }
}

export interface DateWindowOptions {
  dateKey?: string;
  tzOffsetMinutes?: number;
  nowMs?: number;
}

function formatDateKeyUtc(ms: number): string {
  const dt = new Date(ms);
  const y = dt.getUTCFullYear().toString().padStart(4, '0');
  const m = (dt.getUTCMonth() + 1).toString().padStart(2, '0');
  const d = dt.getUTCDate().toString().padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function resolveDailyDateWindow(opts: DateWindowOptions = {}): {
  resetDateKey: string;
  nextResetAtMs: number;
  serverNowMs: number;
} {
  const nowMs = opts.nowMs ?? Date.now();
  const rawOffset = Number(opts.tzOffsetMinutes);
  const offsetMinutes = Number.isFinite(rawOffset)
    ? Math.max(-840, Math.min(840, Math.trunc(rawOffset)))
    : 0;
  const offsetMs = offsetMinutes * 60_000;

  // Compute local day according to tzOffsetMinutes, defaulting to UTC
  const shiftedNow = nowMs + offsetMs;
  const serverShiftedKey = formatDateKeyUtc(shiftedNow);

  const requestedKey = typeof opts.dateKey === 'string' ? opts.dateKey.trim() : '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(requestedKey)) {
    const parsedUtcMs = Date.parse(`${requestedKey}T00:00:00.000Z`);
    const utcMidnightNow = Date.parse(`${formatDateKeyUtc(nowMs)}T00:00:00.000Z`);
    // Guard against arbitrary future/past date spoofing: accept within +/- 1 calendar day of UTC today
    if (
      Number.isFinite(parsedUtcMs) &&
      Math.abs(parsedUtcMs - utcMidnightNow) <= 86_400_000
    ) {
      const nextResetAtMs = parsedUtcMs + 86_400_000 - offsetMs;
      return {
        resetDateKey: requestedKey,
        nextResetAtMs: nextResetAtMs > nowMs ? nextResetAtMs : nowMs + 60_000,
        serverNowMs: nowMs,
      };
    }
  }

  const dayStartShiftedMs = Date.parse(`${serverShiftedKey}T00:00:00.000Z`);
  const nextResetAtMs = dayStartShiftedMs + 86_400_000 - offsetMs;

  return {
    resetDateKey: serverShiftedKey,
    nextResetAtMs,
    serverNowMs: nowMs,
  };
}

async function normalizeUserId(rawUserId?: string): Promise<string> {
  const cleaned = (rawUserId || '').trim();
  if (!cleaned) return 'demo-user-123';
  if (isValidUuid(cleaned)) return cleaned;
  if (cleaned === 'demo-user-123' || cleaned.startsWith('user-') || cleaned.startsWith('quest_')) {
    return cleaned;
  }
  const resolved = await resolveUserUuid(cleaned).catch(() => null);
  return resolved || cleaned;
}

function getOrInitMemoryDay(userId: string, resetDateKey: string): Map<string, StoredQuestRow> {
  const compositeKey = `${userId}:${resetDateKey}`;
  let dayMap = dailyQuestMemoryStore.get(compositeKey);
  if (!dayMap) {
    dayMap = new Map<string, StoredQuestRow>();
    const nowIso = new Date().toISOString();
    for (const def of DAILY_QUEST_DEFINITIONS) {
      dayMap.set(def.id, {
        progress: 0,
        isClaimed: false,
        claimedAt: null,
        updatedAt: nowIso,
      });
    }
    dailyQuestMemoryStore.set(compositeKey, dayMap);
  }
  return dayMap;
}

function buildSnapshot(
  userId: string,
  resetDateKey: string,
  nextResetAtMs: number,
  serverNowMs: number,
  persistence: 'supabase' | 'drizzle' | 'memory',
  rowMap: Map<string, StoredQuestRow>
): DailyQuestSnapshot {
  const quests: DailyQuestStateItem[] = DAILY_QUEST_DEFINITIONS.map((def) => {
    const raw = rowMap.get(def.id);
    const progress = Math.max(0, Math.min(def.target, Math.trunc(raw?.progress ?? 0)));
    const isCompleted = progress >= def.target;
    const isClaimed = Boolean(raw?.isClaimed) && isCompleted;
    const canClaim = isCompleted && !isClaimed;
    const status: DailyQuestStatus = isClaimed
      ? 'claimed'
      : isCompleted
      ? 'completed'
      : progress > 0
      ? 'in_progress'
      : 'not_started';

    return {
      id: def.id,
      emoji: def.emoji,
      title: def.title,
      description: def.description,
      target: def.target,
      progress,
      rewardXp: def.rewardXp,
      rewardCoins: def.rewardCoins,
      accentHex: def.accentHex,
      category: def.category,
      isCompleted,
      isClaimed,
      canClaim,
      status,
      claimedAt: isClaimed ? raw?.claimedAt || null : null,
    };
  });

  return {
    userId,
    resetDateKey,
    nextResetAtMs,
    serverNowMs,
    persistence,
    quests,
    summary: {
      total: quests.length,
      badgeCount: quests.filter((q) => !q.isClaimed).length,
      claimableCount: quests.filter((q) => q.canClaim).length,
      completedCount: quests.filter((q) => q.isCompleted).length,
      claimedCount: quests.filter((q) => q.isClaimed).length,
    },
  };
}

async function loadQuestRowsFromDbOrMemory(
  userId: string,
  resetDateKey: string
): Promise<{ rowMap: Map<string, StoredQuestRow>; persistence: 'supabase' | 'drizzle' | 'memory' }> {
  const memoryMap = getOrInitMemoryDay(userId, resetDateKey);

  if (isValidUuid(userId)) {
    const nowMs = Date.now();

    if (canUseSupabase() && nowMs >= supabaseQuestTableMissingUntil) {
      try {
        const { data, error } = await withTimeout(
          supabase
            .from('daily_quest_progress')
            .select('quest_id, progress, is_claimed, claimed_at, updated_at')
            .eq('user_id', userId)
            .eq('reset_date_key', resetDateKey),
          2500
        );

        if (!error && Array.isArray(data)) {
          recordSupabaseSuccess();
          for (const row of data) {
            const def = DEFINITIONS_BY_ID.get(row.quest_id);
            if (!def) continue;
            const prev = memoryMap.get(def.id);
            const mergedProgress = Math.min(
              def.target,
              Math.max(prev?.progress ?? 0, Number(row.progress ?? 0))
            );
            const mergedClaimed =
              Boolean(prev?.isClaimed || row.is_claimed) && mergedProgress >= def.target;
            memoryMap.set(def.id, {
              progress: mergedProgress,
              isClaimed: mergedClaimed,
              claimedAt: row.claimed_at || prev?.claimedAt || null,
              updatedAt: row.updated_at || new Date().toISOString(),
            });
          }
          return { rowMap: memoryMap, persistence: 'supabase' };
        }

        if (error) {
          if (isTableMissingError(error)) {
            supabaseQuestTableMissingUntil = Date.now() + TABLE_MISSING_COOLDOWN_MS;
          } else {
            recordSupabaseFailure(error);
          }
        }
      } catch (e: any) {
        if (isTableMissingError(e)) {
          supabaseQuestTableMissingUntil = Date.now() + TABLE_MISSING_COOLDOWN_MS;
        } else {
          recordSupabaseFailure(e);
        }
      }
    }

    if (canUseDrizzle() && nowMs >= drizzleQuestTableMissingUntil) {
      try {
        const rows = await withTimeout(
          db
            .select()
            .from(daily_quest_progress)
            .where(
              and(
                eq(daily_quest_progress.user_id, userId),
                eq(daily_quest_progress.reset_date_key, resetDateKey)
              )
            ),
          2500
        );

        recordDrizzleSuccess();
        for (const row of rows) {
          const def = DEFINITIONS_BY_ID.get(row.quest_id);
          if (!def) continue;
          const prev = memoryMap.get(def.id);
          const mergedProgress = Math.min(
            def.target,
            Math.max(prev?.progress ?? 0, Number(row.progress ?? 0))
          );
          const mergedClaimed =
            Boolean(prev?.isClaimed || row.is_claimed) && mergedProgress >= def.target;
          memoryMap.set(def.id, {
            progress: mergedProgress,
            isClaimed: mergedClaimed,
            claimedAt: row.claimed_at || prev?.claimedAt || null,
            updatedAt: row.updated_at || new Date().toISOString(),
          });
        }
        return { rowMap: memoryMap, persistence: 'drizzle' };
      } catch (e: any) {
        if (isTableMissingError(e)) {
          drizzleQuestTableMissingUntil = Date.now() + TABLE_MISSING_COOLDOWN_MS;
        } else {
          recordDrizzleFailure(e);
        }
      }
    }
  }

  return { rowMap: memoryMap, persistence: 'memory' };
}

async function upsertQuestRowsToDb(
  userId: string,
  resetDateKey: string,
  rowMap: Map<string, StoredQuestRow>,
  questIds: string[]
): Promise<'supabase' | 'drizzle' | 'memory'> {
  if (!isValidUuid(userId) || questIds.length === 0) {
    return 'memory';
  }

  const nowMs = Date.now();
  const payload = questIds
    .filter((id) => DEFINITIONS_BY_ID.has(id))
    .map((id) => {
      const row = rowMap.get(id)!;
      return {
        user_id: userId,
        quest_id: id,
        reset_date_key: resetDateKey,
        progress: row.progress,
        is_claimed: row.isClaimed,
        claimed_at: row.claimedAt,
        updated_at: row.updatedAt,
      };
    });

  if (payload.length === 0) return 'memory';

  if (canUseSupabase() && nowMs >= supabaseQuestTableMissingUntil) {
    try {
      const { error } = await withTimeout(
        supabase
          .from('daily_quest_progress')
          .upsert(payload, { onConflict: 'user_id,quest_id,reset_date_key' }),
        2500
      );
      if (!error) {
        recordSupabaseSuccess();
        return 'supabase';
      }
      if (isTableMissingError(error)) {
        supabaseQuestTableMissingUntil = Date.now() + TABLE_MISSING_COOLDOWN_MS;
      } else {
        recordSupabaseFailure(error);
      }
    } catch (e: any) {
      if (isTableMissingError(e)) {
        supabaseQuestTableMissingUntil = Date.now() + TABLE_MISSING_COOLDOWN_MS;
      } else {
        recordSupabaseFailure(e);
      }
    }
  }

  if (canUseDrizzle() && nowMs >= drizzleQuestTableMissingUntil) {
    try {
      for (const item of payload) {
        await withTimeout(
          db
            .insert(daily_quest_progress)
            .values(item)
            .onConflictDoUpdate({
              target: [
                daily_quest_progress.user_id,
                daily_quest_progress.quest_id,
                daily_quest_progress.reset_date_key,
              ],
              set: {
                progress: item.progress,
                is_claimed: item.is_claimed,
                claimed_at: item.claimed_at,
                updated_at: item.updated_at,
              },
            }),
          2500
        );
      }
      recordDrizzleSuccess();
      return 'drizzle';
    } catch (e: any) {
      if (isTableMissingError(e)) {
        drizzleQuestTableMissingUntil = Date.now() + TABLE_MISSING_COOLDOWN_MS;
      } else {
        recordDrizzleFailure(e);
      }
    }
  }

  return 'memory';
}

export function resolveActivityIncrements(params: {
  eventType?: DailyQuestEventType;
  subject?: string;
  questId?: string;
  amount?: number;
  questIncrements?: Record<string, number>;
}): Record<string, number> {
  const increments: Record<string, number> = {};

  const addIncrement = (id: string, val: number) => {
    const def = DEFINITIONS_BY_ID.get(id);
    if (!def) return;
    const clean = Math.trunc(val);
    if (clean <= 0) return;
    increments[id] = Math.min(def.target, (increments[id] || 0) + clean);
  };

  if (params.questId) {
    addIncrement(params.questId, params.amount ?? 1);
  }

  if (params.questIncrements && typeof params.questIncrements === 'object') {
    for (const [k, v] of Object.entries(params.questIncrements)) {
      addIncrement(k, Number(v));
    }
  }

  const eventType = params.eventType;
  if (eventType === 'pvp_duel') {
    addIncrement('battle_ready', params.amount ?? 1);
  } else if (eventType === 'lesson' || eventType === 'challenge') {
    addIncrement('daily_champion', 1);
    const s = (params.subject || '').trim().toLowerCase();
    if (s.includes('math')) {
      addIncrement('knowledge_seeker', 1);
    } else if (s.includes('phys') || s.includes('chem')) {
      addIncrement('science_explorer', 1);
    } else if (s.includes('english') || s.includes('literat')) {
      addIncrement('literature_master', 1);
    }
  }

  return increments;
}

function hasProcessedEvent(userId: string, resetDateKey: string, eventId?: string): boolean {
  const cleanId = (eventId || '').trim();
  if (!cleanId) return false;
  const key = `${userId}:${resetDateKey}`;
  const list = processedEventIds.get(key) || [];
  return list.includes(cleanId);
}

function markEventProcessed(userId: string, resetDateKey: string, eventId?: string): void {
  const cleanId = (eventId || '').trim();
  if (!cleanId) return;
  const key = `${userId}:${resetDateKey}`;
  const list = processedEventIds.get(key) || [];
  if (!list.includes(cleanId)) {
    list.push(cleanId);
    if (list.length > MAX_EVENTS_PER_DAY) {
      list.shift();
    }
    processedEventIds.set(key, list);
  }
}

export async function getDailyQuestsSnapshot(
  rawUserId?: string,
  dateOpts: DateWindowOptions = {}
): Promise<DailyQuestSnapshot> {
  const userId = await normalizeUserId(rawUserId);
  return withUserLock(userId, async () => {
    const { resetDateKey, nextResetAtMs, serverNowMs } = resolveDailyDateWindow(dateOpts);
    const { rowMap, persistence } = await loadQuestRowsFromDbOrMemory(userId, resetDateKey);
    return buildSnapshot(userId, resetDateKey, nextResetAtMs, serverNowMs, persistence, rowMap);
  });
}

export async function recordDailyQuestProgress(params: {
  userId?: string;
  eventType?: DailyQuestEventType;
  subject?: string;
  questId?: string;
  amount?: number;
  questIncrements?: Record<string, number>;
  eventId?: string;
  dateKey?: string;
  tzOffsetMinutes?: number;
  nowMs?: number;
}): Promise<DailyQuestProgressResult> {
  const userId = await normalizeUserId(params.userId);
  return withUserLock(userId, async () => {
    const { resetDateKey, nextResetAtMs, serverNowMs } = resolveDailyDateWindow({
      dateKey: params.dateKey,
      tzOffsetMinutes: params.tzOffsetMinutes,
      nowMs: params.nowMs,
    });

    const { rowMap, persistence } = await loadQuestRowsFromDbOrMemory(userId, resetDateKey);

    if (hasProcessedEvent(userId, resetDateKey, params.eventId)) {
      return {
        snapshot: buildSnapshot(userId, resetDateKey, nextResetAtMs, serverNowMs, persistence, rowMap),
        incremented: {},
        deduplicated: true,
      };
    }

    const plannedIncrements = resolveActivityIncrements(params);
    const appliedIncrements: Record<string, number> = {};
    const changedQuestIds: string[] = [];
    const nowIso = new Date().toISOString();

    for (const [questId, delta] of Object.entries(plannedIncrements)) {
      const def = DEFINITIONS_BY_ID.get(questId);
      if (!def || delta <= 0) continue;

      const cur = rowMap.get(questId) || {
        progress: 0,
        isClaimed: false,
        claimedAt: null,
        updatedAt: nowIso,
      };
      const nextProgress = Math.min(def.target, cur.progress + delta);
      if (nextProgress !== cur.progress) {
        rowMap.set(questId, {
          progress: nextProgress,
          isClaimed: cur.isClaimed,
          claimedAt: cur.claimedAt,
          updatedAt: nowIso,
        });
        appliedIncrements[questId] = nextProgress - cur.progress;
        changedQuestIds.push(questId);
      }
    }

    markEventProcessed(userId, resetDateKey, params.eventId);

    const savedPersistence =
      changedQuestIds.length > 0
        ? await upsertQuestRowsToDb(userId, resetDateKey, rowMap, changedQuestIds)
        : persistence;

    return {
      snapshot: buildSnapshot(userId, resetDateKey, nextResetAtMs, serverNowMs, savedPersistence, rowMap),
      incremented: appliedIncrements,
      deduplicated: false,
    };
  });
}

export async function syncDailyQuestsState(params: {
  userId?: string;
  resetDateKey?: string;
  tzOffsetMinutes?: number;
  nowMs?: number;
  progress?: Record<string, number>;
  claimed?: string[];
}): Promise<DailyQuestSnapshot> {
  const userId = await normalizeUserId(params.userId);
  return withUserLock(userId, async () => {
    const { resetDateKey, nextResetAtMs, serverNowMs } = resolveDailyDateWindow({
      dateKey: params.resetDateKey,
      tzOffsetMinutes: params.tzOffsetMinutes,
      nowMs: params.nowMs,
    });

    const { rowMap, persistence } = await loadQuestRowsFromDbOrMemory(userId, resetDateKey);
    const incomingProgress = params.progress || {};
    const incomingClaimed = new Set(Array.isArray(params.claimed) ? params.claimed : []);
    const changedIds: string[] = [];
    const nowIso = new Date().toISOString();

    for (const def of DAILY_QUEST_DEFINITIONS) {
      const cur = rowMap.get(def.id) || {
        progress: 0,
        isClaimed: false,
        claimedAt: null,
        updatedAt: nowIso,
      };
      const clientProg = Math.max(0, Math.min(def.target, Math.trunc(Number(incomingProgress[def.id] ?? 0))));
      const mergedProg = Math.max(cur.progress, clientProg);
      const mergedClaimed =
        (cur.isClaimed || (incomingClaimed.has(def.id) && mergedProg >= def.target)) &&
        mergedProg >= def.target;

      if (mergedProg !== cur.progress || mergedClaimed !== cur.isClaimed) {
        rowMap.set(def.id, {
          progress: mergedProg,
          isClaimed: mergedClaimed,
          claimedAt: mergedClaimed ? cur.claimedAt || nowIso : null,
          updatedAt: nowIso,
        });
        changedIds.push(def.id);
      }
    }

    const savedPersistence =
      changedIds.length > 0
        ? await upsertQuestRowsToDb(userId, resetDateKey, rowMap, changedIds)
        : persistence;

    return buildSnapshot(userId, resetDateKey, nextResetAtMs, serverNowMs, savedPersistence, rowMap);
  });
}

export async function claimDailyQuestReward(params: {
  userId?: string;
  questId: string;
  dateKey?: string;
  tzOffsetMinutes?: number;
  nowMs?: number;
}): Promise<DailyQuestClaimResult> {
  const cleanQuestId = (params.questId || '').trim();
  const def = DEFINITIONS_BY_ID.get(cleanQuestId);
  const userId = await normalizeUserId(params.userId);

  return withUserLock(userId, async () => {
    const { resetDateKey, nextResetAtMs, serverNowMs } = resolveDailyDateWindow({
      dateKey: params.dateKey,
      tzOffsetMinutes: params.tzOffsetMinutes,
      nowMs: params.nowMs,
    });

    const { rowMap, persistence } = await loadQuestRowsFromDbOrMemory(userId, resetDateKey);

    if (!def) {
      const snapshot = buildSnapshot(userId, resetDateKey, nextResetAtMs, serverNowMs, persistence, rowMap);
      return {
        claimed: false,
        alreadyClaimed: false,
        notCompleted: false,
        invalidQuest: true,
        error: `Unknown quest ID: ${cleanQuestId}`,
        xpAwarded: 0,
        coinsAwarded: 0,
        questTitle: '',
        snapshot,
      };
    }

    const cur = rowMap.get(def.id) || {
      progress: 0,
      isClaimed: false,
      claimedAt: null,
      updatedAt: new Date().toISOString(),
    };

    if (cur.isClaimed) {
      const snapshot = buildSnapshot(userId, resetDateKey, nextResetAtMs, serverNowMs, persistence, rowMap);
      return {
        claimed: false,
        alreadyClaimed: true,
        notCompleted: false,
        invalidQuest: false,
        error: 'Quest reward already claimed for today.',
        xpAwarded: 0,
        coinsAwarded: 0,
        questTitle: def.title,
        snapshot,
      };
    }

    if (cur.progress < def.target) {
      const snapshot = buildSnapshot(userId, resetDateKey, nextResetAtMs, serverNowMs, persistence, rowMap);
      return {
        claimed: false,
        alreadyClaimed: false,
        notCompleted: true,
        invalidQuest: false,
        error: `Quest progress is ${cur.progress}/${def.target}. Complete it before claiming.`,
        xpAwarded: 0,
        coinsAwarded: 0,
        questTitle: def.title,
        snapshot,
      };
    }

    const nowIso = new Date().toISOString();
    const nowMs = Date.now();
    let dbClaimPersistence: 'supabase' | 'drizzle' | 'memory' = persistence;

    // Atomic conditional DB claim when UUID user + table exists
    if (isValidUuid(userId)) {
      if (canUseSupabase() && nowMs >= supabaseQuestTableMissingUntil) {
        try {
          // Ensure row exists in DB before compare-and-set claim
          await withTimeout(
            supabase.from('daily_quest_progress').upsert(
              {
                user_id: userId,
                quest_id: def.id,
                reset_date_key: resetDateKey,
                progress: cur.progress,
                is_claimed: false,
                updated_at: nowIso,
              },
              { onConflict: 'user_id,quest_id,reset_date_key', ignoreDuplicates: true }
            ),
            2500
          );

          const { data, error } = await withTimeout(
            supabase
              .from('daily_quest_progress')
              .update({
                is_claimed: true,
                claimed_at: nowIso,
                updated_at: nowIso,
              })
              .eq('user_id', userId)
              .eq('quest_id', def.id)
              .eq('reset_date_key', resetDateKey)
              .eq('is_claimed', false)
              .gte('progress', def.target)
              .select(),
            2500
          );

          if (!error) {
            recordSupabaseSuccess();
            if (!data || data.length === 0) {
              // Concurrent claim already won in DB -> refresh & block duplicate payout!
              const fresh = await loadQuestRowsFromDbOrMemory(userId, resetDateKey);
              const snapshot = buildSnapshot(
                userId,
                resetDateKey,
                nextResetAtMs,
                serverNowMs,
                fresh.persistence,
                fresh.rowMap
              );
              return {
                claimed: false,
                alreadyClaimed: true,
                notCompleted: false,
                invalidQuest: false,
                error: 'Quest reward already claimed for today.',
                xpAwarded: 0,
                coinsAwarded: 0,
                questTitle: def.title,
                snapshot,
              };
            }
            dbClaimPersistence = 'supabase';
          } else if (isTableMissingError(error)) {
            supabaseQuestTableMissingUntil = Date.now() + TABLE_MISSING_COOLDOWN_MS;
          } else {
            recordSupabaseFailure(error);
          }
        } catch (e: any) {
          if (isTableMissingError(e)) {
            supabaseQuestTableMissingUntil = Date.now() + TABLE_MISSING_COOLDOWN_MS;
          } else {
            recordSupabaseFailure(e);
          }
        }
      } else if (canUseDrizzle() && nowMs >= drizzleQuestTableMissingUntil) {
        try {
          await withTimeout(
            db
              .insert(daily_quest_progress)
              .values({
                user_id: userId,
                quest_id: def.id,
                reset_date_key: resetDateKey,
                progress: cur.progress,
                is_claimed: false,
                updated_at: nowIso,
              })
              .onConflictDoNothing(),
            2500
          );

          const updatedRows = await withTimeout(
            db
              .update(daily_quest_progress)
              .set({
                is_claimed: true,
                claimed_at: nowIso,
                updated_at: nowIso,
              })
              .where(
                and(
                  eq(daily_quest_progress.user_id, userId),
                  eq(daily_quest_progress.quest_id, def.id),
                  eq(daily_quest_progress.reset_date_key, resetDateKey),
                  eq(daily_quest_progress.is_claimed, false),
                  gte(daily_quest_progress.progress, def.target)
                )
              )
              .returning(),
            2500
          );

          recordDrizzleSuccess();
          if (!updatedRows || updatedRows.length === 0) {
            const fresh = await loadQuestRowsFromDbOrMemory(userId, resetDateKey);
            const snapshot = buildSnapshot(
              userId,
              resetDateKey,
              nextResetAtMs,
              serverNowMs,
              fresh.persistence,
              fresh.rowMap
            );
            return {
              claimed: false,
              alreadyClaimed: true,
              notCompleted: false,
              invalidQuest: false,
              error: 'Quest reward already claimed for today.',
              xpAwarded: 0,
              coinsAwarded: 0,
              questTitle: def.title,
              snapshot,
            };
          }
          dbClaimPersistence = 'drizzle';
        } catch (e: any) {
          if (isTableMissingError(e)) {
            drizzleQuestTableMissingUntil = Date.now() + TABLE_MISSING_COOLDOWN_MS;
          } else {
            recordDrizzleFailure(e);
          }
        }
      }
    }

    // Mark claimed in memory and award authoritative XP + Coins to player profile
    rowMap.set(def.id, {
      progress: cur.progress,
      isClaimed: true,
      claimedAt: nowIso,
      updatedAt: nowIso,
    });

    const awardResult = await awardUserCurrencyAndXp(userId, {
      xpDelta: def.rewardXp,
      coinsDelta: def.rewardCoins,
    });

    const finalSnapshot = buildSnapshot(
      userId,
      resetDateKey,
      nextResetAtMs,
      serverNowMs,
      dbClaimPersistence,
      rowMap
    );

    return {
      claimed: true,
      alreadyClaimed: false,
      notCompleted: false,
      invalidQuest: false,
      xpAwarded: def.rewardXp,
      coinsAwarded: def.rewardCoins,
      questTitle: def.title,
      oldLevel: awardResult.oldLevel,
      newLevel: awardResult.newLevel,
      leveledUp: awardResult.leveledUp,
      profile: awardResult.newProfile || (await getProfile(userId)),
      snapshot: finalSnapshot,
    };
  });
}

export function clearDailyQuestMemoryForTesting(): void {
  dailyQuestMemoryStore.clear();
  processedEventIds.clear();
}
