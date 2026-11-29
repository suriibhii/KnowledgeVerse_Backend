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
import { pvp_stats, duel } from '../../data/model/pvp.js';
import { user } from '../../data/model/user.js';
import { eq, and, or, desc, inArray } from 'drizzle-orm';
import crypto from 'crypto';
import { getProfile } from './user.js';
import { normalizeBoard, normalizeGrade, normalizeGradeKey } from './class.js';

// In-Memory state caches for low-latency real-time battle sync
const sessions = new Map<string, any>();
const activeRooms = new Map<string, any>();
const challenges = new Map<string, any>();
const consumedChallenges = new Set<string>();
const userStatsMap = new Map<string, any>();

// Real-time matchmaking queue & matched handoff buffer
const matchmakingQueue = new Map<string, {
    userId: string;
    playerName: string;
    subject: string;
    stake: number;
    ranked: boolean;
    grade: string;
    gradeKey: string;
    curriculum: string;
    questions: any[];
    joinedAt: number;
}>();
const pendingMatchedSessions = new Map<string, any>();

const ROUND_TIMEOUT_MS = 12_000;
const ROUND_GRACE_MS = 4_000;
const HUMAN_MATCHMAKE_WAIT_MS = 10_000;

export function calculatePvPTier(rating: number): string {
    if (rating >= 1900) return 'Grand Archmage';
    if (rating >= 1700) return 'Diamond Arcanist';
    if (rating >= 1500) return 'Platinum Sorcerer';
    if (rating >= 1300) return 'Gold Mage';
    if (rating >= 1100) return 'Silver Adept';
    return 'Bronze Scholar';
}

export function createAiOpponent(subject: string, playerRating: number = 1100): any {
    const aiScholars = [
        { id: 'ai-valerius', name: 'Archmage Valerius', title: `${subject} Grandmaster`, avatar: '1', color: '#70D6FF', ratingOffset: 25 },
        { id: 'ai-lyra', name: 'Sorceress Lyra', title: `${subject} Prodigy`, avatar: '2', color: '#DEB7FF', ratingOffset: -15 },
        { id: 'ai-roland', name: 'Alchemist Roland', title: `${subject} Tactician`, avatar: '3', color: '#82C0A0', ratingOffset: 10 },
        { id: 'ai-cynthia', name: 'Sage Cynthia', title: `${subject} Arbiter`, avatar: '4', color: '#FAB387', ratingOffset: 5 },
    ];
    const chosen = aiScholars[Math.floor(Math.random() * aiScholars.length)];
    const rating = Math.max(950, playerRating + chosen.ratingOffset);
    return {
        id: chosen.id,
        name: chosen.name,
        title: chosen.title,
        avatar: chosen.avatar,
        color: chosen.color,
        rating,
        tier: calculatePvPTier(rating),
    };
}

async function buildCombatantFromUser(
    userId: string,
    fallbackName?: string,
    fallbackColor: string = '#F2CA50'
): Promise<any> {
    let name = (fallbackName || '').trim();
    let level = 1;
    let avatarIndex = 0;
    let rating = 1100;
    let tier = calculatePvPTier(rating);

    try {
        const [profile, stats] = await Promise.all([
            isValidUuid(userId) ? getProfile(userId).catch(() => null) : Promise.resolve(null),
            getUserPvPStats(userId).catch(() => null),
        ]);

        if (profile) {
            if (!name || name === 'Explorer' || name === 'Duelist') {
                name = profile.name || name;
            }
            level = Number(profile.level) || 1;
            avatarIndex = parseInt(String(profile.avatar_id ?? '0'), 10) || 0;
        }
        if (stats) {
            rating = Number(stats.rating) || 1100;
            tier = stats.tier || calculatePvPTier(rating);
        }
    } catch (_) {}

    if (!name) name = 'Scholar Duelist';

    return {
        id: userId,
        name,
        title: 'Academy Duelist',
        avatar_initial: name.substring(0, 1).toUpperCase(),
        avatar_color: fallbackColor,
        avatar_index: avatarIndex,
        level,
        rating,
        tier,
        is_bot: false,
        hp: 1000,
        score: 0,
        correct_count: 0,
        avg_time_ms: 0,
        total_time_ms: 0,
        answered_rounds: 0,
    };
}

function buildAiCombatant(ai: any, subject: string): any {
    return {
        id: ai.id,
        name: ai.name,
        title: ai.title || `${subject} Scholar`,
        avatar_initial: ai.name.substring(0, 1).toUpperCase(),
        avatar_color: ai.color || '#70D6FF',
        avatar_index: parseInt(String(ai.avatar || '1'), 10) || 1,
        level: 10,
        rating: ai.rating,
        tier: ai.tier || calculatePvPTier(ai.rating),
        is_bot: true,
        hp: 1000,
        score: 0,
        correct_count: 0,
        avg_time_ms: 0,
        total_time_ms: 0,
        answered_rounds: 0,
    };
}

function buildPersonalRoundResult(neutralResult: any, forUserId?: string): any {
    if (!neutralResult) return null;
    const playersMap = neutralResult.players || {};
    const playerIds = Object.keys(playersMap);
    const myId = forUserId && playersMap[forUserId] ? forUserId : (playerIds[0] || '');
    const oppId = playerIds.find(id => id !== myId) || '';

    const me = playersMap[myId] || {};
    const opp = playersMap[oppId] || {};

    return {
        round: neutralResult.round_index,
        round_index: neutralResult.round_index,
        user_id: myId,
        is_correct: Boolean(me.is_correct),
        isCorrect: Boolean(me.is_correct),
        selected_index: me.selected_index ?? -1,
        damage_dealt: me.damage_dealt ?? 0,
        score_awarded: me.score_awarded ?? 0,
        time_taken_ms: me.time_taken_ms ?? 0,
        opponent_id: oppId,
        opponent_is_correct: Boolean(opp.is_correct),
        opponentCorrect: Boolean(opp.is_correct),
        opponent_selected_index: opp.selected_index ?? -1,
        opponent_damage_dealt: opp.damage_dealt ?? 0,
        opponent_score_awarded: opp.score_awarded ?? 0,
        opponent_time_ms: opp.time_taken_ms ?? 0,
        correct_answer_index: neutralResult.correct_index,
        is_match_over: Boolean(neutralResult.is_match_over),
    };
}

