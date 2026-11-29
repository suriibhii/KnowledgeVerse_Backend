import crypto from 'crypto';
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
    computeLevel,
} from './shared.js';
import { getProfile } from './user.js';
import { normalizeBoard, normalizeGrade, normalizeGradeKey } from './class.js';
import { user } from '../../data/model/user.js';
import { duel as duelTable } from '../../data/model/pvp.js';
import { desc, eq, like } from 'drizzle-orm';

export const ROYALE_WORLD_WIDTH = 4800;
export const ROYALE_WORLD_HEIGHT = 3600;
export const ROYALE_PROXIMITY_RADIUS_PX = 150; // 15.0 meters (10 px = 1 m)
export const ROYALE_DEFAULT_DURATION_SEC = 180;
export const ROYALE_LOBBY_COUNTDOWN_MS = 10_000;
export const ROYALE_MAX_PLAYERS = 5;
export const ROYALE_TARGET_LOOT_COUNT = 44;
export const ROYALE_DUEL_ROUND_TIMEOUT_MS = 10_000;
export const ROYALE_DUEL_GRACE_MS = 4_000;

export interface RoyaleCharacterSpec {
    index: number;
    id: string;
    name: string;
    role: string;
    colorHex: string;
}

export const ROYALE_CHARACTERS: RoyaleCharacterSpec[] = [
    { index: 0, id: 'crimson_knight', name: 'Ignis Knight', role: 'Crimson Blade', colorHex: '#F2CA50' },
    { index: 1, id: 'azure_sorceress', name: 'Lyra Frost', role: 'Frost Sorceress', colorHex: '#38BDF8' },
    { index: 2, id: 'shadow_arcanist', name: 'Vaelen Arcanum', role: 'Arcane Weaver', colorHex: '#C084FC' },
    { index: 3, id: 'woodland_ranger', name: 'Sylva Moss', role: 'Emerald Ranger', colorHex: '#4ADE80' },
    { index: 4, id: 'iron_sentinel', name: 'Garrick Aegis', role: 'Iron Sentinel', colorHex: '#FB923C' },
];

export interface RoyaleSpawnSpec {
    index: number;
    name: string;
    x: number;
    y: number;
}

export const ROYALE_SPAWNS: RoyaleSpawnSpec[] = [
    { index: 0, name: 'Highland Keep', x: 720, y: 1020 },
    { index: 1, name: 'Suncrest Gate', x: 2400, y: 440 },
    { index: 2, name: 'Starlight Bastion', x: 4160, y: 760 },
    { index: 3, name: 'Alchemy Harbor', x: 3360, y: 3160 },
    { index: 4, name: 'Emerald Sanctum', x: 680, y: 2960 },
];

const CENTER_ISLAND = { x: 2400, y: 1800, islandR: 280, lakeR: 420 };
const NW_RIVER = [
    { x: 200, y: 180 },
    { x: 780, y: 560 },
    { x: 1180, y: 740 },
    { x: 1180, y: 1080 },
    { x: 1680, y: 1400 },
    { x: 2060, y: 1620 },
];
const SE_RIVER = [
    { x: 2740, y: 1980 },
    { x: 3120, y: 2200 },
    { x: 3620, y: 2520 },
    { x: 3620, y: 2860 },
    { x: 4020, y: 3040 },
    { x: 4600, y: 3420 },
];
const RIVER_HALF_WIDTH = 82;

const BRIDGES = [
    { left: 1040, top: 865, right: 1320, bottom: 955 }, // nw_bridge
    { left: 3480, top: 2645, right: 3760, bottom: 2735 }, // se_bridge
    { left: 1930, top: 1755, right: 2170, bottom: 1845 }, // col_west
    { left: 2630, top: 1755, right: 2870, bottom: 1845 }, // col_east
    { left: 2355, top: 1330, right: 2445, bottom: 1570 }, // col_north
    { left: 2355, top: 2030, right: 2445, bottom: 2270 }, // col_south
];

// Road network for smart bot navigation across bridges
const ROAD_NODES: Record<string, { x: number; y: number }> = {
    nw_keep: { x: 720, y: 1020 },
    nw_bridge_w: { x: 1010, y: 910 },
    nw_bridge_e: { x: 1350, y: 910 },
    north_gate: { x: 2400, y: 440 },
    ne_bastion: { x: 4160, y: 760 },
    east_plaza: { x: 4120, y: 1800 },
    col_n_outer: { x: 2400, y: 1300 },
    col_w_outer: { x: 1900, y: 1800 },
    col_e_outer: { x: 2900, y: 1800 },
    col_s_outer: { x: 2400, y: 2300 },
    center: { x: 2400, y: 1800 },
    sw_sanctum: { x: 680, y: 2960 },
    sw_mid: { x: 1360, y: 2240 },
    se_harbor: { x: 3360, y: 3160 },
    se_bridge_w: { x: 3450, y: 2690 },
    se_bridge_e: { x: 3790, y: 2690 },
    se_east: { x: 4220, y: 2480 },
};

const ROAD_EDGES: Array<[string, string]> = [
    ['nw_keep', 'nw_bridge_w'],
    ['nw_bridge_w', 'nw_bridge_e'],
    ['nw_bridge_e', 'north_gate'],
    ['north_gate', 'ne_bastion'],
    ['ne_bastion', 'east_plaza'],
    ['east_plaza', 'se_east'],
    ['se_east', 'se_bridge_e'],
    ['se_bridge_e', 'se_bridge_w'],
    ['se_bridge_w', 'se_harbor'],
    ['se_harbor', 'sw_sanctum'],
    ['sw_sanctum', 'sw_mid'],
    ['sw_mid', 'nw_keep'],
    ['sw_mid', 'col_w_outer'],
    ['nw_keep', 'col_w_outer'],
    ['north_gate', 'col_n_outer'],
    ['nw_bridge_e', 'col_n_outer'],
    ['col_n_outer', 'center'],
    ['col_w_outer', 'center'],
    ['col_e_outer', 'center'],
    ['col_s_outer', 'center'],
    ['east_plaza', 'col_e_outer'],
    ['se_bridge_w', 'col_s_outer'],
    ['sw_mid', 'col_s_outer'],
];

const ADJACENCY = new Map<string, string[]>();
for (const [a, b] of ROAD_EDGES) {
    if (!ADJACENCY.has(a)) ADJACENCY.set(a, []);
    if (!ADJACENCY.has(b)) ADJACENCY.set(b, []);
    ADJACENCY.get(a)!.push(b);
    ADJACENCY.get(b)!.push(a);
}

function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    if (lenSq <= 0.0001) return Math.hypot(px - ax, py - ay);
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
    return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}

export function isRoyalePointInWater(x: number, y: number): boolean {
    for (const b of BRIDGES) {
        if (x >= b.left && x <= b.right && y >= b.top && y <= b.bottom) return false;
    }
    const distCenter = Math.hypot(x - CENTER_ISLAND.x, y - CENTER_ISLAND.y);
    if (distCenter <= CENTER_ISLAND.islandR) return false;
    if (distCenter < CENTER_ISLAND.lakeR) return true;

    for (const poly of [NW_RIVER, SE_RIVER]) {
        for (let i = 0; i < poly.length - 1; i++) {
            if (distToSegment(x, y, poly[i].x, poly[i].y, poly[i + 1].x, poly[i + 1].y) < RIVER_HALF_WIDTH) {
                return true;
            }
        }
    }
    return false;
}

export function isRoyaleWalkable(x: number, y: number, radius = 22): boolean {
    if (x < 90 || x > ROYALE_WORLD_WIDTH - 90 || y < 90 || y > ROYALE_WORLD_HEIGHT - 90) return false;
    if (isRoyalePointInWater(x, y)) return false;
    if (radius <= 0) return true;
    const dirs = [
        [1, 0], [-1, 0], [0, 1], [0, -1],
        [0.707, 0.707], [0.707, -0.707], [-0.707, 0.707], [-0.707, -0.707],
    ];
    for (const [dx, dy] of dirs) {
        if (isRoyalePointInWater(x + dx * radius, y + dy * radius)) return false;
    }
    return true;
}

// Curated spread-out walkable coordinates across the 4800 x 3600 map for random loot spawning
const RAW_LOOT_ANCHORS: Array<[number, number]> = [
    // NW Highlands & Forests
    [420, 620], [540, 1340], [380, 1680], [820, 1460], [920, 740], [1020, 1280],
    [1360, 560], [1560, 920], [1820, 760], [1980, 520], [1640, 1140], [1340, 1520],
    // North Crown & Starlight Woods
    [2140, 640], [2400, 760], [2680, 640], [2960, 480], [3260, 620], [3580, 520],
    [3920, 580], [3120, 980], [3480, 920], [3840, 1120], [4340, 1140], [4040, 1380],
    // West & SW Emerald Sanctum
    [460, 2060], [740, 2040], [1060, 1860], [1480, 1820], [1220, 2180], [920, 2420],
    [480, 2560], [860, 2720], [1160, 2940], [1480, 2760], [1680, 2380], [1860, 2080],
    [1920, 2780], [1540, 3140], [1060, 3240], [2180, 3160],
    // Central Coliseum & Bridges
    [2400, 1660], [2280, 1800], [2520, 1800], [2400, 1940],
    [1860, 1800], [2940, 1800], [2400, 1260], [2400, 2340],
    [2060, 1160], [2740, 1160], [2020, 2440], [2780, 2440],
    // East & SE Alchemy Plains
    [3280, 1420], [3620, 1540], [3980, 1780], [4380, 1680], [4340, 2140], [3940, 2120],
    [3440, 1960], [3140, 1840], [3220, 2560], [2980, 2860], [2680, 3060], [3060, 3220],
    [3640, 3180], [3980, 2720], [4380, 2740], [4460, 2980], [3840, 2420],
    // Mid-jungle clearings
    [1460, 420], [2820, 1480], [1760, 1120], [2640, 2720], [1080, 1680], [3520, 1220],
];

const VALIDATED_LOOT_ANCHORS = RAW_LOOT_ANCHORS.filter(([x, y]) => isRoyaleWalkable(x, y, 28));