function formatSessionResponse(session: any, forUserId?: string): any {
    if (!session) return null;
    const latestRoundIdx = session.current_round > 0 ? session.current_round - 1 : -1;
    const latestNeutral = latestRoundIdx >= 0 ? session.round_results?.[latestRoundIdx] : null;
    const formattedRoundResults: Record<string, any> = {};

    if (session.round_results) {
        for (const [idx, neutral] of Object.entries(session.round_results)) {
            formattedRoundResults[idx] = buildPersonalRoundResult(neutral, forUserId);
        }
    }

    return {
        id: session.id,
        roomCode: session.roomCode || null,
        challenger_id: session.challenger_id,
        challenger_name: session.challenger_name,
        target_id: session.target_id,
        target_name: session.target_name,
        subject: session.subject,
        grade: session.grade || 'Class 10',
        curriculum: session.curriculum || 'CBSE',
        building_id: session.building_id || 'arena',
        stake_coins: session.stake_coins ?? 50,
        is_ranked: session.is_ranked !== false,
        is_bot_match: Boolean(session.isBotMatch),
        isBotMatch: Boolean(session.isBotMatch),
        total_rounds: (session.questions || []).length || 5,
        current_round: session.current_round || 0,
        status: session.status || 'in_progress',
        round_started_at: session.round_started_at || Date.now(),
        challenger_score: session.challenger_score || 0,
        target_score: session.target_score || 0,
        winner_id: session.winner_id ?? null,
        is_draw: Boolean(session.is_draw),
        combatants: session.combatants || {},
        questions: session.questions || [],
        round_results: formattedRoundResults,
        last_round_result: latestNeutral ? buildPersonalRoundResult(latestNeutral, forUserId) : null,
        rewards: session.rewards || null,
        created_at: session.created_at,
    };
}

function computeRoundPerformance(selectedIndex: number, correctIndex: number, timeTakenMs: number) {
    const isCorrect = selectedIndex === correctIndex;
    const clampedMs = Math.max(250, Math.min(ROUND_TIMEOUT_MS, Number(timeTakenMs) || 3500));
    if (!isCorrect) {
        return { isCorrect: false, scoreAwarded: 0, damageDealt: 0, timeTakenMs: clampedMs };
    }
    const speedRatio = Math.max(0, 1 - clampedMs / ROUND_TIMEOUT_MS);
    const speedBonus = Math.round(200 * speedRatio);
    const scoreAwarded = 100 + speedBonus;
    const damageDealt = 200 + Math.round(80 * speedRatio);
    return { isCorrect: true, scoreAwarded, damageDealt, timeTakenMs: clampedMs };
}

function resolveRound(session: any, roundIndex: number): any {
    if (session.round_results?.[roundIndex]) {
        return session.round_results[roundIndex];
    }

    const q = (session.questions || [])[roundIndex];
    const correctIndex = typeof q?.correct_index === 'number' ? q.correct_index : 0;
    const p1Id = session.challenger_id;
    const p2Id = session.target_id || session.opponent_id;
    const p1 = session.combatants[p1Id];
    const p2 = session.combatants[p2Id];

    const answersForRound = session.round_answers?.[roundIndex] || {};
    const a1 = answersForRound[p1Id] || { selected_index: -1, time_taken_ms: ROUND_TIMEOUT_MS };
    const a2 = answersForRound[p2Id] || { selected_index: -1, time_taken_ms: ROUND_TIMEOUT_MS };

    const perf1 = computeRoundPerformance(a1.selected_index, correctIndex, a1.time_taken_ms);
    const perf2 = computeRoundPerformance(a2.selected_index, correctIndex, a2.time_taken_ms);

    if (p1 && p2) {
        p1.hp = Math.max(0, (p1.hp ?? 1000) - perf2.damageDealt);
        p2.hp = Math.max(0, (p2.hp ?? 1000) - perf1.damageDealt);

        p1.score = (p1.score ?? 0) + perf1.scoreAwarded;
        p2.score = (p2.score ?? 0) + perf2.scoreAwarded;

        if (perf1.isCorrect) p1.correct_count = (p1.correct_count ?? 0) + 1;
        if (perf2.isCorrect) p2.correct_count = (p2.correct_count ?? 0) + 1;

        p1.total_time_ms = (p1.total_time_ms ?? 0) + perf1.timeTakenMs;
        p1.answered_rounds = (p1.answered_rounds ?? 0) + 1;
        p1.avg_time_ms = Math.round(p1.total_time_ms / p1.answered_rounds);

        p2.total_time_ms = (p2.total_time_ms ?? 0) + perf2.timeTakenMs;
        p2.answered_rounds = (p2.answered_rounds ?? 0) + 1;
        p2.avg_time_ms = Math.round(p2.total_time_ms / p2.answered_rounds);

        session.challenger_score = p1.score;
        session.target_score = p2.score;
    }

    session.current_round = roundIndex + 1;
    session.round_started_at = Date.now();

    const totalQuestions = (session.questions || []).length || 5;
    const isKnockout = (p1?.hp ?? 1000) <= 0 || (p2?.hp ?? 1000) <= 0;
    const isMatchOver = isKnockout || session.current_round >= totalQuestions;

    if (isMatchOver) {
        session.status = 'completed';
        if (p1 && p2) {
            if (p1.hp === p2.hp) {
                if (p1.score === p2.score) {
                    session.is_draw = true;
                    session.winner_id = null;
                } else {
                    session.is_draw = false;
                    session.winner_id = p1.score > p2.score ? p1.id : p2.id;
                }
            } else {
                session.is_draw = false;
                session.winner_id = p1.hp > p2.hp ? p1.id : p2.id;
            }
        }
    }

    const neutralResult = {
        round_index: roundIndex,
        correct_index: correctIndex,
        is_match_over: isMatchOver,
        players: {
            [p1Id]: {
                selected_index: a1.selected_index,
                is_correct: perf1.isCorrect,
                damage_dealt: perf1.damageDealt,
                score_awarded: perf1.scoreAwarded,
                time_taken_ms: perf1.timeTakenMs,
            },
            [p2Id]: {
                selected_index: a2.selected_index,
                is_correct: perf2.isCorrect,
                damage_dealt: perf2.damageDealt,
                score_awarded: perf2.scoreAwarded,
                time_taken_ms: perf2.timeTakenMs,
            },
        },
    };

    session.round_results = session.round_results || {};
    session.round_results[roundIndex] = neutralResult;
    return neutralResult;
}

function checkGraceTimeoutForSession(session: any): void {
    if (!session || session.isBotMatch || session.status === 'completed') return;
    const r = session.current_round || 0;
    if (session.round_results?.[r]) return;
    const answers = session.round_answers?.[r];
    if (!answers) return;

    const p1Id = session.challenger_id;
    const p2Id = session.target_id || session.opponent_id;
    const p1Done = Boolean(answers[p1Id]);
    const p2Done = Boolean(answers[p2Id]);

    if (p1Done !== p2Done) {
        const elapsed = Date.now() - (session.round_started_at || Date.now());
        if (elapsed >= ROUND_TIMEOUT_MS + ROUND_GRACE_MS) {
            if (!p1Done) answers[p1Id] = { selected_index: -1, time_taken_ms: ROUND_TIMEOUT_MS };
            if (!p2Done) answers[p2Id] = { selected_index: -1, time_taken_ms: ROUND_TIMEOUT_MS };
            resolveRound(session, r);
        }
    }
}

async function createSharedSession(params: {
    id?: string;
    roomCode?: string;
    challengerId: string;
    challengerName?: string;
    targetId: string | null;
    targetName?: string;
    subject: string;
    grade?: string;
    curriculum?: string;
    stakeCoins: number;
    isRanked: boolean;
    isBotMatch: boolean;
    questions: any[];
    persistToDb?: boolean;
}): Promise<any> {
    const sessionId = params.id || crypto.randomUUID();
    const p1Combatant = await buildCombatantFromUser(params.challengerId, params.challengerName, '#F2CA50');
    let p2Combatant: any;
    let opponentId: string;

    if (params.isBotMatch || !params.targetId) {
        const ai = createAiOpponent(params.subject, p1Combatant.rating);
        p2Combatant = buildAiCombatant(ai, params.subject);
        opponentId = p2Combatant.id;
    } else {
        opponentId = params.targetId;
        p2Combatant = await buildCombatantFromUser(opponentId, params.targetName, '#70D6FF');
    }

    const session = {
        id: sessionId,
        roomCode: params.roomCode || null,
        challenger_id: params.challengerId,
        challenger_name: p1Combatant.name,
        target_id: params.isBotMatch ? null : opponentId,
        opponent_id: opponentId,
        target_name: p2Combatant.name,
        subject: params.subject,
        grade: normalizeGrade(params.grade),
        curriculum: normalizeBoard(params.curriculum),
        building_id: 'arena',
        stake_coins: params.stakeCoins,
        is_ranked: params.isRanked,
        status: 'in_progress',
        current_round: 0,
        round_started_at: Date.now(),
        challenger_score: 0,
        target_score: 0,
        winner_id: null,
        is_draw: false,
        questions: Array.isArray(params.questions) ? params.questions : [],
        combatants: {
            [params.challengerId]: p1Combatant,
            [opponentId]: p2Combatant,
        },
        round_answers: {} as Record<number, Record<string, any>>,
        round_results: {} as Record<number, any>,
        isBotMatch: params.isBotMatch,
        rewardsApplied: false,
        rewards: null,
        created_at: new Date().toISOString(),
    };

    sessions.set(sessionId, session);

    if (params.persistToDb !== false && isValidUuid(params.challengerId)) {
        const dbTargetId = !params.isBotMatch && isValidUuid(opponentId) ? opponentId : null;
        if (canUseSupabase()) {
            try {
                await withTimeout(
                    supabase.from('duel').upsert({
                        id: sessionId,
                        challenger_id: params.challengerId,
                        target_id: dbTargetId,
                        subject: params.subject,
                        status: 'active',
                        challenger_score: 0,
                        target_score: 0,
                        questions: session.questions,
                    }),
                    1500
                );
                recordSupabaseSuccess();
            } catch (e) {
                recordSupabaseFailure(e);
            }
        } else if (canUseDrizzle()) {
            try {
                await withTimeout(
                    db.insert(duel).values({
                        id: sessionId,
                        challenger_id: params.challengerId,
                        target_id: dbTargetId,
                        subject: params.subject,
                        status: 'active',
                        questions: session.questions,
                    }).onConflictDoNothing(),
                    1500
                );
                recordDrizzleSuccess();
            } catch (e: any) {
                recordDrizzleFailure(e);
            }
        }
    }

    return session;
}

export async function createDuelChallenge(
    challengerId: string,
    challengedId: string,
    buildingId: string,
    subject: string,
    stakeCoins: number,
    challengerName?: string,
    challengedName?: string
): Promise<any> {
    if (challengerId === challengedId) {
        throw new Error('You cannot challenge yourself to a duel.');
    }

    let resolvedChallengerName = challengerName;
    let resolvedChallengedName = challengedName;

    if ((!resolvedChallengerName || resolvedChallengerName === 'Challenger') && isValidUuid(challengerId)) {
        const p = await getProfile(challengerId).catch(() => null);
        if (p?.name) resolvedChallengerName = p.name;
    }
    if ((!resolvedChallengedName || resolvedChallengedName === 'Friend') && isValidUuid(challengedId)) {
        const p = await getProfile(challengedId).catch(() => null);
        if (p?.name) resolvedChallengedName = p.name;
    }

    const challengeId = crypto.randomUUID();
    const newChallenge = {
        id: challengeId,
        challenger_id: challengerId,
        target_id: challengedId,
        challenged_id: challengedId,
        building_id: buildingId,
        subject: subject || 'Mathematics',
        stake_coins: Number(stakeCoins) >= 0 ? Number(stakeCoins) : 50,
        challenger_name: resolvedChallengerName || 'Explorer',
        challenged_name: resolvedChallengedName || 'Opponent',
        status: 'pending',
        session_id: null as string | null,
        created_at: new Date().toISOString(),
    };

    challenges.set(challengeId, newChallenge);

    if (isValidUuid(challengerId) && isValidUuid(challengedId)) {
        if (canUseSupabase()) {
            try {
                const { error } = await withTimeout(
                    supabase.from('duel').insert({
                        id: challengeId,
                        challenger_id: challengerId,
                        target_id: challengedId,
                        subject: newChallenge.subject,
                        status: 'pending',
                        challenger_score: 0,
                        target_score: 0,
                        questions: [],
                    }),
                    1500
                );
                if (!error) recordSupabaseSuccess();
            } catch (e) {
                recordSupabaseFailure(e);
            }
        } else if (canUseDrizzle()) {
            try {
                await withTimeout(
                    db.insert(duel).values({
                        id: challengeId,
                        challenger_id: challengerId,
                        target_id: challengedId,
                        subject: newChallenge.subject,
                        status: 'pending',
                        questions: [],
                    }),
                    1500
                );
                recordDrizzleSuccess();
            } catch (e: any) {
                recordDrizzleFailure(e);
            }
        }
    }

    return newChallenge;
}