export type RoyaleLootType =
    | 'coin'
    | 'gold_bag'
    | 'xp_gem'
    | 'arcane_crystal'
    | 'treasure_chest'
    | 'speed_potion'
    | 'shield_ward';

export interface RoyaleLootItem {
    id: string;
    type: RoyaleLootType;
    x: number;
    y: number;
    coins: number;
    xp: number;
    scoreValue: number;
    buffType?: 'speed' | 'shield';
    collectedBy?: string | null;
    spawnedAt: number;
}

export interface RoyalePlayer {
    id: string;
    name: string;
    characterIndex: number;
    characterId: string;
    characterName: string;
    colorHex: string;
    spawnIndex: number;
    spawnName: string;
    isBot: boolean;
    x: number;
    y: number;
    vx: number;
    vy: number;
    coins: number;
    xp: number;
    score: number;
    eliminations: number;
    isEliminated: boolean;
    eliminatedAt: number | null;
    eliminatedBy: string | null;
    inDuel: boolean;
    activeDuelId: string | null;
    speedBoostUntil: number;
    shieldCharges: number;
    graceUntil: number;
    lastSeenAt: number;
    botTargetLootId?: string | null;
    botWaypoint?: { x: number; y: number } | null;
    botPath?: Array<{ x: number; y: number }>;
}

export interface RoyaleDuel {
    id: string;
    matchId: string;
    subject: string;
    challengerId: string;
    targetId: string;
    hp: Record<string, number>;
    maxHp: Record<string, number>;
    scores: Record<string, number>;
    totalTimeMs: Record<string, number>;
    questions: any[];
    currentRound: number;
    roundStartedAt: number;
    roundAnswers: Record<number, Record<string, { selectedIndex: number; timeTakenMs: number }>>;
    roundResults: Record<number, any>;
    status: 'in_progress' | 'completed';
    isDraw: boolean;
    winnerId: string | null;
    loserId: string | null;
    createdAt: number;
}

export interface RoyaleMatch {
    id: string;
    roomCode: string | null;
    hostId: string;
    subject: string;
    grade: string;
    gradeKey: string;
    curriculum: string;
    durationSec: number;
    status: 'waiting' | 'active' | 'completed';
    characterOrder: number[];
    spawnOrder: number[];
    players: Map<string, RoyalePlayer>;
    loot: Map<string, RoyaleLootItem>;
    duels: Map<string, RoyaleDuel>;
    lobbyAutoStartAt: number | null;
    startedAt: number | null;
    endsAt: number | null;
    createdAt: number;
    lastTickAt: number;
    updatedAt: number;
    finishReason: string | null;
    winnerId: string | null;
    rewardsApplied: boolean;
    rewardsByPlayer: Record<string, any>;
    updatedProfiles: Record<string, any>;
    simulationInFlight: Promise<void> | null;
    preloadedQuestionPool?: any[];
    questionWarmupPromise?: Promise<void> | null;
    lastPersistedAt?: number;
}

export type QuestionProviderFn = (subject: string, grade?: string, curriculum?: string) => Promise<any[]>;

const royaleMatches = new Map<string, RoyaleMatch>();
const royaleRooms = new Map<string, string>(); // roomCode -> matchId

const ROYALE_SUBJECT_PREFIX = '__ROYALE__:';

function toDbMatchUuid(matchId: string): string | null {
    const stripped = matchId.replace(/^royale-/, '');
    return isValidUuid(stripped) ? stripped : null;
}

function resolveDbOwnerUuid(match: RoyaleMatch): string | null {
    if (isValidUuid(match.hostId)) return match.hostId;
    for (const p of match.players.values()) {
        if (!p.isBot && isValidUuid(p.id)) return p.id;
    }
    return null;
}

function makeRoyaleDbSubject(match: RoyaleMatch): string {
    return `${ROYALE_SUBJECT_PREFIX}${match.roomCode || 'QUICK'}:${match.gradeKey}`;
}

function serializeMatchSnapshot(match: RoyaleMatch): any {
    return {
        __royaleVersion: 1,
        id: match.id,
        roomCode: match.roomCode,
        hostId: match.hostId,
        subject: match.subject,
        grade: match.grade,
        gradeKey: match.gradeKey,
        curriculum: match.curriculum,
        durationSec: match.durationSec,
        status: match.status,
        characterOrder: match.characterOrder,
        spawnOrder: match.spawnOrder,
        players: Array.from(match.players.values()),
        loot: Array.from(match.loot.values()),
        duels: Array.from(match.duels.values()),
        lobbyAutoStartAt: match.lobbyAutoStartAt,
        startedAt: match.startedAt,
        endsAt: match.endsAt,
        createdAt: match.createdAt,
        lastTickAt: match.lastTickAt,
        updatedAt: match.updatedAt,
        finishReason: match.finishReason,
        winnerId: match.winnerId,
        rewardsApplied: match.rewardsApplied,
        rewardsByPlayer: match.rewardsByPlayer,
        updatedProfiles: match.updatedProfiles,
    };
}

function deserializeMatchSnapshot(raw: any): RoyaleMatch | null {
    if (!raw || typeof raw !== 'object' || raw.__royaleVersion !== 1 || typeof raw.id !== 'string') {
        return null;
    }
    const players = new Map<string, RoyalePlayer>();
    for (const p of Array.isArray(raw.players) ? raw.players : []) {
        if (p && typeof p.id === 'string') {
            players.set(p.id, { ...p });
        }
    }
    const loot = new Map<string, RoyaleLootItem>();
    for (const l of Array.isArray(raw.loot) ? raw.loot : []) {
        if (l && typeof l.id === 'string') {
            loot.set(l.id, { ...l });
        }
    }
    const duels = new Map<string, RoyaleDuel>();
    for (const d of Array.isArray(raw.duels) ? raw.duels : []) {
        if (d && typeof d.id === 'string') {
            duels.set(d.id, { ...d });
        }
    }
    return {
        id: raw.id,
        roomCode: raw.roomCode ?? null,
        hostId: raw.hostId || '',
        subject: raw.subject || 'Omni-Duel',
        grade: raw.grade || 'Class 10',
        gradeKey: raw.gradeKey || normalizeGradeKey(raw.grade),
        curriculum: raw.curriculum || 'CBSE',
        durationSec: Number(raw.durationSec) || ROYALE_DEFAULT_DURATION_SEC,
        status: raw.status || 'waiting',
        characterOrder: Array.isArray(raw.characterOrder) ? raw.characterOrder : [0, 1, 2, 3, 4],
        spawnOrder: Array.isArray(raw.spawnOrder) ? raw.spawnOrder : [0, 1, 2, 3, 4],
        players,
        loot,
        duels,
        lobbyAutoStartAt: typeof raw.lobbyAutoStartAt === 'number' ? raw.lobbyAutoStartAt : null,
        startedAt: typeof raw.startedAt === 'number' ? raw.startedAt : null,
        endsAt: typeof raw.endsAt === 'number' ? raw.endsAt : null,
        createdAt: Number(raw.createdAt) || Date.now(),
        lastTickAt: Number(raw.lastTickAt) || Date.now(),
        updatedAt: Number(raw.updatedAt) || Date.now(),
        finishReason: raw.finishReason ?? null,
        winnerId: raw.winnerId ?? null,
        rewardsApplied: Boolean(raw.rewardsApplied),
        rewardsByPlayer: raw.rewardsByPlayer || {},
        updatedProfiles: raw.updatedProfiles || {},
        simulationInFlight: null,
    };
}

function mergeMatchSnapshots(local: RoyaleMatch, remote: RoyaleMatch, preserveActorId?: string): RoyaleMatch {
    const rankStatus = (s: RoyaleMatch['status']) => (s === 'completed' ? 2 : s === 'active' ? 1 : 0);
    const base = rankStatus(remote.status) > rankStatus(local.status) || remote.updatedAt > local.updatedAt
        ? remote
        : local;
    const other = base === remote ? local : remote;

    for (const [pId, op] of other.players.entries()) {
        const bp = base.players.get(pId);
        if (!bp) {
            // Only add missing non-bot or missing bot if base is still waiting/starting
            if (base.players.size < ROYALE_MAX_PLAYERS) {
                base.players.set(pId, { ...op });
            }
            continue;
        }
        if (pId === preserveActorId && base !== local) {
            const lp = local.players.get(pId);
            if (lp && !bp.isEliminated && !bp.inDuel) {
                bp.x = lp.x;
                bp.y = lp.y;
                bp.vx = lp.vx;
                bp.vy = lp.vy;
                bp.lastSeenAt = Math.max(bp.lastSeenAt, lp.lastSeenAt);
            }
        } else if (!op.isBot && op.lastSeenAt > bp.lastSeenAt && !bp.isEliminated && !bp.inDuel) {
            bp.x = op.x;
            bp.y = op.y;
            bp.vx = op.vx;
            bp.vy = op.vy;
            bp.lastSeenAt = op.lastSeenAt;
        }
        if (op.isEliminated && !bp.isEliminated) {
            bp.isEliminated = true;
            bp.eliminatedAt = op.eliminatedAt;
            bp.eliminatedBy = op.eliminatedBy;
        }
    }

    for (const [lId, ol] of other.loot.entries()) {
        const bl = base.loot.get(lId);
        if (bl && ol.collectedBy && !bl.collectedBy) {
            bl.collectedBy = ol.collectedBy;
        }
    }

    if (other.lobbyAutoStartAt && (!base.lobbyAutoStartAt || other.lobbyAutoStartAt > base.lobbyAutoStartAt)) {
        base.lobbyAutoStartAt = other.lobbyAutoStartAt;
    }
    return base;
}