export async function matchmakePvP(
    uId: string,
    subject: string,
    stake: number,
    ranked: boolean,
    questions: any[],
    playerName: string,
    grade: string = 'Class 10',
    curriculum: string = 'CBSE'
): Promise<any> {
    const normGrade = normalizeGrade(grade);
    const normGradeKey = normalizeGradeKey(normGrade);
    const normBoard = normalizeBoard(curriculum);

    // 1. Practice Mode -> Instant AI Scholar match
    if (!ranked) {
        const session = await createSharedSession({
            challengerId: uId,
            challengerName: playerName,
            targetId: null,
            subject,
            grade: normGrade,
            curriculum: normBoard,
            stakeCoins: 0,
            isRanked: false,
            isBotMatch: true,
            questions,
        });
        return {
            session: formatSessionResponse(session, uId),
            opponent: session.combatants[session.opponent_id],
            matchedWithAI: true,
            waiting: false,
        };
    }

    // 2. Check if another human already paired with this waiting user
    if (pendingMatchedSessions.has(uId)) {
        const matched = pendingMatchedSessions.get(uId);
        pendingMatchedSessions.delete(uId);
        matchmakingQueue.delete(uId);
        return {
            session: formatSessionResponse(matched, uId),
            opponent: matched.combatants[matched.challenger_id === uId ? matched.opponent_id : matched.challenger_id],
            matchedWithAI: false,
            waiting: false,
        };
    }

    // 3. Prune stale queue entries (> 45s without poll)
    const now = Date.now();
    for (const [qId, qEntry] of matchmakingQueue.entries()) {
        if (now - qEntry.joinedAt > 45_000) {
            matchmakingQueue.delete(qId);
        }
    }

    // 4. Look for another human player in the SAME CLASS seeking a compatible subject
    const normSub = subject.toLowerCase();
    const isOmni = normSub.includes('omni') || normSub.includes('all');
    let partnerEntry: any = null;

    for (const [qId, qEntry] of matchmakingQueue.entries()) {
        if (qId === uId) continue;
        // Strict fair-play isolation: different classes must never be matched into the same room
        if (qEntry.gradeKey !== normGradeKey) continue;
        const entryOmni = qEntry.subject.toLowerCase().includes('omni') || qEntry.subject.toLowerCase().includes('all');
        if (qEntry.subject.toLowerCase() === normSub || isOmni || entryOmni) {
            partnerEntry = qEntry;
            break;
        }
    }

    if (partnerEntry) {
        matchmakingQueue.delete(partnerEntry.userId);
        matchmakingQueue.delete(uId);

        const matchSubject = isOmni && !partnerEntry.subject.toLowerCase().includes('omni')
            ? partnerEntry.subject
            : subject;
        const matchQuestions = (questions && questions.length >= 5) ? questions : partnerEntry.questions;
        const agreedStake = Math.min(stake, partnerEntry.stake);

        const session = await createSharedSession({
            challengerId: partnerEntry.userId,
            challengerName: partnerEntry.playerName,
            targetId: uId,
            targetName: playerName,
            subject: matchSubject,
            grade: normGrade,
            curriculum: normBoard,
            stakeCoins: agreedStake,
            isRanked: true,
            isBotMatch: false,
            questions: matchQuestions,
        });

        // Deliver the same shared session to the waiting partner on their next poll
        pendingMatchedSessions.set(partnerEntry.userId, session);

        return {
            session: formatSessionResponse(session, uId),
            opponent: session.combatants[partnerEntry.userId],
            matchedWithAI: false,
            waiting: false,
        };
    }

    // 5. No human found yet — enqueue and wait up to HUMAN_MATCHMAKE_WAIT_MS
    let existing = matchmakingQueue.get(uId);
    if (!existing) {
        existing = {
            userId: uId,
            playerName: playerName || 'Explorer',
            subject,
            stake,
            ranked: true,
            grade: normGrade,
            gradeKey: normGradeKey,
            curriculum: normBoard,
            questions,
            joinedAt: now,
        };
        matchmakingQueue.set(uId, existing);
    } else {
        existing.playerName = playerName || existing.playerName;
        existing.subject = subject;
        existing.stake = stake;
        existing.grade = normGrade;
        existing.gradeKey = normGradeKey;
        existing.curriculum = normBoard;
    }

    if (now - existing.joinedAt < HUMAN_MATCHMAKE_WAIT_MS) {
        return {
            session: null,
            matchedWithAI: false,
            waiting: true,
        };
    }

    // 6. After wait window with no human player, match with competitive AI Scholar
    matchmakingQueue.delete(uId);
    const aiSession = await createSharedSession({
        challengerId: uId,
        challengerName: playerName,
        targetId: null,
        subject,
        grade: normGrade,
        curriculum: normBoard,
        stakeCoins: stake,
        isRanked: true,
        isBotMatch: true,
        questions,
    });

    return {
        session: formatSessionResponse(aiSession, uId),
        opponent: aiSession.combatants[aiSession.opponent_id],
        matchedWithAI: true,
        waiting: false,
    };
}

export function cancelMatchmaking(userId: string): void {
    matchmakingQueue.delete(userId);
    pendingMatchedSessions.delete(userId);
    for (const [, s] of sessions.entries()) {
        if (s.challenger_id === userId && s.status === 'waiting') {
            s.status = 'cancelled';
        }
    }
}

export async function getPvPSession(sessionId: string, forUserId?: string): Promise<any> {
    let session = sessions.get(sessionId);

    if (!session && isValidUuid(sessionId)) {
        let dbRow: any = null;
        if (canUseSupabase()) {
            try {
                const { data, error } = await withTimeout(
                    supabase.from('duel').select('*').eq('id', sessionId).limit(1),
                    1500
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
                const [row] = await withTimeout(db.select().from(duel).where(eq(duel.id, sessionId)).limit(1), 1500);
                if (row) {
                    dbRow = row;
                    recordDrizzleSuccess();
                }
            } catch (e: any) {
                recordDrizzleFailure(e);
            }
        }

        if (dbRow) {
            const p1 = await buildCombatantFromUser(dbRow.challenger_id, undefined, '#F2CA50');
            const isBot = !dbRow.target_id;
            const p2 = isBot
                ? buildAiCombatant(createAiOpponent(dbRow.subject, p1.rating), dbRow.subject)
                : await buildCombatantFromUser(dbRow.target_id, undefined, '#70D6FF');

            session = {
                id: dbRow.id,
                challenger_id: dbRow.challenger_id,
                challenger_name: p1.name,
                target_id: dbRow.target_id,
                opponent_id: p2.id,
                target_name: p2.name,
                subject: dbRow.subject,
                building_id: 'arena',
                stake_coins: 50,
                is_ranked: true,
                status: dbRow.status === 'completed' ? 'completed' : 'in_progress',
                current_round: 0,
                round_started_at: Date.now(),
                challenger_score: dbRow.challenger_score || 0,
                target_score: dbRow.target_score || 0,
                questions: Array.isArray(dbRow.questions) ? dbRow.questions : [],
                combatants: {
                    [dbRow.challenger_id]: p1,
                    [p2.id]: p2,
                },
                round_answers: {},
                round_results: {},
                isBotMatch: isBot,
                rewardsApplied: dbRow.status === 'completed',
                created_at: dbRow.created_at,
            };
            sessions.set(sessionId, session);
        }
    }

    if (!session) return null;

    checkGraceTimeoutForSession(session);
    return formatSessionResponse(session, forUserId);
}

export async function submitPvPRound(submission: {
    user_id: string;
    session_id: string;
    round_index: number;
    selected_index: number;
    time_taken_ms: number;
}): Promise<any> {
    let session = sessions.get(submission.session_id);
    if (!session) {
        await getPvPSession(submission.session_id, submission.user_id);
        session = sessions.get(submission.session_id);
    }

    if (!session) {
        throw new Error('PvP session not found or has expired.');
    }

    const r = submission.round_index;
    const uId = submission.user_id;

    // Ensure round_results already computed is returned idempotently
    if (session.round_results?.[r]) {
        return {
            waitingForOpponent: false,
            session: formatSessionResponse(session, uId),
            roundResult: buildPersonalRoundResult(session.round_results[r], uId),
        };
    }

    session.round_answers = session.round_answers || {};
    session.round_answers[r] = session.round_answers[r] || {};
    session.round_answers[r][uId] = {
        selected_index: submission.selected_index,
        time_taken_ms: submission.time_taken_ms,
    };

    if (session.isBotMatch) {
        const q = (session.questions || [])[r];
        const correctIndex = typeof q?.correct_index === 'number' ? q.correct_index : 0;
        const aiAccuracy = session.is_ranked ? 0.72 : 0.60;
        const aiCorrect = Math.random() < aiAccuracy;
        const wrongChoices = [0, 1, 2, 3].filter(i => i !== correctIndex);
        const aiSelected = aiCorrect
            ? correctIndex
            : wrongChoices[Math.floor(Math.random() * wrongChoices.length)];
        const aiTimeMs = 2000 + Math.floor(Math.random() * 4500);

        session.round_answers[r][session.opponent_id] = {
            selected_index: aiSelected,
            time_taken_ms: aiTimeMs,
        };

        const neutral = resolveRound(session, r);
        return {
            waitingForOpponent: false,
            session: formatSessionResponse(session, uId),
            roundResult: buildPersonalRoundResult(neutral, uId),
        };
    }

    // Real 2-player match: wait until both players submit or grace period expires
    const p1Id = session.challenger_id;
    const p2Id = session.target_id || session.opponent_id;
    const bothSubmitted = Boolean(session.round_answers[r][p1Id] && session.round_answers[r][p2Id]);

    if (!bothSubmitted) {
        checkGraceTimeoutForSession(session);
    }

    if (session.round_results?.[r] || (session.round_answers[r][p1Id] && session.round_answers[r][p2Id])) {
        const neutral = resolveRound(session, r);
        return {
            waitingForOpponent: false,
            session: formatSessionResponse(session, uId),
            roundResult: buildPersonalRoundResult(neutral, uId),
        };
    }

    return {
        waitingForOpponent: true,
        session: formatSessionResponse(session, uId),
        roundResult: null,
    };
}

export async function finishPvPSession(sessionId: string, forUserId?: string): Promise<any> {
    let session = sessions.get(sessionId);
    if (!session) {
        await getPvPSession(sessionId, forUserId);
        session = sessions.get(sessionId);
    }

    if (!session) {
        throw new Error('PvP session not found.');
    }

    // Idempotent guard: only compute & persist rewards once even if both players call /finish
    if (!session.rewardsApplied) {
        session.rewardsApplied = true;
        session.status = 'completed';

        const p1 = session.combatants[session.challenger_id];
        const p2Id = session.target_id || session.opponent_id;
        const p2 = session.combatants[p2Id];

        if (p1 && p2) {
            if (p1.hp === p2.hp) {
                if (p1.score === p2.score) {
                    session.is_draw = true;
                    session.winner_id = null;
                } else {
                    session.is_draw = false;
                    session.winner_id = p1.score > p2.score ? p1.id : p2.id;
                }
            } else {
                session.is_draw = false;
                session.winner_id = p1.hp > p2.hp ? p1.id : p2.id;
            }
        }

        const stake = Number(session.stake_coins) || 0;
        const rewardsByPlayer: Record<string, any> = {};
        const updatedProfiles: Record<string, any> = {};

        for (const c of Object.values(session.combatants) as any[]) {
            if (c.is_bot) continue;

            const isWinner = !session.is_draw && session.winner_id === c.id;
            const isDraw = Boolean(session.is_draw);

            let coinsDelta = 0;
            let xpEarned = 0;
            let ratingDelta = 0;

            if (!session.is_ranked) {
                // Practice mode: zero coin/MMR penalty, learning XP reward
                coinsDelta = 0;
                ratingDelta = 0;
                xpEarned = isWinner ? 50 : isDraw ? 30 : 15;
            } else {
                coinsDelta = isWinner ? stake : isDraw ? 0 : -stake;
                xpEarned = isWinner ? 120 : isDraw ? 60 : 35;
                ratingDelta = isWinner ? 25 : isDraw ? 5 : -15;
            }

            const currentStats = await getUserPvPStats(c.id);
            const newRating = Math.max(800, (Number(currentStats.rating) || 1100) + ratingDelta);
            const newTier = calculatePvPTier(newRating);
            const newWins = (Number(currentStats.wins) || 0) + (isWinner ? 1 : 0);
            const newLosses = (Number(currentStats.losses) || 0) + (!isWinner && !isDraw ? 1 : 0);
            const newDraws = (Number(currentStats.draws) || 0) + (isDraw ? 1 : 0);

            const updatedStats = {
                ...currentStats,
                user_id: c.id,
                rating: newRating,
                tier: newTier,
                wins: newWins,
                losses: newLosses,
                draws: newDraws,
                total_matches: newWins + newLosses + newDraws,
                win_rate: (newWins + newLosses + newDraws) > 0
                    ? Number(((newWins / (newWins + newLosses + newDraws)) * 100).toFixed(1))
                    : 0,
            };
            await saveUserPvPStats(updatedStats);

            // Persist user coins & XP in DB if valid UUID
            if (isValidUuid(c.id)) {
                try {
                    const prof = await getProfile(c.id);
                    if (prof) {
                        const newXp = (Number(prof.xp) || 0) + xpEarned;
                        const newLevel = computeLevel(newXp);
                        const newCoins = Math.max(0, (Number(prof.coins) || 0) + coinsDelta);

                        if (canUseSupabase()) {
                            await withTimeout(
                                supabase.from('user')
                                    .update({ xp: newXp, level: newLevel, coins: newCoins })
                                    .eq('id', c.id),
                                1500
                            );
                            recordSupabaseSuccess();
                        } else if (canUseDrizzle()) {
                            await withTimeout(
                                db.update(user)
                                    .set({ xp: newXp, level: newLevel, coins: newCoins })
                                    .where(eq(user.id, c.id)),
                                1500
                            );
                            recordDrizzleSuccess();
                        }

                        updatedProfiles[c.id] = {
                            id: c.id,
                            xp: newXp,
                            level: newLevel,
                            coins: newCoins,
                        };
                    }
                } catch (_) {}
            }

            rewardsByPlayer[c.id] = {
                coinsDelta,
                xpEarned,
                ratingDelta,
                newRating,
                newTier,
                wins: newWins,
                losses: newLosses,
                draws: newDraws,
            };
        }

        session.rewards = rewardsByPlayer;
        session.updatedProfiles = updatedProfiles;

        // Mark duel completed in DB
        if (isValidUuid(sessionId)) {
            const cScore = p1?.score || 0;
            const tScore = p2?.score || 0;
            if (canUseSupabase()) {
                try {
                    await withTimeout(
                        supabase.from('duel')
                            .update({ status: 'completed', challenger_score: cScore, target_score: tScore })
                            .eq('id', sessionId),
                        1500
                    );
                    recordSupabaseSuccess();
                } catch (e) {
                    recordSupabaseFailure(e);
                }
            } else if (canUseDrizzle()) {
                try {
                    await withTimeout(
                        db.update(duel)
                            .set({ status: 'completed', challenger_score: cScore, target_score: tScore })
                            .where(eq(duel.id, sessionId)),
                        1500
                    );
                    recordDrizzleSuccess();
                } catch (e: any) {
                    recordDrizzleFailure(e);
                }
            }
        }
    }

    const effectiveUserId = forUserId || session.challenger_id;
    const myRewards = session.rewards?.[effectiveUserId] || Object.values(session.rewards || {})[0] || {
        coinsDelta: 0,
        xpEarned: 35,
        ratingDelta: 0,
        newRating: 1100,
    };

    return {
        session: formatSessionResponse(session, effectiveUserId),
        winnerId: session.winner_id ?? null,
        isDraw: Boolean(session.is_draw),
        rewards: session.rewards || {},
        updatedProfiles: session.updatedProfiles || {},
        matchResult: session.is_draw ? 'draw' : (session.winner_id === effectiveUserId ? 'win' : 'loss'),
        ratingChange: myRewards.ratingDelta ?? 0,
        newRating: myRewards.newRating ?? 1100,
    };
}

export async function getUserPvPStats(userId: string): Promise<any> {
    const enrich = (s: any, name?: string) => {
        const wins = Number(s.wins) || 0;
        const losses = Number(s.losses) || 0;
        const draws = Number(s.draws) || 0;
        const total = wins + losses + draws;
        const rating = Number(s.rating) || 1100;
        return {
            user_id: s.user_id || userId,
            name: name || s.name || 'Scholar Duelist',
            rating,
            tier: calculatePvPTier(rating),
            wins,
            losses,
            draws,
            total_matches: total,
            win_rate: total > 0 ? Number(((wins / total) * 100).toFixed(1)) : 0,
        };
    };

    if (isValidUuid(userId)) {
        if (canUseSupabase()) {
            try {
                let { data, error } = await withTimeout(
                    supabase.from('pvp_stats').select('*').eq('user_id', userId).limit(1),
                    1500
                );
                if (!error && (!data || data.length === 0)) {
                    const inserted = await withTimeout(
                        supabase.from('pvp_stats').insert({
                            user_id: userId,
                            rating: 1100,
                            tier: calculatePvPTier(1100),
                            wins: 0,
                            losses: 0,
                            draws: 0,
                        }).select().limit(1),
                        1500
                    );
                    if (!inserted.error && inserted.data) {
                        data = inserted.data;
                    }
                }
                if (!error && data && data.length > 0) {
                    recordSupabaseSuccess();
                    const prof = await getProfile(userId).catch(() => null);
                    const enriched = enrich(data[0], prof?.name);
                    userStatsMap.set(userId, enriched);
                    return enriched;
                }
            } catch (e) {
                recordSupabaseFailure(e);
            }
        }

        if (canUseDrizzle()) {
            try {
                let [stats] = await withTimeout(db.select().from(pvp_stats).where(eq(pvp_stats.user_id, userId)).limit(1), 1500);
                if (!stats) {
                    [stats] = await withTimeout(
                        db.insert(pvp_stats).values({ user_id: userId, rating: 1100, tier: calculatePvPTier(1100) }).returning(),
                        1500
                    );
                }
                if (stats) {
                    recordDrizzleSuccess();
                    const prof = await getProfile(userId).catch(() => null);
                    const enriched = enrich(stats, prof?.name);
                    userStatsMap.set(userId, enriched);
                    return enriched;
                }
            } catch (e: any) {
                recordDrizzleFailure(e);
            }
        }
    }

    if (userStatsMap.has(userId)) {
        return userStatsMap.get(userId);
    }

    const defaultStats = enrich({ user_id: userId, rating: 1100, wins: 0, losses: 0, draws: 0 });
    userStatsMap.set(userId, defaultStats);
    return defaultStats;
}

export async function saveUserPvPStats(stats: any): Promise<any> {
    userStatsMap.set(stats.user_id, stats);
    if (!isValidUuid(stats.user_id)) return stats;

    const dbPayload = {
        rating: stats.rating,
        tier: stats.tier,
        wins: stats.wins,
        losses: stats.losses,
        draws: stats.draws,
    };

    if (canUseSupabase()) {
        try {
            const { data } = await withTimeout(
                supabase.from('pvp_stats').update(dbPayload).eq('user_id', stats.user_id).select(),
                1500
            );
            if (!data || data.length === 0) {
                await withTimeout(
                    supabase.from('pvp_stats').insert({ user_id: stats.user_id, ...dbPayload }),
                    1500
                );
            }
            recordSupabaseSuccess();
            return stats;
        } catch (e) {
            recordSupabaseFailure(e);
        }
    }

    if (canUseDrizzle()) {
        try {
            await withTimeout(db.update(pvp_stats).set(dbPayload).where(eq(pvp_stats.user_id, stats.user_id)), 1500);
            recordDrizzleSuccess();
        } catch (e: any) {
            recordDrizzleFailure(e);
        }
    }
    return stats;
}

export async function getPvPLeaderboard(): Promise<any[]> {
    const formatRow = (row: any, userName?: string) => {
        const wins = Number(row.wins) || 0;
        const losses = Number(row.losses) || 0;
        const draws = Number(row.draws) || 0;
        const total = wins + losses + draws;
        const rating = Number(row.rating) || 1100;
        return {
            user_id: row.user_id,
            name: userName || row.name || 'Scholar Duelist',
            rating,
            tier: calculatePvPTier(rating),
            wins,
            losses,
            draws,
            total_matches: total,
            win_rate: total > 0 ? Number(((wins / total) * 100).toFixed(1)) : 0,
        };
    };

    if (canUseSupabase()) {
        try {
            const { data: statsRows, error } = await withTimeout(
                supabase.from('pvp_stats')
                    .select('user_id, rating, tier, wins, losses, draws')
                    .order('rating', { ascending: false })
                    .order('wins', { ascending: false })
                    .limit(50),
                8000
            );
            if (!error && statsRows && statsRows.length > 0) {
                const userIds = statsRows.map((r: any) => r.user_id).filter(isValidUuid);
                let usersById = new Map<string, string>();
                if (userIds.length > 0) {
                    const { data: users } = await withTimeout(
                        supabase.from('user').select('id, name').in('id', userIds),
                        8000
                    );
                    if (users) {
                        usersById = new Map(users.map((u: any) => [u.id, u.name]));
                    }
                }
                recordSupabaseSuccess();
                return statsRows.map((r: any) => formatRow(r, usersById.get(r.user_id)));
            }
        } catch (e) {
            recordSupabaseFailure(e);
        }
    }

    if (canUseDrizzle()) {
        try {
            const rows = await withTimeout(db.select({
                user_id: pvp_stats.user_id,
                name: user.name,
                rating: pvp_stats.rating,
                tier: pvp_stats.tier,
                wins: pvp_stats.wins,
                losses: pvp_stats.losses,
                draws: pvp_stats.draws,
            })
            .from(pvp_stats)
            .innerJoin(user, eq(pvp_stats.user_id, user.id))
            .orderBy(desc(pvp_stats.rating))
            .limit(50), 1500);

            if (rows && rows.length > 0) {
                recordDrizzleSuccess();
                return rows.map((r: any) => formatRow(r));
            }
        } catch (e: any) {
            recordDrizzleFailure(e);
        }
    }

    return [
        { user_id: 'scholar-1', name: 'Archmage Valerius', rating: 1750, tier: 'Diamond Arcanist', wins: 42, losses: 8, draws: 2 },
        { user_id: 'scholar-2', name: 'Sorceress Lyra', rating: 1560, tier: 'Platinum Sorcerer', wins: 31, losses: 10, draws: 1 },
        { user_id: 'scholar-3', name: 'Alchemist Roland', rating: 1380, tier: 'Gold Mage', wins: 22, losses: 11, draws: 3 },
        { user_id: 'scholar-4', name: 'Sage Cynthia', rating: 1190, tier: 'Silver Adept', wins: 14, losses: 9, draws: 1 },
    ];
}

export async function getPendingPvPChallenges(userId: string): Promise<any> {
    const mergedById = new Map<string, any>();

    // 1. Collect from in-memory challenges Map
    for (const c of challenges.values()) {
        if (consumedChallenges.has(c.id)) continue;
        if (c.status === 'pending' && c.target_id === userId) {
            mergedById.set(c.id, { ...c });
        } else if ((c.status === 'pending' || c.status === 'active') && c.challenger_id === userId) {
            mergedById.set(c.id, { ...c });
        }
    }

    // 2. Collect from DB for valid UUID user
    if (isValidUuid(userId)) {
        let dbRows: any[] = [];
        if (canUseSupabase()) {
            try {
                const { data, error } = await withTimeout(
                    supabase.from('duel')
                        .select('id, challenger_id, target_id, subject, status, created_at')
                        .or(`target_id.eq.${userId},challenger_id.eq.${userId}`)
                        .in('status', ['pending', 'active'])
                        .order('created_at', { ascending: false })
                        .limit(30),
                    8000
                );
                if (!error && data) {
                    dbRows = data;
                    recordSupabaseSuccess();
                }
            } catch (e) {
                recordSupabaseFailure(e);
            }
        } else if (canUseDrizzle()) {
            try {
                const rows = await withTimeout(
                    db.select().from(duel).where(
                        and(
                            or(eq(duel.target_id, userId), eq(duel.challenger_id, userId)),
                            inArray(duel.status, ['pending', 'active'])
                        )
                    ),
                    1500
                );
                dbRows = rows || [];
                recordDrizzleSuccess();
            } catch (e: any) {
                recordDrizzleFailure(e);
            }
        }

        // Hydrate player names for any DB challenge rows
        const userIdsToFetch = new Set<string>();
        for (const r of dbRows) {
            if (isValidUuid(r.challenger_id)) userIdsToFetch.add(r.challenger_id);
            if (isValidUuid(r.target_id)) userIdsToFetch.add(r.target_id);
        }
        let userNamesMap = new Map<string, string>();
        if (userIdsToFetch.size > 0 && canUseSupabase()) {
            try {
                const { data: users } = await withTimeout(
                    supabase.from('user').select('id, name').in('id', Array.from(userIdsToFetch)),
                    8000
                );
                if (users) {
                    userNamesMap = new Map(users.map((u: any) => [u.id, u.name]));
                }
            } catch (_) {}
        }
        if (userIdsToFetch.size > 0 && userNamesMap.size === 0 && canUseDrizzle()) {
            try {
                const users = await withTimeout(
                    db.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, Array.from(userIdsToFetch))),
                    8000
                );
                if (users) {
                    userNamesMap = new Map(users.map((u: any) => [u.id, u.name]));
                }
            } catch (_) {}
        }

        for (const row of dbRows) {
            if (consumedChallenges.has(row.id)) continue;
            // Only treat duel rows with a real target_id as direct friend challenges
            if (!row.target_id) continue;
            const existing = mergedById.get(row.id);
            const isChallenger = row.challenger_id === userId;
            if (row.status === 'pending' || (row.status === 'active' && isChallenger)) {
                mergedById.set(row.id, {
                    id: row.id,
                    challenger_id: row.challenger_id,
                    target_id: row.target_id,
                    challenged_id: row.target_id,
                    challenger_name: existing?.challenger_name || userNamesMap.get(row.challenger_id) || 'Challenger',
                    challenged_name: existing?.challenged_name || userNamesMap.get(row.target_id) || 'Friend',
                    subject: existing?.subject || row.subject || 'Mathematics',
                    stake_coins: existing?.stake_coins ?? 50,
                    status: row.status,
                    session_id: row.status === 'active' ? (existing?.session_id || row.id) : null,
                    created_at: row.created_at,
                });
            }
        }
    }

    const received: any[] = [];
    const sent: any[] = [];

    for (const c of mergedById.values()) {
        if (c.target_id === userId && c.status === 'pending') {
            received.push(c);
        } else if (c.challenger_id === userId && (c.status === 'pending' || c.status === 'active')) {
            sent.push(c);
        }
    }

    return { received, sent };
}