async function persistRoyaleMatchSnapshot(match: RoyaleMatch, immediate = true): Promise<void> {
    const now = Date.now();
    match.updatedAt = now;
    royaleMatches.set(match.id, match);
    if (match.roomCode) royaleRooms.set(match.roomCode, match.id);

    const dbUuid = toDbMatchUuid(match.id);
    const ownerUuid = resolveDbOwnerUuid(match);
    if (!dbUuid || !ownerUuid) return;

    if (!immediate && match.lastPersistedAt && now - match.lastPersistedAt < 2500) {
        return;
    }
    match.lastPersistedAt = now;

    const writeSnapshot = async () => {
        const payload = serializeMatchSnapshot(match);
        const subjectCol = makeRoyaleDbSubject(match);
        const statusCol = `royale_${match.status}`;

        if (canUseSupabase()) {
            try {
                await withTimeout(
                    supabase.from('duel').upsert({
                        id: dbUuid,
                        challenger_id: ownerUuid,
                        target_id: null,
                        subject: subjectCol,
                        status: statusCol,
                        challenger_score: 0,
                        target_score: 0,
                        questions: payload,
                    }),
                    1200
                );
                recordSupabaseSuccess();
                return;
            } catch (e) {
                recordSupabaseFailure(e);
            }
        }

        if (canUseDrizzle()) {
            try {
                await withTimeout(
                    db
                        .insert(duelTable)
                        .values({
                            id: dbUuid,
                            challenger_id: ownerUuid,
                            target_id: null,
                            subject: subjectCol,
                            status: statusCol,
                            questions: payload,
                        })
                        .onConflictDoUpdate({
                            target: duelTable.id,
                            set: {
                                subject: subjectCol,
                                status: statusCol,
                                questions: payload,
                            },
                        }),
                    1200
                );
                recordDrizzleSuccess();
            } catch (e) {
                recordDrizzleFailure(e);
            }
        }
    };

    if (immediate) {
        await writeSnapshot();
    } else {
        void writeSnapshot();
    }
}

async function loadOrRefreshRoyaleMatch(
    matchId: string,
    preserveActorId?: string,
    forceDb = false
): Promise<RoyaleMatch | null> {
    const local = royaleMatches.get(matchId);
    const isServerless = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
    // Avoid blocking high-frequency active /sync & /state ticks on external DB latency when hot in RAM
    if (!forceDb && local && (!isServerless || (local.status === 'active' && Date.now() - local.updatedAt < 4000))) {
        return local;
    }

    const dbUuid = toDbMatchUuid(matchId);
    if (!dbUuid) return local ?? null;

    let dbRow: any = null;
    if (canUseSupabase()) {
        try {
            const { data, error } = await withTimeout(
                supabase.from('duel').select('questions').eq('id', dbUuid).limit(1),
                1200
            );
            if (!error && data && data.length > 0) {
                dbRow = data[0];
                recordSupabaseSuccess();
            }
        } catch (e) {
            recordSupabaseFailure(e);
        }
    } else if (canUseDrizzle()) {
        try {
            const rows = await withTimeout(
                db.select({ questions: duelTable.questions }).from(duelTable).where(eq(duelTable.id, dbUuid)).limit(1),
                1200
            );
            if (rows.length > 0) {
                dbRow = rows[0];
                recordDrizzleSuccess();
            }
        } catch (e) {
            recordDrizzleFailure(e);
        }
    }

    const remote = dbRow ? deserializeMatchSnapshot(dbRow.questions) : null;
    if (remote && local) {
        const merged = mergeMatchSnapshots(local, remote, preserveActorId);
        royaleMatches.set(merged.id, merged);
        if (merged.roomCode) royaleRooms.set(merged.roomCode, merged.id);
        return merged;
    }
    if (remote) {
        royaleMatches.set(remote.id, remote);
        if (remote.roomCode) royaleRooms.set(remote.roomCode, remote.id);
        return remote;
    }
    return local ?? null;
}

async function findWaitingRoyaleLobbyInDb(subjectPattern: string): Promise<RoyaleMatch | null> {
    let rows: any[] = [];
    if (canUseSupabase()) {
        try {
            const { data, error } = await withTimeout(
                supabase
                    .from('duel')
                    .select('questions, created_at')
                    .like('subject', subjectPattern)
                    .eq('status', 'royale_waiting')
                    .order('created_at', { ascending: false })
                    .limit(6),
                1200
            );
            if (!error && Array.isArray(data)) {
                rows = data;
                recordSupabaseSuccess();
            }
        } catch (e) {
            recordSupabaseFailure(e);
        }
    } else if (canUseDrizzle()) {
        try {
            rows = await withTimeout(
                db
                    .select({ questions: duelTable.questions, created_at: duelTable.created_at })
                    .from(duelTable)
                    .where(like(duelTable.subject, subjectPattern))
                    .orderBy(desc(duelTable.created_at))
                    .limit(6),
                1200
            );
            recordDrizzleSuccess();
        } catch (e) {
            recordDrizzleFailure(e);
        }
    }

    const now = Date.now();
    for (const r of rows) {
        const m = deserializeMatchSnapshot(r.questions);
        if (
            m &&
            m.status === 'waiting' &&
            now - m.createdAt < 120_000 &&
            (!m.lobbyAutoStartAt || now < m.lobbyAutoStartAt + 1500)
        ) {
            const cached = royaleMatches.get(m.id);
            const resolved = cached ? mergeMatchSnapshots(cached, m) : m;
            royaleMatches.set(resolved.id, resolved);
            if (resolved.roomCode) royaleRooms.set(resolved.roomCode, resolved.id);
            return resolved;
        }
    }
    return null;
}

async function withMatchSimulationLock<T>(match: RoyaleMatch, fn: () => Promise<T>): Promise<T> {
    while (match.simulationInFlight) {
        try {
            await match.simulationInFlight;
        } catch (_) {}
    }
    let release!: () => void;
    match.simulationInFlight = new Promise<void>((res) => {
        release = res;
    });
    try {
        return await fn();
    } finally {
        match.simulationInFlight = null;
        release();
    }
}

const FALLBACK_ROYALE_QUESTIONS = [
    {
        id: 'royale-fb-1',
        question: 'What is the sum of interior angles in any triangle?',
        options: ['90°', '180°', '270°', '360°'],
        correct_index: 1,
        explanation: 'Every planar triangle has interior angles summing to 180°.',
    },
    {
        id: 'royale-fb-2',
        question: 'Which data structure operates in Last-In, First-Out (LIFO) order?',
        options: ['Queue', 'Stack', 'Linked List', 'Binary Tree'],
        correct_index: 1,
        explanation: 'A Stack always pops the most recently inserted element first.',
    },
    {
        id: 'royale-fb-3',
        question: 'What is the SI unit of electric current?',
        options: ['Volt', 'Ohm', 'Ampere', 'Watt'],
        correct_index: 2,
        explanation: 'Electric current is measured in Amperes (A).',
    },
];