export async function getChallengeSubject(challengeId: string): Promise<string | undefined> {
    const cached = challenges.get(challengeId);
    if (cached?.subject) return cached.subject;

    if (isValidUuid(challengeId)) {
        if (canUseSupabase()) {
            try {
                const { data } = await withTimeout(
                    supabase.from('duel').select('subject').eq('id', challengeId).limit(1),
                    1200
                );
                if (data?.[0]?.subject) return data[0].subject;
            } catch (_) {}
        } else if (canUseDrizzle()) {
            try {
                const [row] = await withTimeout(db.select({ subject: duel.subject }).from(duel).where(eq(duel.id, challengeId)).limit(1), 1200);
                if (row?.subject) return row.subject;
            } catch (_) {}
        }
    }
    return undefined;
}

export async function respondToPvPChallenge(
    challengeId: string,
    accept: boolean,
    questions: any[],
    subjectOverride?: string
): Promise<any> {
    let challenge = challenges.get(challengeId);

    // Fetch from DB if server restarted or challenge was created elsewhere
    if (!challenge && isValidUuid(challengeId)) {
        if (canUseSupabase()) {
            try {
                const { data } = await withTimeout(
                    supabase.from('duel').select('*').eq('id', challengeId).limit(1),
                    1500
                );
                if (data && data.length > 0) {
                    challenge = {
                        ...data[0],
                        challenged_id: data[0].target_id,
                        stake_coins: 50,
                    };
                }
            } catch (_) {}
        } else if (canUseDrizzle()) {
            try {
                const [row] = await withTimeout(db.select().from(duel).where(eq(duel.id, challengeId)).limit(1), 1500);
                if (row) {
                    challenge = {
                        ...row,
                        challenged_id: row.target_id,
                        stake_coins: 50,
                    };
                }
            } catch (_) {}
        }
    }

    if (!accept) {
        if (challenge) {
            challenge.status = 'declined';
            challenges.set(challengeId, challenge);
        }
        consumedChallenges.add(challengeId);
        if (isValidUuid(challengeId)) {
            if (canUseSupabase()) {
                try {
                    await withTimeout(supabase.from('duel').update({ status: 'cancelled' }).eq('id', challengeId), 1500);
                    recordSupabaseSuccess();
                } catch (e) { recordSupabaseFailure(e); }
            } else if (canUseDrizzle()) {
                try {
                    await withTimeout(db.update(duel).set({ status: 'cancelled' }).where(eq(duel.id, challengeId)), 1500);
                    recordDrizzleSuccess();
                } catch (e: any) { recordDrizzleFailure(e); }
            }
        }
        return { success: true, session: null };
    }

    const challengerId = challenge?.challenger_id || 'player-1';
    const targetId = challenge?.target_id || 'player-2';
    const duelSubject = challenge?.subject || subjectOverride || 'Mathematics';
    const stake = challenge?.stake_coins ?? 50;

    // Create shared session with ID === challengeId so DB duel row & in-memory session align 1:1
    const session = await createSharedSession({
        id: challengeId,
        challengerId,
        challengerName: challenge?.challenger_name,
        targetId,
        targetName: challenge?.challenged_name,
        subject: duelSubject,
        stakeCoins: stake,
        isRanked: true,
        isBotMatch: false,
        questions,
        persistToDb: true,
    });

    if (challenge) {
        challenge.status = 'active';
        challenge.session_id = session.id;
        challenges.set(challengeId, challenge);
    }

    return {
        success: true,
        session: formatSessionResponse(session, targetId),
    };
}