function shuffleArray<T>(arr: T[]): T[] {
    const copy = [...arr];
    for (let i = copy.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
}

const BOT_NAMES = [
    'Archmage Zephyr',
    'Lady Ada',
    'Pythagoras AI',
    'Alchemist Curie',
    'Scholar Turing',
    'Sage Hypatia',
    'Master Euler',
];

function findNearestRoadNode(x: number, y: number): string {
    let bestKey = 'center';
    let bestDist = Infinity;
    for (const [key, pt] of Object.entries(ROAD_NODES)) {
        const d = Math.hypot(pt.x - x, pt.y - y);
        if (d < bestDist) {
            bestDist = d;
            bestKey = key;
        }
    }
    return bestKey;
}

function findBotRoadPath(sx: number, sy: number, tx: number, ty: number): Array<{ x: number; y: number }> {
    // If direct line is dry, go straight!
    const dist = Math.hypot(tx - sx, ty - sy);
    const steps = Math.max(4, Math.ceil(dist / 45));
    let directClear = true;
    for (let i = 1; i < steps; i++) {
        const t = i / steps;
        if (!isRoyaleWalkable(sx + (tx - sx) * t, sy + (ty - sy) * t, 18)) {
            directClear = false;
            break;
        }
    }
    if (directClear) return [{ x: tx, y: ty }];

    const startNode = findNearestRoadNode(sx, sy);
    const endNode = findNearestRoadNode(tx, ty);
    const queue: string[] = [startNode];
    const visited = new Set<string>([startNode]);
    const parent = new Map<string, string>();

    while (queue.length > 0) {
        const cur = queue.shift()!;
        if (cur === endNode) break;
        for (const nxt of ADJACENCY.get(cur) || []) {
            if (!visited.has(nxt)) {
                visited.add(nxt);
                parent.set(nxt, cur);
                queue.push(nxt);
            }
        }
    }

    const path: Array<{ x: number; y: number }> = [];
    if (visited.has(endNode)) {
        let cur: string | undefined = endNode;
        const keys: string[] = [];
        while (cur) {
            keys.push(cur);
            cur = parent.get(cur);
        }
        keys.reverse();
        for (const k of keys) {
            path.push({ ...ROAD_NODES[k] });
        }
    }
    path.push({ x: tx, y: ty });
    return path;
}

function pickLootType(): { type: RoyaleLootType; coins: number; xp: number; scoreValue: number; buffType?: 'speed' | 'shield' } {
    const r = Math.random();
    if (r < 0.34) return { type: 'coin', coins: 20, xp: 5, scoreValue: 25 };
    if (r < 0.62) return { type: 'xp_gem', coins: 5, xp: 25, scoreValue: 30 };
    if (r < 0.74) return { type: 'gold_bag', coins: 45, xp: 10, scoreValue: 55 };
    if (r < 0.84) return { type: 'arcane_crystal', coins: 10, xp: 50, scoreValue: 60 };
    if (r < 0.91) return { type: 'treasure_chest', coins: 60, xp: 55, scoreValue: 115 };
    if (r < 0.96) return { type: 'speed_potion', coins: 15, xp: 15, scoreValue: 30, buffType: 'speed' };
    return { type: 'shield_ward', coins: 15, xp: 15, scoreValue: 30, buffType: 'shield' };
}

function spawnLootItems(match: RoyaleMatch, targetCount: number): void {
    const occupied = new Set<string>();
    for (const item of match.loot.values()) {
        if (!item.collectedBy) {
            occupied.add(`${Math.round(item.x / 60)}_${Math.round(item.y / 60)}`);
        }
    }

    const candidates = shuffleArray(VALIDATED_LOOT_ANCHORS);
    let idx = 0;
    while (match.loot.size < targetCount && idx < candidates.length * 2) {
        const anchor = candidates[idx % candidates.length];
        idx++;
        const jx = anchor[0] + (Math.random() - 0.5) * 70;
        const jy = anchor[1] + (Math.random() - 0.5) * 70;
        if (!isRoyaleWalkable(jx, jy, 24)) continue;

        const key = `${Math.round(jx / 60)}_${Math.round(jy / 60)}`;
        if (occupied.has(key)) continue;
        occupied.add(key);

        const spec = pickLootType();
        const id = `loot-${crypto.randomBytes(4).toString('hex')}`;
        match.loot.set(id, {
            id,
            type: spec.type,
            x: Math.round(jx),
            y: Math.round(jy),
            coins: spec.coins,
            xp: spec.xp,
            scoreValue: spec.scoreValue,
            buffType: spec.buffType,
            collectedBy: null,
            spawnedAt: Date.now(),
        });
    }
}

function allocatePlayerSlot(
    match: RoyaleMatch,
    userId: string,
    playerName: string,
    isBot: boolean
): RoyalePlayer {
    const existing = match.players.get(userId);
    if (existing) return existing;

    const slotIdx = match.players.size;
    if (slotIdx >= ROYALE_MAX_PLAYERS) {
        throw new Error('This 5-player arena lobby is already full.');
    }

    const charIdx = match.characterOrder[slotIdx] ?? (slotIdx % 5);
    const charSpec = ROYALE_CHARACTERS[charIdx] || ROYALE_CHARACTERS[0];
    const spawnIdx = match.spawnOrder[slotIdx] ?? (slotIdx % 5);
    const spawnSpec = ROYALE_SPAWNS[spawnIdx] || ROYALE_SPAWNS[0];

    const player: RoyalePlayer = {
        id: userId,
        name: (playerName || charSpec.name).trim(),
        characterIndex: charSpec.index,
        characterId: charSpec.id,
        characterName: charSpec.name,
        colorHex: charSpec.colorHex,
        spawnIndex: spawnSpec.index,
        spawnName: spawnSpec.name,
        isBot,
        x: spawnSpec.x,
        y: spawnSpec.y,
        vx: 0,
        vy: 0,
        coins: 0,
        xp: 0,
        score: 0,
        eliminations: 0,
        isEliminated: false,
        eliminatedAt: null,
        eliminatedBy: null,
        inDuel: false,
        activeDuelId: null,
        speedBoostUntil: 0,
        shieldCharges: 0,
        graceUntil: Date.now() + 4500,
        lastSeenAt: Date.now(),
    };

    match.players.set(userId, player);
    return player;
}

function beginRoyaleMatch(match: RoyaleMatch): void {
    if (match.status !== 'waiting') return;
    const now = Date.now();
    match.status = 'active';
    match.lobbyAutoStartAt = null;
    match.startedAt = now;
    match.endsAt = now + match.durationSec * 1000;
    match.lastTickAt = now;
    for (const p of match.players.values()) {
        p.graceUntil = now + 4500;
        p.lastSeenAt = now;
    }
    spawnLootItems(match, ROYALE_TARGET_LOOT_COUNT);
}

function fillBotsAndBeginRoyaleMatch(match: RoyaleMatch): void {
    if (match.status !== 'waiting') return;
    const usedNames = new Set(Array.from(match.players.values()).map((p) => p.name));
    const botPool = shuffleArray(BOT_NAMES);
    let botIdx = 0;
    while (match.players.size < ROYALE_MAX_PLAYERS) {
        const slot = match.players.size;
        const charIdx = match.characterOrder[slot] ?? (slot % 5);
        const charName = ROYALE_CHARACTERS[charIdx]?.name || `Bot ${slot + 1}`;
        let botName = botPool[botIdx % botPool.length] || charName;
        botIdx++;
        if (usedNames.has(botName)) botName = `${charName} AI`;
        usedNames.add(botName);

        const botId = `bot-${slot}-${crypto.randomBytes(3).toString('hex')}`;
        allocatePlayerSlot(match, botId, botName, true);
    }
    beginRoyaleMatch(match);
}

function ensureMatchAutoStarted(match: RoyaleMatch): boolean {
    if (
        match.status === 'waiting' &&
        match.lobbyAutoStartAt !== null &&
        Date.now() >= match.lobbyAutoStartAt
    ) {
        fillBotsAndBeginRoyaleMatch(match);
        return true;
    }
    return false;
}

function buildDuelResultForUser(duel: RoyaleDuel, forUserId?: string): any {
    const latestIdx = duel.currentRound > 0 ? duel.currentRound - 1 : -1;
    const latestNeutral = latestIdx >= 0 ? duel.roundResults[latestIdx] : null;
    const formattedResults: Record<string, any> = {};

    const myId = forUserId && duel.hp[forUserId] !== undefined ? forUserId : duel.challengerId;
    const oppId = myId === duel.challengerId ? duel.targetId : duel.challengerId;

    for (const [rKey, neutral] of Object.entries(duel.roundResults)) {
        const me = neutral.players?.[myId] || {};
        const opp = neutral.players?.[oppId] || {};
        formattedResults[rKey] = {
            round: neutral.round_index,
            is_correct: Boolean(me.is_correct),
            selected_index: me.selected_index ?? -1,
            damage_dealt: me.damage_dealt ?? 0,
            score_awarded: me.score_awarded ?? 0,
            opponent_is_correct: Boolean(opp.is_correct),
            opponent_damage_dealt: opp.damage_dealt ?? 0,
            opponent_score_awarded: opp.score_awarded ?? 0,
            correct_answer_index: neutral.correct_index,
        };
    }

    return {
        id: duel.id,
        matchId: duel.matchId,
        subject: duel.subject,
        challengerId: duel.challengerId,
        targetId: duel.targetId,
        hp: duel.hp,
        maxHp: duel.maxHp,
        scores: duel.scores,
        questions: duel.questions,
        totalRounds: duel.questions.length || 3,
        currentRound: duel.currentRound,
        roundStartedAt: duel.roundStartedAt,
        roundRemainingSec: Math.max(
            0,
            Math.ceil((duel.roundStartedAt + ROYALE_DUEL_ROUND_TIMEOUT_MS - Date.now()) / 1000)
        ),
        status: duel.status,
        isDraw: Boolean(duel.isDraw),
        winnerId: duel.winnerId,
        loserId: duel.loserId,
        roundResults: formattedResults,
        lastRoundResult: latestIdx >= 0 && latestNeutral ? formattedResults[String(latestIdx)] : null,
    };
}

function compareStandings(
    a: Pick<RoyalePlayer, 'isEliminated' | 'score' | 'coins' | 'eliminatedAt' | 'characterIndex'>,
    b: Pick<RoyalePlayer, 'isEliminated' | 'score' | 'coins' | 'eliminatedAt' | 'characterIndex'>
): number {
    if (a.isEliminated !== b.isEliminated) return a.isEliminated ? 1 : -1;
    if (b.score !== a.score) return b.score - a.score;
    if (b.coins !== a.coins) return b.coins - a.coins;
    if ((b.eliminatedAt || 0) !== (a.eliminatedAt || 0)) return (b.eliminatedAt || 0) - (a.eliminatedAt || 0);
    return a.characterIndex - b.characterIndex;
}

export function formatRoyaleMatch(match: RoyaleMatch, forUserId?: string): any {
    const now = Date.now();
    const playersArr = Array.from(match.players.values())
        .sort((a, b) => a.characterIndex - b.characterIndex)
        .map((p) => ({
            id: p.id,
            name: p.name,
            characterIndex: p.characterIndex,
            characterId: p.characterId,
            characterName: p.characterName,
            colorHex: p.colorHex,
            spawnIndex: p.spawnIndex,
            spawnName: p.spawnName,
            isBot: p.isBot,
            x: Math.round(p.x * 10) / 10,
            y: Math.round(p.y * 10) / 10,
            vx: Math.round(p.vx * 10) / 10,
            vy: Math.round(p.vy * 10) / 10,
            coins: p.coins,
            xp: p.xp,
            score: p.score,
            eliminations: p.eliminations,
            isEliminated: p.isEliminated,
            eliminatedAt: p.eliminatedAt,
            eliminatedBy: p.eliminatedBy,
            inDuel: p.inDuel,
            activeDuelId: p.activeDuelId,
            hasSpeedBoost: p.speedBoostUntil > now,
            speedBoostRemainingSec: Math.max(0, Math.ceil((p.speedBoostUntil - now) / 1000)),
            shieldCharges: p.shieldCharges,
            graceRemainingSec: Math.max(0, Math.ceil((p.graceUntil - now) / 1000)),
        }));

    const leaderboard = [...playersArr].sort(compareStandings);

    const lootArr = Array.from(match.loot.values())
        .filter((l) => !l.collectedBy)
        .map((l) => ({
            id: l.id,
            type: l.type,
            x: l.x,
            y: l.y,
            coins: l.coins,
            xp: l.xp,
            scoreValue: l.scoreValue,
            buffType: l.buffType || null,
        }));

    const me = forUserId ? match.players.get(forUserId) : undefined;
    const activeDuel = me?.activeDuelId ? match.duels.get(me.activeDuelId) : undefined;

    const remainingSeconds =
        match.status === 'active' && match.endsAt
            ? Math.max(0, Math.ceil((match.endsAt - now) / 1000))
            : match.status === 'waiting'
              ? match.durationSec
              : 0;

    const lobbyCountdownSec =
        match.status === 'waiting' && match.lobbyAutoStartAt !== null
            ? Math.max(0, Math.ceil((match.lobbyAutoStartAt - now) / 1000))
            : 0;

    return {
        id: match.id,
        roomCode: match.roomCode,
        hostId: match.hostId,
        subject: match.subject,
        grade: match.grade,
        curriculum: match.curriculum,
        durationSec: match.durationSec,
        status: match.status,
        remainingSeconds,
        lobbyCountdownSec,
        lobbyAutoStartAt: match.lobbyAutoStartAt,
        aliveCount: playersArr.filter((p) => !p.isEliminated).length,
        totalPlayers: playersArr.length,
        maxPlayers: ROYALE_MAX_PLAYERS,
        proximityRadiusPx: ROYALE_PROXIMITY_RADIUS_PX,
        proximityRadiusMeters: ROYALE_PROXIMITY_RADIUS_PX / 10,
        players: playersArr,
        leaderboard,
        loot: lootArr,
        activeDuel: activeDuel ? buildDuelResultForUser(activeDuel, forUserId) : null,
        finishReason: match.finishReason,
        winnerId: match.winnerId,
        rewards: match.rewardsByPlayer,
        updatedProfiles: match.updatedProfiles,
    };
}

function computeDuelRoundPerf(selectedIndex: number, correctIndex: number, timeTakenMs: number) {
    const isCorrect = selectedIndex === correctIndex;
    const clampedMs = Math.max(250, Math.min(ROYALE_DUEL_ROUND_TIMEOUT_MS, Number(timeTakenMs) || 3500));
    if (!isCorrect) return { isCorrect: false, score: 0, damage: 0, timeTakenMs: clampedMs };
    const ratio = Math.max(0, 1 - clampedMs / ROYALE_DUEL_ROUND_TIMEOUT_MS);
    return {
        isCorrect: true,
        score: 100 + Math.round(150 * ratio),
        damage: 340 + Math.round(120 * ratio),
        timeTakenMs: clampedMs,
    };
}

function finalizeRoyaleDuel(match: RoyaleMatch, duel: RoyaleDuel): void {
    if (duel.status === 'completed') return;
    duel.status = 'completed';

    const p1 = match.players.get(duel.challengerId);
    const p2 = match.players.get(duel.targetId);
    if (!p1 || !p2) return;

    const now = Date.now();
    const hp1 = duel.hp[p1.id] ?? 0;
    const hp2 = duel.hp[p2.id] ?? 0;
    const sc1 = duel.scores[p1.id] ?? 0;
    const sc2 = duel.scores[p2.id] ?? 0;

    // If both players finished with identical HP and Score (e.g. both got all answers wrong),
    // resolve fairly as a Draw so neither player is unfairly or doubly eliminated.
    if (hp1 === hp2 && sc1 === sc2) {
        duel.isDraw = true;
        duel.winnerId = null;
        duel.loserId = null;
        p1.inDuel = false;
        p1.activeDuelId = null;
        p1.vx = 0;
        p1.vy = 0;
        p1.graceUntil = now + 6500;
        p2.inDuel = false;
        p2.activeDuelId = null;
        p2.vx = 0;
        p2.vy = 0;
        p2.graceUntil = now + 6500;
        return;
    }

    duel.isDraw = false;
    let winner = p1;
    let loser = p2;
    if (hp2 > hp1 || (hp2 === hp1 && sc2 > sc1)) {
        winner = p2;
        loser = p1;
    }

    duel.winnerId = winner.id;
    duel.loserId = loser.id;

    // Eliminate loser from map!
    loser.isEliminated = true;
    loser.eliminatedAt = now;
    loser.eliminatedBy = winner.id;
    loser.inDuel = false;
    loser.activeDuelId = null;
    loser.vx = 0;
    loser.vy = 0;

    // Reward winner and give 6.0s grace shield
    const bountyCoins = 75 + Math.round(loser.coins * 0.25);
    const bountyXp = 85 + Math.round(loser.xp * 0.25);
    winner.inDuel = false;
    winner.activeDuelId = null;
    winner.eliminations += 1;
    winner.coins += bountyCoins;
    winner.xp += bountyXp;
    winner.score += bountyCoins + bountyXp;
    winner.graceUntil = now + 6000;

    // Check if only 1 player remains alive
    const alive = Array.from(match.players.values()).filter((p) => !p.isEliminated);
    if (alive.length <= 1) {
        completeRoyaleMatch(match, 'last_survivor');
    }
}

function resolveRoyaleDuelRound(match: RoyaleMatch, duel: RoyaleDuel, roundIdx: number): any {
    if (duel.roundResults[roundIdx]) {
        return duel.roundResults[roundIdx];
    }

    const q = duel.questions[roundIdx];
    const correctIndex = typeof q?.correct_index === 'number' ? q.correct_index : 0;
    const p1Id = duel.challengerId;
    const p2Id = duel.targetId;
    const answers = duel.roundAnswers[roundIdx] || {};
    const a1 = answers[p1Id] || { selectedIndex: -1, timeTakenMs: ROYALE_DUEL_ROUND_TIMEOUT_MS };
    const a2 = answers[p2Id] || { selectedIndex: -1, timeTakenMs: ROYALE_DUEL_ROUND_TIMEOUT_MS };

    const perf1 = computeDuelRoundPerf(a1.selectedIndex, correctIndex, a1.timeTakenMs);
    const perf2 = computeDuelRoundPerf(a2.selectedIndex, correctIndex, a2.timeTakenMs);

    duel.hp[p1Id] = Math.max(0, (duel.hp[p1Id] ?? 1000) - perf2.damage);
    duel.hp[p2Id] = Math.max(0, (duel.hp[p2Id] ?? 1000) - perf1.damage);
    duel.scores[p1Id] = (duel.scores[p1Id] ?? 0) + perf1.score;
    duel.scores[p2Id] = (duel.scores[p2Id] ?? 0) + perf2.score;
    duel.totalTimeMs[p1Id] = (duel.totalTimeMs[p1Id] ?? 0) + perf1.timeTakenMs;
    duel.totalTimeMs[p2Id] = (duel.totalTimeMs[p2Id] ?? 0) + perf2.timeTakenMs;

    duel.currentRound = roundIdx + 1;
    duel.roundStartedAt = Date.now();

    const totalQ = duel.questions.length || 3;
    const isOver = duel.hp[p1Id] <= 0 || duel.hp[p2Id] <= 0 || duel.currentRound >= totalQ;

    const neutral = {
        round_index: roundIdx,
        correct_index: correctIndex,
        is_match_over: isOver,
        players: {
            [p1Id]: {
                selected_index: a1.selectedIndex,
                is_correct: perf1.isCorrect,
                damage_dealt: perf1.damage,
                score_awarded: perf1.score,
            },
            [p2Id]: {
                selected_index: a2.selectedIndex,
                is_correct: perf2.isCorrect,
                damage_dealt: perf2.damage,
                score_awarded: perf2.score,
            },
        },
    };
    duel.roundResults[roundIdx] = neutral;

    if (isOver) {
        finalizeRoyaleDuel(match, duel);
    }

    return neutral;
}

async function persistSinglePlayerProfileDelta(
    match: RoyaleMatch,
    p: RoyalePlayer,
    totalCoinsEarned: number,
    totalXpEarned: number
): Promise<void> {
    if (p.isBot || !isValidUuid(p.id)) return;
    if (match.rewardsByPlayer[p.id]?.profilePersisted) return;
    if (match.rewardsByPlayer[p.id]) {
        match.rewardsByPlayer[p.id].profilePersisted = true;
    }

    try {
        const prof = await getProfile(p.id);
        if (!prof) return;
        const newXp = (Number(prof.xp) || 0) + totalXpEarned;
        const newLevel = computeLevel(newXp);
        const newCoins = Math.max(0, (Number(prof.coins) || 0) + totalCoinsEarned);

        if (canUseSupabase()) {
            await withTimeout(
                supabase.from('user').update({ xp: newXp, level: newLevel, coins: newCoins }).eq('id', p.id),
                1500
            );
            recordSupabaseSuccess();
        } else if (canUseDrizzle()) {
            await withTimeout(
                db.update(user).set({ xp: newXp, level: newLevel, coins: newCoins }).where(eq(user.id, p.id)),
                1500
            );
            recordDrizzleSuccess();
        }

        match.updatedProfiles[p.id] = {
            id: p.id,
            xp: newXp,
            level: newLevel,
            coins: newCoins,
        };
    } catch (e: any) {
        if (canUseSupabase()) recordSupabaseFailure(e);
        else recordDrizzleFailure(e);
    }
}

async function applyRoyaleRewardsToProfiles(match: RoyaleMatch): Promise<void> {
    if (match.rewardsApplied) return;
    match.rewardsApplied = true;

    const sorted = Array.from(match.players.values()).sort(compareStandings);

    const winner = sorted[0];
    match.winnerId = winner ? winner.id : null;

    for (let rank = 0; rank < sorted.length; rank++) {
        const p = sorted[rank];
        const prevReward = match.rewardsByPlayer[p.id];
        if (prevReward?.profilePersisted) continue;

        const isChamp = rank === 0;
        const champCoinsBonus = isChamp ? 100 : rank === 1 ? 40 : 15;
        const champXpBonus = isChamp ? 120 : rank === 1 ? 50 : 20;
        const totalCoinsEarned = p.coins + champCoinsBonus;
        const totalXpEarned = p.xp + champXpBonus;

        match.rewardsByPlayer[p.id] = {
            rank: rank + 1,
            isWinner: isChamp,
            lootCoins: p.coins,
            lootXp: p.xp,
            bonusCoins: champCoinsBonus,
            bonusXp: champXpBonus,
            totalCoinsEarned,
            totalXpEarned,
            eliminations: p.eliminations,
            profilePersisted: Boolean(prevReward?.profilePersisted),
        };

        await persistSinglePlayerProfileDelta(match, p, totalCoinsEarned, totalXpEarned);
    }
}

function completeRoyaleMatch(match: RoyaleMatch, reason: string): void {
    if (match.status === 'completed') return;
    match.status = 'completed';
    match.finishReason = reason;

    // Close any active duels without eliminating players mid-timer-end
    for (const duel of match.duels.values()) {
        if (duel.status !== 'completed') {
            duel.status = 'completed';
            const p1 = match.players.get(duel.challengerId);
            const p2 = match.players.get(duel.targetId);
            if (p1) {
                p1.inDuel = false;
                p1.activeDuelId = null;
            }
            if (p2) {
                p2.inDuel = false;
                p2.activeDuelId = null;
            }
        }
    }

    const sorted = Array.from(match.players.values()).sort(compareStandings);
    match.winnerId = sorted[0]?.id || null;
}

function applyLootToPlayer(match: RoyaleMatch, p: RoyalePlayer, item: RoyaleLootItem): void {
    item.collectedBy = p.id;
    p.coins += item.coins;
    p.xp += item.xp;
    p.score += item.scoreValue;
    if (item.buffType === 'speed') {
        p.speedBoostUntil = Date.now() + 10_000;
    } else if (item.buffType === 'shield') {
        p.shieldCharges += 1;
    }
}

async function advanceMatchSimulation(
    match: RoyaleMatch,
    questionProvider: QuestionProviderFn
): Promise<void> {
    if (match.status !== 'active') return;
    const now = Date.now();

    // 1. Check Match Timer Expiry
    if (match.endsAt && now >= match.endsAt) {
        completeRoyaleMatch(match, 'timer_expired');
        await applyRoyaleRewardsToProfiles(match);
        return;
    }

    const dtMs = Math.min(450, Math.max(0, now - match.lastTickAt));
    if (dtMs < 40) return;
    match.lastTickAt = now;
    const dt = dtMs / 1000;

    // 2. Check grace timeouts for human-vs-human duels
    for (const duel of match.duels.values()) {
        if (duel.status === 'completed') continue;
        const r = duel.currentRound;
        if (duel.roundResults[r]) continue;
        const answers = duel.roundAnswers[r] || {};
        const a1 = answers[duel.challengerId];
        const a2 = answers[duel.targetId];
        const elapsed = now - duel.roundStartedAt;
        if ((a1 && !a2) || (!a1 && a2)) {
            if (elapsed >= ROYALE_DUEL_ROUND_TIMEOUT_MS + ROYALE_DUEL_GRACE_MS) {
                if (!a1) answers[duel.challengerId] = { selectedIndex: -1, timeTakenMs: ROYALE_DUEL_ROUND_TIMEOUT_MS };
                if (!a2) answers[duel.targetId] = { selectedIndex: -1, timeTakenMs: ROYALE_DUEL_ROUND_TIMEOUT_MS };
                duel.roundAnswers[r] = answers;
                resolveRoyaleDuelRound(match, duel, r);
            }
        } else if (!a1 && !a2 && elapsed >= ROYALE_DUEL_ROUND_TIMEOUT_MS + ROYALE_DUEL_GRACE_MS + 3_000) {
            answers[duel.challengerId] = { selectedIndex: -1, timeTakenMs: ROYALE_DUEL_ROUND_TIMEOUT_MS };
            answers[duel.targetId] = { selectedIndex: -1, timeTakenMs: ROYALE_DUEL_ROUND_TIMEOUT_MS };
            duel.roundAnswers[r] = answers;
            resolveRoyaleDuelRound(match, duel, r);
        }
    }

    // 3. Advance AI Explorer Bots along road/bridge paths toward collectibles
    const activeLoot = Array.from(match.loot.values()).filter((l) => !l.collectedBy);
    for (const p of match.players.values()) {
        if (!p.isBot || p.isEliminated || p.inDuel) continue;

        let targetLoot = p.botTargetLootId ? match.loot.get(p.botTargetLootId) : undefined;
        if (!targetLoot || targetLoot.collectedBy) {
            targetLoot = undefined;
            if (activeLoot.length > 0) {
                // Pick among closest 4 loot items with slight variety
                const sortedLoot = [...activeLoot].sort(
                    (a, b) => Math.hypot(a.x - p.x, a.y - p.y) - Math.hypot(b.x - p.x, b.y - p.y)
                );
                const pick = sortedLoot[Math.floor(Math.random() * Math.min(3, sortedLoot.length))];
                if (pick) {
                    targetLoot = pick;
                    p.botTargetLootId = pick.id;
                    p.botPath = findBotRoadPath(p.x, p.y, pick.x, pick.y);
                }
            }
        }

        if ((!p.botPath || p.botPath.length === 0) && activeLoot.length === 0) {
            const nodeKeys = Object.keys(ROAD_NODES);
            const randNode = ROAD_NODES[nodeKeys[Math.floor(Math.random() * nodeKeys.length)]];
            p.botPath = findBotRoadPath(p.x, p.y, randNode.x, randNode.y);
        }

        if (p.botPath && p.botPath.length > 0) {
            const wp = p.botPath[0];
            const dx = wp.x - p.x;
            const dy = wp.y - p.y;
            const dist = Math.hypot(dx, dy);
            const botSpeed = (p.speedBoostUntil > now ? 195 : 142);

            if (dist <= 22) {
                p.botPath.shift();
                p.vx = 0;
                p.vy = 0;
            } else {
                const vx = (dx / dist) * botSpeed;
                const vy = (dy / dist) * botSpeed;
                const nx = Math.max(96, Math.min(ROYALE_WORLD_WIDTH - 96, p.x + vx * dt));
                const ny = Math.max(96, Math.min(ROYALE_WORLD_HEIGHT - 96, p.y + vy * dt));
                if (isRoyaleWalkable(nx, ny, 16)) {
                    p.x = nx;
                    p.y = ny;
                    p.vx = vx;
                    p.vy = vy;
                } else if (isRoyaleWalkable(nx, p.y, 16)) {
                    p.x = nx;
                    p.vx = vx;
                    p.vy = 0;
                } else if (isRoyaleWalkable(p.x, ny, 16)) {
                    p.y = ny;
                    p.vx = 0;
                    p.vy = vy;
                } else {
                    p.botPath = undefined;
                    p.botTargetLootId = null;
                }
            }
        }

        // Bot collects loot when walking over it
        for (const item of activeLoot) {
            if (item.collectedBy) continue;
            if (Math.hypot(item.x - p.x, item.y - p.y) <= 44) {
                applyLootToPlayer(match, p, item);
                p.botTargetLootId = null;
                p.botPath = undefined;
                break;
            }
        }
    }

    // 4. Replenish loot if below target count
    const remainingLootCount = Array.from(match.loot.values()).filter((l) => !l.collectedBy).length;
    if (remainingLootCount < ROYALE_TARGET_LOOT_COUNT - 6) {
        // Delete collected loot entries to keep map clean
        for (const [lId, item] of match.loot.entries()) {
            if (item.collectedBy) match.loot.delete(lId);
        }
        spawnLootItems(match, ROYALE_TARGET_LOOT_COUNT);
    }

    // 5. Proximity Quiz Duel Trigger (15m = 150px)
    const alivePlayers = Array.from(match.players.values()).filter(
        (p) => !p.isEliminated && !p.inDuel && p.graceUntil < now
    );

    for (let i = 0; i < alivePlayers.length; i++) {
        const a = alivePlayers[i];
        if (a.inDuel || a.isEliminated) continue;

        for (let j = i + 1; j < alivePlayers.length; j++) {
            const b = alivePlayers[j];
            if (b.inDuel || b.isEliminated) continue;

            const dist = Math.hypot(a.x - b.x, a.y - b.y);
            if (dist <= ROYALE_PROXIMITY_RADIUS_PX) {
                if (a.isBot && b.isBot) {
                    // Instant fast bot-vs-bot clash with brief cooldown
                    const aWins = a.score + Math.random() * 60 >= b.score + Math.random() * 60;
                    const winner = aWins ? a : b;
                    const loser = aWins ? b : a;
                    loser.isEliminated = true;
                    loser.eliminatedAt = now;
                    loser.eliminatedBy = winner.id;
                    winner.eliminations += 1;
                    winner.coins += 65;
                    winner.xp += 75;
                    winner.score += 140;
                    winner.graceUntil = now + 7000;
                    break;
                }

                // Guard against duplicate duel creation for an already-locked combatant
                const alreadyInActiveDuel = Array.from(match.duels.values()).some(
                    (d) =>
                        d.status === 'in_progress' &&
                        (d.challengerId === a.id ||
                            d.targetId === a.id ||
                            d.challengerId === b.id ||
                            d.targetId === b.id)
                );
                if (alreadyInActiveDuel) break;

                // Reserve both combatants synchronously BEFORE awaiting async question lookup
                a.inDuel = true;
                b.inDuel = true;
                a.vx = 0;
                a.vy = 0;
                b.vx = 0;
                b.vy = 0;

                let questions: any[] = [];
                if (Array.isArray(match.preloadedQuestionPool) && match.preloadedQuestionPool.length >= 3) {
                    questions = match.preloadedQuestionPool.splice(0, 3);
                    // Keep pool replenished asynchronously for any subsequent duel
                    warmupRoyaleQuestionPool(match.id, questionProvider);
                } else {
                    try {
                        const fetched = await Promise.race<any[]>([
                            questionProvider(match.subject, match.grade, match.curriculum),
                            new Promise<any[]>((resolve) => setTimeout(() => resolve([]), 900)),
                        ]);
                        if (Array.isArray(fetched)) {
                            questions = fetched.filter(
                                (q) => q && typeof q.question === 'string' && Array.isArray(q.options) && q.options.length >= 4
                            );
                        }
                    } catch (_) {
                        questions = [];
                    }
                    if (Array.isArray(match.preloadedQuestionPool) && match.preloadedQuestionPool.length > 0 && questions.length < 3) {
                        questions.push(...match.preloadedQuestionPool.splice(0, 3 - questions.length));
                    }
                }
                while (questions.length < 3) {
                    questions.push({ ...FALLBACK_ROYALE_QUESTIONS[questions.length % FALLBACK_ROYALE_QUESTIONS.length] });
                }
                questions = questions.slice(0, 3);

                const duelId = `rduel-${crypto.randomBytes(4).toString('hex')}`;
                const hpA = 1000 + (a.shieldCharges > 0 ? 150 : 0);
                const hpB = 1000 + (b.shieldCharges > 0 ? 150 : 0);
                if (a.shieldCharges > 0) a.shieldCharges -= 1;
                if (b.shieldCharges > 0) b.shieldCharges -= 1;

                const duel: RoyaleDuel = {
                    id: duelId,
                    matchId: match.id,
                    subject: match.subject,
                    challengerId: a.id,
                    targetId: b.id,
                    hp: { [a.id]: hpA, [b.id]: hpB },
                    maxHp: { [a.id]: hpA, [b.id]: hpB },
                    scores: { [a.id]: 0, [b.id]: 0 },
                    totalTimeMs: { [a.id]: 0, [b.id]: 0 },
                    questions,
                    currentRound: 0,
                    roundStartedAt: Date.now(),
                    roundAnswers: {},
                    roundResults: {},
                    status: 'in_progress',
                    isDraw: false,
                    winnerId: null,
                    loserId: null,
                    createdAt: Date.now(),
                };

                match.duels.set(duelId, duel);
                a.activeDuelId = duelId;
                b.activeDuelId = duelId;
                break;
            }
        }
    }

    const finalAlive = Array.from(match.players.values()).filter((p) => !p.isEliminated);
    if (finalAlive.length <= 1 && match.status === 'active') {
        completeRoyaleMatch(match, 'last_survivor');
        await applyRoyaleRewardsToProfiles(match);
    }
}

function createMatchObject(params: {
    roomCode: string | null;
    hostId: string;
    subject: string;
    grade: string;
    curriculum: string;
    durationSec: number;
}): RoyaleMatch {
    const normGrade = normalizeGrade(params.grade);
    const normBoard = normalizeBoard(params.curriculum);
    const now = Date.now();
    return {
        id: `royale-${crypto.randomUUID()}`,
        roomCode: params.roomCode,
        hostId: params.hostId,
        subject: params.subject || 'Omni-Duel',
        grade: normGrade,
        gradeKey: normalizeGradeKey(normGrade),
        curriculum: normBoard,
        durationSec: Math.max(60, Math.min(600, params.durationSec || ROYALE_DEFAULT_DURATION_SEC)),
        status: 'waiting',
        characterOrder: shuffleArray([0, 1, 2, 3, 4]),
        spawnOrder: shuffleArray([0, 1, 2, 3, 4]),
        players: new Map(),
        loot: new Map(),
        duels: new Map(),
        lobbyAutoStartAt: now + ROYALE_LOBBY_COUNTDOWN_MS,
        startedAt: null,
        endsAt: null,
        createdAt: now,
        lastTickAt: now,
        updatedAt: now,
        finishReason: null,
        winnerId: null,
        rewardsApplied: false,
        rewardsByPlayer: {},
        updatedProfiles: {},
        simulationInFlight: null,
    };
}

export async function createRoyaleRoom(params: {
    userId: string;
    playerName: string;
    subject?: string;
    durationSec?: number;
    grade?: string;
    curriculum?: string;
}): Promise<any> {
    let code = String(Math.floor(100000 + Math.random() * 900000));
    while (royaleRooms.has(code)) {
        code = String(Math.floor(100000 + Math.random() * 900000));
    }

    const match = createMatchObject({
        roomCode: code,
        hostId: params.userId,
        subject: params.subject || 'Omni-Duel',
        grade: normalizeGrade(params.grade),
        curriculum: normalizeBoard(params.curriculum),
        durationSec: params.durationSec || ROYALE_DEFAULT_DURATION_SEC,
    });

    allocatePlayerSlot(match, params.userId, params.playerName, false);
    await persistRoyaleMatchSnapshot(match);

    return formatRoyaleMatch(match, params.userId);
}

export async function joinRoyaleRoom(params: {
    roomCode: string;
    userId: string;
    playerName: string;
    grade?: string;
}): Promise<any> {
    const code = params.roomCode.trim().toUpperCase();
    let matchId = royaleRooms.get(code);
    let match = matchId ? await loadOrRefreshRoyaleMatch(matchId) : null;
    if (!match) {
        match = await findWaitingRoyaleLobbyInDb(`${ROYALE_SUBJECT_PREFIX}${code}:%`);
    }
    if (!match) {
        throw new Error(`Battle Royale Room "${code}" not found.`);
    }
    if (match.status === 'completed') {
        throw new Error('This Battle Royale match has already ended.');
    }

    if (params.grade && normalizeGradeKey(params.grade) !== match.gradeKey) {
        throw new Error(
            `Class mismatch: This room is for ${match.grade} students, while your profile is ${normalizeGrade(params.grade)}.`
        );
    }

    if (!match.players.has(params.userId)) {
        if (match.status !== 'waiting') {
            throw new Error('This match has already started.');
        }
        allocatePlayerSlot(match, params.userId, params.playerName, false);
        match.lobbyAutoStartAt = Math.max(match.lobbyAutoStartAt ?? 0, Date.now() + ROYALE_LOBBY_COUNTDOWN_MS);
        if (match.players.size >= ROYALE_MAX_PLAYERS) {
            beginRoyaleMatch(match);
        }
        await persistRoyaleMatchSnapshot(match);
    }

    return formatRoyaleMatch(match, params.userId);
}

export async function quickJoinRoyale(params: {
    userId: string;
    playerName: string;
    subject?: string;
    durationSec?: number;
    grade?: string;
    curriculum?: string;
}): Promise<any> {
    const now = Date.now();
    const normGrade = normalizeGrade(params.grade);
    const playerGradeKey = normalizeGradeKey(normGrade);
    const normBoard = normalizeBoard(params.curriculum);
    const requestedSubject = params.subject || 'Omni-Duel';

    // Prune stale waiting lobbies & auto-start any expired lobbies
    for (const [mId, m] of royaleMatches.entries()) {
        if (m.status === 'waiting' && ensureMatchAutoStarted(m)) {
            await persistRoyaleMatchSnapshot(m);
            continue;
        }
        if (m.status === 'waiting' && !m.roomCode && now - m.createdAt > 300_000) {
            royaleMatches.delete(mId);
        }
    }

    // Match strictly inside the player's own Class bucket (e.g., Class 8 -> Room 1, Class 9 -> Room 2, Class 10 -> Room 3)
    let openMatch: RoyaleMatch | undefined;
    for (const m of royaleMatches.values()) {
        if (m.status === 'waiting' && !m.roomCode) {
            if (m.players.has(params.userId) && m.gradeKey === playerGradeKey) {
                openMatch = m;
                break;
            }
            if (m.gradeKey === playerGradeKey && m.players.size < ROYALE_MAX_PLAYERS) {
                openMatch = m;
                break;
            }
        }
    }

    if (!openMatch) {
        const dbWaiting = await findWaitingRoyaleLobbyInDb(`${ROYALE_SUBJECT_PREFIX}QUICK:${playerGradeKey}`);
        if (dbWaiting && dbWaiting.status === 'waiting' && dbWaiting.players.size < ROYALE_MAX_PLAYERS) {
            openMatch = dbWaiting;
        }
    }

    if (!openMatch) {
        openMatch = createMatchObject({
            roomCode: null,
            hostId: params.userId,
            subject: requestedSubject,
            grade: normGrade,
            curriculum: normBoard,
            durationSec: params.durationSec || ROYALE_DEFAULT_DURATION_SEC,
        });
    } else if (
        openMatch.subject.toLowerCase() !== requestedSubject.toLowerCase() &&
        !openMatch.subject.toLowerCase().includes('omni')
    ) {
        // Same-class players choosing different subjects share an Omni-Duel pool calibrated to their Class
        openMatch.subject = 'Omni-Duel';
    }

    const isNewJoiner = !openMatch.players.has(params.userId);
    allocatePlayerSlot(openMatch, params.userId, params.playerName, false);
    if (isNewJoiner && openMatch.status === 'waiting') {
        openMatch.lobbyAutoStartAt = Math.max(
            openMatch.lobbyAutoStartAt ?? 0,
            Date.now() + ROYALE_LOBBY_COUNTDOWN_MS
        );
    }
    if (openMatch.players.size >= ROYALE_MAX_PLAYERS) {
        beginRoyaleMatch(openMatch);
    }
    await persistRoyaleMatchSnapshot(openMatch);

    return formatRoyaleMatch(openMatch, params.userId);
}

export async function startRoyaleMatch(params: {
    matchId: string;
    userId?: string;
    fillWithBots?: boolean;
}): Promise<any> {
    const match = await loadOrRefreshRoyaleMatch(params.matchId);
    if (!match) throw new Error('Royale match not found.');

    if (match.status === 'waiting') {
        if (params.fillWithBots !== false) {
            fillBotsAndBeginRoyaleMatch(match);
        } else {
            beginRoyaleMatch(match);
        }
        await persistRoyaleMatchSnapshot(match);
    }

    return formatRoyaleMatch(match, params.userId);
}

/**
 * Pre-warms duel questions during the 10-second lobby countdown or between duels
 * so combat popups appear instantaneously when two explorers meet within 15m.
 */
export function warmupRoyaleQuestionPool(matchId: string, questionProvider: QuestionProviderFn): void {
    const match = royaleMatches.get(matchId);
    if (!match || match.questionWarmupPromise) return;
    if (Array.isArray(match.preloadedQuestionPool) && match.preloadedQuestionPool.length >= 6) return;

    match.questionWarmupPromise = (async () => {
        try {
            const fetched = await questionProvider(match.subject, match.grade, match.curriculum);
            if (!Array.isArray(fetched)) return;
            const valid = fetched.filter(
                (q) => q && typeof q.question === 'string' && Array.isArray(q.options) && q.options.length >= 4
            );
            if (!match.preloadedQuestionPool) match.preloadedQuestionPool = [];
            const seen = new Set(match.preloadedQuestionPool.map((q) => String(q.question || '').toLowerCase()));
            for (const q of valid) {
                const key = String(q.question).toLowerCase();
                if (!seen.has(key)) {
                    seen.add(key);
                    match.preloadedQuestionPool.push(q);
                }
            }
        } catch (_) {
            // Emergency fallback questions remain ready on duel creation
        } finally {
            match.questionWarmupPromise = null;
        }
    })();
}

export async function getRoyaleState(
    matchId: string,
    userId: string | undefined,
    questionProvider: QuestionProviderFn
): Promise<any> {
    const match = await loadOrRefreshRoyaleMatch(matchId, userId);
    if (!match) return null;
    await withMatchSimulationLock(match, async () => {
        const prevStatus = match.status;
        const prevDuelCount = match.duels.size;
        const startedNow = ensureMatchAutoStarted(match);
        await advanceMatchSimulation(match, questionProvider);
        if (startedNow || match.status === 'active' || prevStatus !== match.status) {
            const urgent = startedNow || prevStatus !== match.status || prevDuelCount !== match.duels.size;
            await persistRoyaleMatchSnapshot(match, urgent);
        }
    });
    return formatRoyaleMatch(match, userId);
}

export async function syncRoyalePlayer(
    params: {
        matchId: string;
        userId: string;
        x?: number;
        y?: number;
        vx?: number;
        vy?: number;
    },
    questionProvider: QuestionProviderFn
): Promise<any> {
    const match = await loadOrRefreshRoyaleMatch(params.matchId, params.userId);
    if (!match) throw new Error('Royale match not found.');

    await withMatchSimulationLock(match, async () => {
        const prevStatus = match.status;
        const prevDuelCount = match.duels.size;
        const startedNow = ensureMatchAutoStarted(match);
        const p = match.players.get(params.userId);
        if (p && !p.isEliminated && !p.inDuel && match.status === 'active') {
            if (typeof params.x === 'number' && typeof params.y === 'number') {
                const cx = Math.max(80, Math.min(ROYALE_WORLD_WIDTH - 80, params.x));
                const cy = Math.max(80, Math.min(ROYALE_WORLD_HEIGHT - 80, params.y));
                if (!isRoyalePointInWater(cx, cy)) {
                    p.x = cx;
                    p.y = cy;
                }
            }
            if (typeof params.vx === 'number') p.vx = params.vx;
            if (typeof params.vy === 'number') p.vy = params.vy;
            p.lastSeenAt = Date.now();
        }

        await advanceMatchSimulation(match, questionProvider);
        const urgent = startedNow || prevStatus !== match.status || prevDuelCount !== match.duels.size;
        await persistRoyaleMatchSnapshot(match, urgent);
    });

    return formatRoyaleMatch(match, params.userId);
}

export async function collectRoyaleLoot(params: {
    matchId: string;
    userId: string;
    lootId: string;
}): Promise<any> {
    const match = await loadOrRefreshRoyaleMatch(params.matchId, params.userId);
    if (!match) throw new Error('Royale match not found.');
    if (match.status !== 'active') return { collected: false, match: formatRoyaleMatch(match, params.userId) };

    const p = match.players.get(params.userId);
    const item = match.loot.get(params.lootId);
    if (!p || p.isEliminated || !item || item.collectedBy) {
        return { collected: false, match: formatRoyaleMatch(match, params.userId) };
    }

    // Generous pickup verification radius (110px) to absorb slight latency
    if (Math.hypot(item.x - p.x, item.y - p.y) > 130) {
        return { collected: false, match: formatRoyaleMatch(match, params.userId) };
    }

    applyLootToPlayer(match, p, item);
    await persistRoyaleMatchSnapshot(match);
    return {
        collected: true,
        item,
        match: formatRoyaleMatch(match, params.userId),
    };
}

export async function submitRoyaleDuelRound(params: {
    matchId: string;
    duelId: string;
    userId: string;
    roundIndex: number;
    selectedIndex: number;
    timeTakenMs: number;
}): Promise<any> {
    const match = await loadOrRefreshRoyaleMatch(params.matchId, params.userId);
    if (!match) throw new Error('Royale match not found.');

    const duel = match.duels.get(params.duelId);
    if (!duel) throw new Error('Royale duel not found.');

    const r = Number(params.roundIndex) || 0;
    const uId = params.userId;

    if (uId !== duel.challengerId && uId !== duel.targetId) {
        throw new Error('You are not a combatant in this duel.');
    }

    if (duel.status === 'completed' || duel.roundResults[r] || r < 0 || r >= (duel.questions.length || 3)) {
        return {
            waitingForOpponent: false,
            duel: buildDuelResultForUser(duel, uId),
            match: formatRoyaleMatch(match, uId),
        };
    }

    // Strict lockstep guard: prevent a faster client from submitting a future round before the shared round completes
    if (r > duel.currentRound) {
        return {
            waitingForOpponent: true,
            duel: buildDuelResultForUser(duel, uId),
            match: formatRoyaleMatch(match, uId),
        };
    }

    duel.roundAnswers[r] = duel.roundAnswers[r] || {};
    duel.roundAnswers[r][uId] = {
        selectedIndex: Number(params.selectedIndex),
        timeTakenMs: Number(params.timeTakenMs) || 3500,
    };

    const oppId = uId === duel.challengerId ? duel.targetId : duel.challengerId;
    const opp = match.players.get(oppId);

    if (opp?.isBot) {
        const q = duel.questions[r];
        const correctIdx = typeof q?.correct_index === 'number' ? q.correct_index : 0;
        const botCorrect = Math.random() < 0.65;
        const wrongChoices = [0, 1, 2, 3].filter((idx) => idx !== correctIdx);
        const botChoice = botCorrect ? correctIdx : wrongChoices[Math.floor(Math.random() * wrongChoices.length)];
        const botTime = 2200 + Math.floor(Math.random() * 4400);
        duel.roundAnswers[r][oppId] = {
            selectedIndex: botChoice,
            timeTakenMs: botTime,
        };
        resolveRoyaleDuelRound(match, duel, r);
        if (match.status === 'completed') {
            await applyRoyaleRewardsToProfiles(match);
        }
        await persistRoyaleMatchSnapshot(match);
        return {
            waitingForOpponent: false,
            duel: buildDuelResultForUser(duel, uId),
            match: formatRoyaleMatch(match, uId),
        };
    }

    // Real human-vs-human duel
    if (duel.roundAnswers[r][duel.challengerId] && duel.roundAnswers[r][duel.targetId]) {
        resolveRoyaleDuelRound(match, duel, r);
        if (match.status === 'completed') {
            await applyRoyaleRewardsToProfiles(match);
        }
        await persistRoyaleMatchSnapshot(match);
        return {
            waitingForOpponent: false,
            duel: buildDuelResultForUser(duel, uId),
            match: formatRoyaleMatch(match, uId),
        };
    }

    await persistRoyaleMatchSnapshot(match);
    return {
        waitingForOpponent: true,
        duel: buildDuelResultForUser(duel, uId),
        match: formatRoyaleMatch(match, uId),
    };
}

export async function getRoyaleDuelState(
    matchId: string,
    duelId: string,
    userId: string | undefined,
    questionProvider: QuestionProviderFn
): Promise<any> {
    const match = await loadOrRefreshRoyaleMatch(matchId, userId);
    if (!match) return null;
    await withMatchSimulationLock(match, async () => {
        await advanceMatchSimulation(match, questionProvider);
        await persistRoyaleMatchSnapshot(match);
    });
    const duel = match.duels.get(duelId);
    if (!duel) return null;
    return {
        duel: buildDuelResultForUser(duel, userId),
        match: formatRoyaleMatch(match, userId),
    };
}

export async function leaveRoyaleMatch(matchId: string, userId?: string): Promise<any> {
    const match = await loadOrRefreshRoyaleMatch(matchId, userId);
    if (!match) throw new Error('Royale match not found.');

    if (match.status === 'completed') {
        await applyRoyaleRewardsToProfiles(match);
        await persistRoyaleMatchSnapshot(match);
        return formatRoyaleMatch(match, userId);
    }

    const now = Date.now();
    const caller = userId ? match.players.get(userId) : undefined;
    if (caller) {
        if (!caller.isEliminated) {
            caller.isEliminated = true;
            caller.eliminatedAt = now;
        }
        if (caller.activeDuelId) {
            const d = match.duels.get(caller.activeDuelId);
            if (d && d.status !== 'completed') {
                const oppId = d.challengerId === caller.id ? d.targetId : d.challengerId;
                const opp = match.players.get(oppId);
                d.status = 'completed';
                d.isDraw = false;
                d.winnerId = oppId;
                d.loserId = caller.id;
                if (opp) {
                    opp.inDuel = false;
                    opp.activeDuelId = null;
                    opp.graceUntil = now + 5000;
                }
            }
        }
        caller.inDuel = false;
        caller.activeDuelId = null;
        caller.vx = 0;
        caller.vy = 0;
    }

    const remainingAlive = Array.from(match.players.values()).filter((p) => !p.isEliminated);
    const remainingHumans = remainingAlive.filter((p) => !p.isBot);
    const timerExpired = Boolean(match.endsAt && now >= match.endsAt);

    // Only complete the shared match when no alive humans remain, <=1 survivor remains, or timer expired
    if (remainingHumans.length === 0 || remainingAlive.length <= 1 || timerExpired) {
        completeRoyaleMatch(match, remainingAlive.length <= 1 && !timerExpired ? 'last_survivor' : 'timer_expired');
        await applyRoyaleRewardsToProfiles(match);
        await persistRoyaleMatchSnapshot(match);
        return formatRoyaleMatch(match, userId);
    }

    // Other real players are still active on the map: keep match active and only settle caller's earned loot rewards
    if (caller && !match.rewardsByPlayer[caller.id]) {
        const sortedNow = Array.from(match.players.values()).sort(compareStandings);
        const rank = Math.max(1, sortedNow.findIndex((p) => p.id === caller.id) + 1);
        const totalCoinsEarned = caller.coins + 15;
        const totalXpEarned = caller.xp + 20;
        match.rewardsByPlayer[caller.id] = {
            rank,
            isWinner: false,
            lootCoins: caller.coins,
            lootXp: caller.xp,
            bonusCoins: 15,
            bonusXp: 20,
            totalCoinsEarned,
            totalXpEarned,
            eliminations: caller.eliminations,
        };
        await persistSinglePlayerProfileDelta(match, caller, totalCoinsEarned, totalXpEarned);
    }

    await persistRoyaleMatchSnapshot(match);
    return formatRoyaleMatch(match, userId);
}

export async function finishRoyaleMatch(matchId: string, userId?: string, forceComplete = false): Promise<any> {
    const match = await loadOrRefreshRoyaleMatch(matchId, userId);
    if (!match) throw new Error('Royale match not found.');
    if (!forceComplete && userId && match.status === 'active') {
        const otherAliveHumans = Array.from(match.players.values()).filter(
            (p) => !p.isBot && !p.isEliminated && p.id !== userId
        );
        if (otherAliveHumans.length > 0) {
            return leaveRoyaleMatch(matchId, userId);
        }
    }
    if (match.status !== 'completed') {
        completeRoyaleMatch(match, 'timer_expired');
    }
    await applyRoyaleRewardsToProfiles(match);
    await persistRoyaleMatchSnapshot(match);
    return formatRoyaleMatch(match, userId);
}