export async function consumePvPChallenge(challengeId: string, sessionId?: string): Promise<void> {
    consumedChallenges.add(challengeId);
    const c = challenges.get(challengeId);
    if (c) {
        c.status = 'consumed';
        if (sessionId) c.session_id = sessionId;
    }
}

// -------------------------------------------------------------
// PRIVATE DUEL ROOMS ENGINE
// -------------------------------------------------------------

export async function createPvPRoom(params: {
    userId: string;
    playerName?: string;
    subject: string;
    stakeCoins: number;
    grade?: string;
    curriculum?: string;
    questions?: any[];
}): Promise<any> {
    // Generate clean 6-digit numeric room code so mobile & desktop keyboards work seamlessly
    let roomCode = String(Math.floor(100000 + Math.random() * 900000));
    while (activeRooms.has(roomCode)) {
        roomCode = String(Math.floor(100000 + Math.random() * 900000));
    }

    let hostName = (params.playerName || '').trim();
    if (!hostName && isValidUuid(params.userId)) {
        const p = await getProfile(params.userId).catch(() => null);
        hostName = p?.name || '';
    }

    const normGrade = normalizeGrade(params.grade);
    const normBoard = normalizeBoard(params.curriculum);
    const room = {
        roomCode,
        hostId: params.userId,
        hostName: hostName || 'Explorer Host',
        subject: params.subject,
        stakeCoins: params.stakeCoins,
        grade: normGrade,
        gradeKey: normalizeGradeKey(normGrade),
        curriculum: normBoard,
        questions: params.questions || [],
        status: 'waiting', // waiting -> ready -> cancelled
        opponentId: null as string | null,
        opponentName: null as string | null,
        sessionId: null as string | null,
        createdAt: new Date().toISOString(),
    };

    activeRooms.set(roomCode, room);

    return {
        success: true,
        roomCode,
        room,
    };
}

export async function joinPvPRoom(params: {
    roomCode: string;
    userId: string;
    playerName?: string;
    grade?: string;
}): Promise<any> {
    const code = params.roomCode.toUpperCase().trim();
    const room = activeRooms.get(code);
    if (!room) {
        return {
            success: false,
            error: `Room "${params.roomCode}" does not exist or has expired.`,
        };
    }

    if (room.status === 'cancelled') {
        return {
            success: false,
            error: 'This duel room was cancelled by the host.',
        };
    }

    if (params.grade && normalizeGradeKey(params.grade) !== room.gradeKey) {
        return {
            success: false,
            error: `Class mismatch: This room is exclusively for ${room.grade} students (your profile is ${normalizeGrade(params.grade)}).`,
        };
    }

    if (room.hostId === params.userId) {
        return {
            success: false,
            error: 'You cannot join your own duel room. Share this code with a friend!',
        };
    }

    if (room.status === 'ready' && room.opponentId && room.opponentId !== params.userId) {
        return {
            success: false,
            error: 'This duel room is already full.',
        };
    }

    if (room.sessionId && sessions.has(room.sessionId)) {
        const existingSession = sessions.get(room.sessionId);
        return {
            success: true,
            roomCode: room.roomCode,
            session: formatSessionResponse(existingSession, params.userId),
        };
    }

    room.opponentId = params.userId;
    room.opponentName = params.playerName || 'Opponent Explorer';
    room.status = 'ready';

    const session = await createSharedSession({
        roomCode: room.roomCode,
        challengerId: room.hostId,
        challengerName: room.hostName,
        targetId: room.opponentId,
        targetName: room.opponentName,
        subject: room.subject,
        grade: room.grade,
        curriculum: room.curriculum,
        stakeCoins: room.stakeCoins,
        isRanked: true,
        isBotMatch: false,
        questions: room.questions || [],
    });

    room.sessionId = session.id;

    return {
        success: true,
        roomCode: room.roomCode,
        session: formatSessionResponse(session, params.userId),
    };
}

export function getPvPRoomStatus(roomCode: string, forUserId?: string): any {
    const code = roomCode.toUpperCase().trim();
    const room = activeRooms.get(code);

    if (!room) {
        return {
            success: false,
            status: 'not_found',
            message: 'Room not found',
        };
    }

    const rawSession = room.sessionId ? sessions.get(room.sessionId) : null;
    const session = rawSession ? formatSessionResponse(rawSession, forUserId || room.hostId) : null;

    return {
        success: true,
        status: room.status,
        room,
        session,
    };
}

export function cancelPvPRoom(roomCode: string, userId?: string): void {
    const code = roomCode.toUpperCase().trim();
    const room = activeRooms.get(code);
    if (room) {
        if (!userId || room.hostId === userId) {
            room.status = 'cancelled';
            activeRooms.delete(code);
        }
    }
}
