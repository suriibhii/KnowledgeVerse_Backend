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
    isDbConfigured
} from './shared.js';
import { resolveUserUuid } from './user.js';
import { friendship } from '../../data/model/friendship.js';
import { user } from '../../data/model/user.js';
import { guild } from '../../data/model/guild.js';
import { guild_member } from '../../data/model/guild_member.js';
import { building } from '../../data/model/building.js';
import { topic } from '../../data/model/topic.js';
import { subject } from '../../data/model/subject.js';
import { eq, or, and, desc, ilike, inArray } from 'drizzle-orm';
import crypto from 'crypto';

const DB_TIMEOUT_MS = 8000;

const SEED_EXPLORERS = [
    { id: 'user-euler', name: 'Arch-Mage Euler', username: 'euler', level: 18, xp: 9500, avatar_id: '2', streak_days: 14 },
    { id: 'user-hypatia', name: 'Sage Hypatia', username: 'hypatia', level: 15, xp: 7100, avatar_id: '3', streak_days: 9 },
    { id: 'user-curie', name: 'Grand Alchemist Curie', username: 'curie', level: 16, xp: 8200, avatar_id: '4', streak_days: 12 },
    { id: 'user-turing', name: 'Ciphermaster Alan', username: 'turing', level: 14, xp: 6400, avatar_id: '5', streak_days: 8 },
    { id: 'user-lovelace', name: 'Countess Ada', username: 'lovelace', level: 17, xp: 8900, avatar_id: '1', streak_days: 11 }
];

const SEED_FRIENDSHIPS = [
    {
        id: 'friendship-1',
        requester_id: 'demo-user-123',
        addressee_id: 'user-euler',
        status: 'ACCEPTED',
        created_at: new Date(Date.now() - 86400000 * 5).toISOString()
    },
    {
        id: 'friendship-2',
        requester_id: 'user-hypatia',
        addressee_id: 'demo-user-123',
        status: 'ACCEPTED',
        created_at: new Date(Date.now() - 86400000 * 3).toISOString()
    },
    {
        id: 'friendship-3',
        requester_id: 'user-curie',
        addressee_id: 'demo-user-123',
        status: 'PENDING',
        created_at: new Date(Date.now() - 3600000).toISOString()
    }
];

const friendshipsStore = new Map<string, any>(SEED_FRIENDSHIPS.map(f => [f.id, { ...f }]));

function makeHttpError(message: string, statusCode: number = 400): Error & { statusCode: number } {
    const err = new Error(message) as Error & { statusCode: number };
    err.statusCode = statusCode;
    return err;
}

function isTransientDbError(err: any): boolean {
    const msg = String(err?.message || err || '').toLowerCase();
    return (
        msg.includes('timeout') ||
        msg.includes('fetch failed') ||
        msg.includes('enotfound') ||
        msg.includes('econnrefused') ||
        msg.includes('econnreset') ||
        msg.includes('network')
    );
}

function sanitizePostgrestPattern(q: string): string {
    return q.replace(/[%_*,()]/g, ' ').trim();
}

function computeExplorerTitle(level: number): string {
    if (level >= 16) return 'Grandmaster Archon';
    if (level >= 11) return 'High Scholar';
    if (level >= 6) return 'Adept Researcher';
    return 'Apprentice Explorer';
}

function buildExplorerSummary(profile: any, guildName?: string, subjectProgress?: Record<string, number>) {
    const level = Number(profile?.level) || 1;
    const rawName = (profile?.name ?? '').toString().trim();
    const rawUsername = (profile?.username ?? '').toString().trim();
    const name = rawName || rawUsername || 'Scholar Explorer';
    return {
        id: profile.id,
        user_id: profile.id,
        name,
        username: rawUsername || name.toLowerCase().replace(/\s+/g, ''),
        level,
        xp: Number(profile?.xp) || 0,
        avatar_id: String(profile?.avatar_id || '1'),
        streak_days: Number(profile?.streak_days) || 0,
        guild_name: guildName || 'Unaffiliated',
        title: computeExplorerTitle(level),
        subject_progress: subjectProgress || {},
    };
}

async function fetchUsersFromDb(searchQuery?: string, limit = 200): Promise<any[] | null> {
    const trimmed = (searchQuery || '').trim();

    if (canUseSupabase()) {
        try {
            let query = supabase
                .from('user')
                .select('id, name, username, level, xp, avatar_id, streak_days')
                .order('xp', { ascending: false })
                .limit(limit);

            if (trimmed) {
                const safe = sanitizePostgrestPattern(trimmed);
                if (safe) {
                    query = query.or(`name.ilike.%${safe}%,username.ilike.%${safe}%`);
                }
            }

            const { data, error } = await withTimeout(query, DB_TIMEOUT_MS);
            if (!error && Array.isArray(data)) {
                recordSupabaseSuccess();
                return data;
            }
            if (error) {
                recordSupabaseFailure(error);
            }
        } catch (e) {
            recordSupabaseFailure(e);
        }
    }

    if (canUseDrizzle()) {
        try {
            const baseSelect = db
                .select({
                    id: user.id,
                    name: user.name,
                    username: user.username,
                    level: user.level,
                    xp: user.xp,
                    avatar_id: user.avatar_id,
                    streak_days: user.streak_days,
                })
                .from(user);

            const rows = await withTimeout(
                trimmed
                    ? baseSelect
                        .where(or(ilike(user.name, `%${trimmed}%`), ilike(user.username, `%${trimmed}%`)))
                        .orderBy(desc(user.xp))
                        .limit(limit)
                    : baseSelect.orderBy(desc(user.xp)).limit(limit),
                DB_TIMEOUT_MS
            );
            recordDrizzleSuccess();
            return rows || [];
        } catch (e) {
            recordDrizzleFailure(e);
        }
    }

    return null;
}

async function fetchUsersByIds(ids: string[]): Promise<Map<string, any>> {
    const validIds = Array.from(new Set(ids.filter(isValidUuid)));
    const result = new Map<string, any>();
    if (validIds.length === 0) return result;

    if (canUseSupabase()) {
        try {
            const { data, error } = await withTimeout(
                supabase
                    .from('user')
                    .select('id, name, username, level, xp, avatar_id, streak_days')
                    .in('id', validIds),
                DB_TIMEOUT_MS
            );
            if (!error && Array.isArray(data)) {
                recordSupabaseSuccess();
                for (const u of data) result.set(u.id, u);
                return result;
            }
            if (error) recordSupabaseFailure(error);
        } catch (e) {
            recordSupabaseFailure(e);
        }
    }

    if (canUseDrizzle()) {
        try {
            const rows = await withTimeout(
                db
                    .select({
                        id: user.id,
                        name: user.name,
                        username: user.username,
                        level: user.level,
                        xp: user.xp,
                        avatar_id: user.avatar_id,
                        streak_days: user.streak_days,
                    })
                    .from(user)
                    .where(inArray(user.id, validIds)),
                DB_TIMEOUT_MS
            );
            recordDrizzleSuccess();
            for (const u of rows || []) result.set(u.id, u);
        } catch (e) {
            recordDrizzleFailure(e);
        }
    }

    return result;
}

async function fetchGuildMapForUsers(userIds: string[]): Promise<Map<string, string>> {
    const validIds = Array.from(new Set(userIds.filter(isValidUuid)));
    const guildMap = new Map<string, string>();
    if (validIds.length === 0) return guildMap;

    if (canUseSupabase()) {
        try {
            const { data: gmRows, error: gmErr } = await withTimeout(
                supabase.from('guild_member').select('guild_id, user_id').in('user_id', validIds),
                DB_TIMEOUT_MS
            );
            if (!gmErr && Array.isArray(gmRows)) {
                recordSupabaseSuccess();
                const guildIds = Array.from(new Set(gmRows.map((r: any) => r.guild_id).filter(isValidUuid)));
                if (guildIds.length > 0) {
                    const { data: gRows } = await withTimeout(
                        supabase.from('guild').select('id, name').in('id', guildIds),
                        DB_TIMEOUT_MS
                    );
                    const byId = new Map<string, string>((gRows || []).map((g: any) => [g.id, g.name]));
                    for (const gm of gmRows) {
                        const gName = byId.get(gm.guild_id);
                        if (gName) guildMap.set(gm.user_id, gName);
                    }
                }
                return guildMap;
            }
        } catch (e) {
            recordSupabaseFailure(e);
        }
    }

    if (canUseDrizzle()) {
        try {
            const rows = await withTimeout(
                db
                    .select({ user_id: guild_member.user_id, guild_name: guild.name })
                    .from(guild_member)
                    .innerJoin(guild, eq(guild_member.guild_id, guild.id))
                    .where(inArray(guild_member.user_id, validIds)),
                DB_TIMEOUT_MS
            );
            recordDrizzleSuccess();
            for (const r of rows || []) {
                if (r.guild_name) guildMap.set(r.user_id, r.guild_name);
            }
        } catch (e) {
            recordDrizzleFailure(e);
        }
    }

    return guildMap;
}

async function fetchSubjectProgressForUsers(userIds: string[]): Promise<Map<string, Record<string, number>>> {
    const validIds = Array.from(new Set(userIds.filter(isValidUuid)));
    const progressMap = new Map<string, Record<string, number>>();
    if (validIds.length === 0) return progressMap;

    let bRows: any[] = [];
    let topicToSubject = new Map<string, string>();
    let subjectNameById = new Map<string, string>();

    if (canUseSupabase()) {
        try {
            const [bRes, tRes, sRes] = await Promise.all([
                withTimeout(
                    supabase.from('building').select('user_id, topic_id, level, answered_questions').in('user_id', validIds),
                    DB_TIMEOUT_MS
                ),
                withTimeout(supabase.from('topic').select('id, subject_id'), DB_TIMEOUT_MS),
                withTimeout(supabase.from('subject').select('id, name'), DB_TIMEOUT_MS),
            ]);
            if (!bRes.error && Array.isArray(bRes.data)) {
                bRows = bRes.data;
                for (const t of tRes.data || []) topicToSubject.set(t.id, t.subject_id);
                for (const s of sRes.data || []) subjectNameById.set(s.id, s.name);
            }
        } catch (_) {
            // Non-critical enrichment
        }
    } else if (canUseDrizzle()) {
        try {
            const [bList, tList, sList] = await Promise.all([
                withTimeout(db.select().from(building).where(inArray(building.user_id, validIds)), DB_TIMEOUT_MS),
                withTimeout(db.select({ id: topic.id, subject_id: topic.subject_id }).from(topic), DB_TIMEOUT_MS),
                withTimeout(db.select({ id: subject.id, name: subject.name }).from(subject), DB_TIMEOUT_MS),
            ]);
            bRows = bList || [];
            for (const t of tList || []) topicToSubject.set(t.id, t.subject_id);
            for (const s of sList || []) subjectNameById.set(s.id, s.name);
        } catch (_) {}
    }

    for (const b of bRows) {
        const subjId = topicToSubject.get(b.topic_id);
        const subjName = subjId ? subjectNameById.get(subjId) : undefined;
        if (!subjName) continue;
        const score = Math.min(1, Math.max(0.05, (Number(b.level) || 1) * 0.2 + (Number(b.answered_questions) || 0) * 0.04));
        const userMap = progressMap.get(b.user_id) || {};
        userMap[subjName] = Math.max(userMap[subjName] || 0, Number(score.toFixed(2)));
        progressMap.set(b.user_id, userMap);
    }

    return progressMap;
}

export async function sendFriendRequest(requesterId: string, addresseeId: string): Promise<any> {
    if (!requesterId || !addresseeId) {
        throw makeHttpError('requesterId and addresseeId are required', 400);
    }

    const resolvedRequester = (await resolveUserUuid(requesterId)) || requesterId.trim();
    const resolvedAddressee = (await resolveUserUuid(addresseeId)) || addresseeId.trim();

    if (resolvedRequester === resolvedAddressee) {
        throw makeHttpError('You cannot send a friend request to yourself.', 400);
    }

    const bothUuids = isValidUuid(resolvedRequester) && isValidUuid(resolvedAddressee);

    if (bothUuids) {
        // Verify both requester and addressee exist in DB so FK violations return an actionable message
        const existingUsersMap = await fetchUsersByIds([resolvedRequester, resolvedAddressee]);
        if (isDbConfigured() && (canUseSupabase() || canUseDrizzle())) {
            if (!existingUsersMap.has(resolvedRequester)) {
                throw makeHttpError(
                    'Your explorer account is not saved in the database yet. Please re-open your profile or log in again.',
                    400
                );
            }
            if (!existingUsersMap.has(resolvedAddressee)) {
                throw makeHttpError('Target explorer account was not found in the database.', 404);
            }
        }

        let lastTransientError: any = null;

        if (canUseSupabase()) {
            try {
                const { data: existingList, error: fetchErr } = await withTimeout(
                    supabase
                        .from('friendship')
                        .select('*')
                        .or(
                            `and(requester_id.eq.${resolvedRequester},addressee_id.eq.${resolvedAddressee}),and(requester_id.eq.${resolvedAddressee},addressee_id.eq.${resolvedRequester})`
                        ),
                    DB_TIMEOUT_MS
                );
                if (fetchErr) {
                    throw new Error(fetchErr.message);
                }
                recordSupabaseSuccess();

                if (existingList && existingList.length > 0) {
                    const existing = existingList[0];
                    if (existing.status === 'ACCEPTED') {
                        return { ...existing, alreadyFriends: true };
                    }
                    if (existing.status === 'PENDING') {
                        if (existing.requester_id === resolvedAddressee && existing.addressee_id === resolvedRequester) {
                            const { data: accepted, error: accErr } = await withTimeout(
                                supabase
                                    .from('friendship')
                                    .update({ status: 'ACCEPTED' })
                                    .eq('id', existing.id)
                                    .select()
                                    .single(),
                                DB_TIMEOUT_MS
                            );
                            if (accErr) throw makeHttpError(accErr.message, 400);
                            if (accepted) {
                                friendshipsStore.set(accepted.id, accepted);
                                return { ...accepted, autoAccepted: true };
                            }
                        }
                        return { ...existing, alreadyPending: true };
                    }
                    const { data: reopened, error: reErr } = await withTimeout(
                        supabase
                            .from('friendship')
                            .update({ requester_id: resolvedRequester, addressee_id: resolvedAddressee, status: 'PENDING' })
                            .eq('id', existing.id)
                            .select()
                            .single(),
                        DB_TIMEOUT_MS
                    );
                    if (reErr) throw makeHttpError(reErr.message, 400);
                    if (reopened) {
                        friendshipsStore.set(reopened.id, reopened);
                        return reopened;
                    }
                }

                const newId = crypto.randomUUID();
                const { data, error } = await withTimeout(
                    supabase
                        .from('friendship')
                        .insert({
                            id: newId,
                            requester_id: resolvedRequester,
                            addressee_id: resolvedAddressee,
                            status: 'PENDING',
                        })
                        .select()
                        .single(),
                    DB_TIMEOUT_MS
                );
                if (!error && data) {
                    recordSupabaseSuccess();
                    friendshipsStore.set(data.id, data);
                    return data;
                }
                if (error) {
                    throw makeHttpError(error.message || 'Database rejected friend request', 400);
                }
            } catch (e: any) {
                if (e?.statusCode) throw e;
                recordSupabaseFailure(e);
                if (!isTransientDbError(e)) {
                    throw makeHttpError(e?.message || 'Database rejected friend request', 400);
                }
                lastTransientError = e;
            }
        }

        if (canUseDrizzle()) {
            try {
                const existingList = await withTimeout(
                    db
                        .select()
                        .from(friendship)
                        .where(
                            or(
                                and(eq(friendship.requester_id, resolvedRequester), eq(friendship.addressee_id, resolvedAddressee)),
                                and(eq(friendship.requester_id, resolvedAddressee), eq(friendship.addressee_id, resolvedRequester))
                            )
                        ),
                    DB_TIMEOUT_MS
                );
                recordDrizzleSuccess();

                if (existingList && existingList.length > 0) {
                    const existing = existingList[0];
                    if (existing.status === 'ACCEPTED') {
                        return { ...existing, alreadyFriends: true };
                    }
                    if (existing.status === 'PENDING') {
                        if (existing.requester_id === resolvedAddressee && existing.addressee_id === resolvedRequester) {
                            const [accepted] = await withTimeout(
                                db
                                    .update(friendship)
                                    .set({ status: 'ACCEPTED' })
                                    .where(eq(friendship.id, existing.id))
                                    .returning(),
                                DB_TIMEOUT_MS
                            );
                            if (accepted) {
                                friendshipsStore.set(accepted.id, accepted);
                                return { ...accepted, autoAccepted: true };
                            }
                        }
                        return { ...existing, alreadyPending: true };
                    }
                    const [reopened] = await withTimeout(
                        db
                            .update(friendship)
                            .set({ requester_id: resolvedRequester, addressee_id: resolvedAddressee, status: 'PENDING' })
                            .where(eq(friendship.id, existing.id))
                            .returning(),
                        DB_TIMEOUT_MS
                    );
                    if (reopened) {
                        friendshipsStore.set(reopened.id, reopened);
                        return reopened;
                    }
                }

                const newId = crypto.randomUUID();
                const [record] = await withTimeout(
                    db
                        .insert(friendship)
                        .values({
                            id: newId,
                            requester_id: resolvedRequester,
                            addressee_id: resolvedAddressee,
                            status: 'PENDING',
                        })
                        .returning(),
                    DB_TIMEOUT_MS
                );
                if (record) {
                    friendshipsStore.set(record.id, record);
                    return record;
                }
            } catch (e: any) {
                recordDrizzleFailure(e);
                if (!isTransientDbError(e)) {
                    throw makeHttpError(e?.message || 'Database rejected friend request', 400);
                }
                lastTransientError = e;
            }
        }

        if (isDbConfigured()) {
            throw makeHttpError(
                `Unable to save friend request to database: ${lastTransientError?.message || 'database unavailable'}`,
                503
            );
        }
    } else if (isDbConfigured()) {
        throw makeHttpError(
            'Your explorer account must be registered and synced before sending friend requests.',
            400
        );
    }

    // In-memory store fallback (only when no DB is configured)
    const existingMem = Array.from(friendshipsStore.values()).find(
        f =>
            (f.requester_id === resolvedRequester && f.addressee_id === resolvedAddressee) ||
            (f.requester_id === resolvedAddressee && f.addressee_id === resolvedRequester)
    );
    if (existingMem) {
        if (existingMem.status === 'PENDING' && existingMem.requester_id === resolvedAddressee) {
            existingMem.status = 'ACCEPTED';
            return { ...existingMem, autoAccepted: true };
        }
        if (existingMem.status === 'IGNORED' || existingMem.status === 'BLOCKED') {
            existingMem.requester_id = resolvedRequester;
            existingMem.addressee_id = resolvedAddressee;
            existingMem.status = 'PENDING';
        }
        return existingMem;
    }

    const newRecord = {
        id: crypto.randomUUID(),
        requester_id: resolvedRequester,
        addressee_id: resolvedAddressee,
        status: 'PENDING',
        created_at: new Date().toISOString(),
    };
    friendshipsStore.set(newRecord.id, newRecord);
    return newRecord;
}

export async function respondFriendRequest(friendshipId: string, accept: boolean): Promise<any> {
    const validUuid = isValidUuid(friendshipId);

    if (accept) {
        const record = friendshipsStore.get(friendshipId);
        if (record) {
            record.status = 'ACCEPTED';
        }

        let dbHandled = false;
        if (validUuid && canUseSupabase()) {
            try {
                const { error } = await withTimeout(
                    supabase.from('friendship').update({ status: 'ACCEPTED' }).eq('id', friendshipId),
                    DB_TIMEOUT_MS
                );
                if (!error) {
                    recordSupabaseSuccess();
                    dbHandled = true;
                } else {
                    recordSupabaseFailure(error);
                }
            } catch (e) {
                recordSupabaseFailure(e);
            }
        }
        if (!dbHandled && validUuid && canUseDrizzle()) {
            try {
                await withTimeout(
                    db.update(friendship).set({ status: 'ACCEPTED' }).where(eq(friendship.id, friendshipId)),
                    DB_TIMEOUT_MS
                );
                recordDrizzleSuccess();
                dbHandled = true;
            } catch (e) {
                recordDrizzleFailure(e);
            }
        }

        if (validUuid && isDbConfigured() && !dbHandled) {
            throw makeHttpError('Failed to update friend request in database.', 503);
        }

        return { success: true, status: 'ACCEPTED', session: null };
    }

    friendshipsStore.delete(friendshipId);

    let dbHandled = false;
    if (validUuid && canUseSupabase()) {
        try {
            const { error } = await withTimeout(
                supabase.from('friendship').delete().eq('id', friendshipId),
                DB_TIMEOUT_MS
            );
            if (!error) {
                recordSupabaseSuccess();
                dbHandled = true;
            } else {
                recordSupabaseFailure(error);
            }
        } catch (e) {
            recordSupabaseFailure(e);
        }
    }
    if (!dbHandled && validUuid && canUseDrizzle()) {
        try {
            await withTimeout(
                db.delete(friendship).where(eq(friendship.id, friendshipId)),
                DB_TIMEOUT_MS
            );
            recordDrizzleSuccess();
            dbHandled = true;
        } catch (e) {
            recordDrizzleFailure(e);
        }
    }

    if (validUuid && isDbConfigured() && !dbHandled) {
        throw makeHttpError('Failed to decline friend request in database.', 503);
    }

    return { success: true, status: 'DECLINED', session: null };
}

export async function removeFriend(params: {
    friendshipId?: string;
    userId?: string;
    friendId?: string;
}): Promise<{ success: boolean }> {
    const { friendshipId, userId, friendId } = params;

    if (friendshipId) {
        friendshipsStore.delete(friendshipId);
    }
    if (userId && friendId) {
        for (const [id, f] of friendshipsStore.entries()) {
            if (
                (f.requester_id === userId && f.addressee_id === friendId) ||
                (f.requester_id === friendId && f.addressee_id === userId)
            ) {
                friendshipsStore.delete(id);
            }
        }
    }

    if (canUseSupabase()) {
        try {
            if (isValidUuid(friendshipId)) {
                const { error } = await withTimeout(supabase.from('friendship').delete().eq('id', friendshipId!), DB_TIMEOUT_MS);
                if (!error) {
                    recordSupabaseSuccess();
                    return { success: true };
                }
            }
            if (isValidUuid(userId) && isValidUuid(friendId)) {
                const { error } = await withTimeout(
                    supabase
                        .from('friendship')
                        .delete()
                        .or(
                            `and(requester_id.eq.${userId},addressee_id.eq.${friendId}),and(requester_id.eq.${friendId},addressee_id.eq.${userId})`
                        ),
                    DB_TIMEOUT_MS
                );
                if (!error) {
                    recordSupabaseSuccess();
                    return { success: true };
                }
            }
        } catch (e) {
            recordSupabaseFailure(e);
        }
    }

    if (canUseDrizzle()) {
        try {
            if (isValidUuid(friendshipId)) {
                await withTimeout(db.delete(friendship).where(eq(friendship.id, friendshipId!)), DB_TIMEOUT_MS);
                recordDrizzleSuccess();
                return { success: true };
            }
            if (isValidUuid(userId) && isValidUuid(friendId)) {
                await withTimeout(
                    db
                        .delete(friendship)
                        .where(
                            or(
                                and(eq(friendship.requester_id, userId!), eq(friendship.addressee_id, friendId!)),
                                and(eq(friendship.requester_id, friendId!), eq(friendship.addressee_id, userId!))
                            )
                        ),
                    DB_TIMEOUT_MS
                );
                recordDrizzleSuccess();
                return { success: true };
            }
        } catch (e) {
            recordDrizzleFailure(e);
        }
    }

    return { success: true };
}

export async function getFriendsData(
    userId: string,
    searchQuery?: string
): Promise<{ friends: any[]; pendingReceived: any[]; pendingSent: any[]; availableExplorers: any[] }> {
    const cleanSearch = (searchQuery || '').trim().toLowerCase();
    const effectiveUserId = await resolveUserUuid(userId);

    // 1. Registered UUID user flow
    if (effectiveUserId) {
        let relevant: any[] | null = null;

        if (canUseSupabase()) {
            try {
                const fRes = await withTimeout(
                    supabase
                        .from('friendship')
                        .select('*')
                        .or(`requester_id.eq.${effectiveUserId},addressee_id.eq.${effectiveUserId}`),
                    DB_TIMEOUT_MS
                );
                if (!fRes.error && Array.isArray(fRes.data)) {
                    recordSupabaseSuccess();
                    relevant = fRes.data;
                } else if (fRes.error) {
                    recordSupabaseFailure(fRes.error);
                }
            } catch (e) {
                recordSupabaseFailure(e);
            }
        }

        if (relevant === null && canUseDrizzle()) {
            try {
                const fList = await withTimeout(
                    db
                        .select()
                        .from(friendship)
                        .where(or(eq(friendship.requester_id, effectiveUserId), eq(friendship.addressee_id, effectiveUserId))),
                    DB_TIMEOUT_MS
                );
                recordDrizzleSuccess();
                relevant = fList || [];
            } catch (e) {
                recordDrizzleFailure(e);
            }
        }

        const discoveredUsers = await fetchUsersFromDb(cleanSearch, 200);

        if (relevant !== null && discoveredUsers !== null) {
            const relatedUserIds = Array.from(
                new Set(
                    relevant
                        .flatMap((f: any) => [f.requester_id, f.addressee_id])
                        .filter((id: any) => id && id !== effectiveUserId)
                )
            );

            // Explicitly load all related users so friend names NEVER fall back to generic placeholders
            const relatedUsersMap = await fetchUsersByIds(relatedUserIds);
            const userMap = new Map<string, any>(discoveredUsers.map((u: any) => [u.id, u]));
            for (const [id, u] of relatedUsersMap.entries()) {
                userMap.set(id, u);
            }

            const allUserIdsToEnrich = Array.from(
                new Set([...relatedUserIds, ...discoveredUsers.map((u: any) => u.id)])
            );
            const [guildMap, subjectProgressMap] = await Promise.all([
                fetchGuildMapForUsers(allUserIdsToEnrich),
                fetchSubjectProgressForUsers(relatedUserIds),
            ]);

            const friends = relevant
                .filter((f: any) => f.status === 'ACCEPTED')
                .map((f: any) => {
                    const friendId = f.requester_id === effectiveUserId ? f.addressee_id : f.requester_id;
                    const u = userMap.get(friendId) || { id: friendId, name: 'Scholar Explorer', level: 1, xp: 0, avatar_id: '1' };
                    const summary = buildExplorerSummary(
                        u,
                        guildMap.get(friendId),
                        subjectProgressMap.get(friendId)
                    );
                    return {
                        ...summary,
                        id: friendId,
                        friend_id: friendId,
                        friendship_id: f.id,
                        friendshipId: f.id,
                        requester_id: f.requester_id,
                        addressee_id: f.addressee_id,
                        status: f.status,
                        created_at: f.created_at,
                        friend: summary,
                    };
                });

            const pendingReceived = relevant
                .filter((f: any) => f.status === 'PENDING' && f.addressee_id === effectiveUserId)
                .map((f: any) => {
                    const u = userMap.get(f.requester_id) || { id: f.requester_id, name: 'Adventuring Scholar', level: 1, xp: 0, avatar_id: '1' };
                    const summary = buildExplorerSummary(u, guildMap.get(f.requester_id));
                    return {
                        id: f.id,
                        friendship_id: f.id,
                        friendshipId: f.id,
                        requester_id: f.requester_id,
                        addressee_id: f.addressee_id,
                        status: f.status,
                        created_at: f.created_at,
                        user: summary,
                        sender: summary,
                        name: summary.name,
                        username: summary.username,
                        level: summary.level,
                        xp: summary.xp,
                        avatar_id: summary.avatar_id,
                        guild_name: summary.guild_name,
                    };
                });

            const pendingSent = relevant
                .filter((f: any) => f.status === 'PENDING' && f.requester_id === effectiveUserId)
                .map((f: any) => {
                    const u = userMap.get(f.addressee_id) || { id: f.addressee_id, name: 'Fellow Scholar', level: 1, xp: 0, avatar_id: '1' };
                    const summary = buildExplorerSummary(u, guildMap.get(f.addressee_id));
                    return {
                        id: f.id,
                        friendship_id: f.id,
                        friendshipId: f.id,
                        requester_id: f.requester_id,
                        addressee_id: f.addressee_id,
                        friend_id: f.addressee_id,
                        status: f.status,
                        created_at: f.created_at,
                        user: summary,
                        recipient: summary,
                        name: summary.name,
                        username: summary.username,
                        level: summary.level,
                        xp: summary.xp,
                        avatar_id: summary.avatar_id,
                        guild_name: summary.guild_name,
                    };
                });

            const engagedUserIds = new Set<string>([effectiveUserId]);
            relevant.forEach((f: any) => {
                if (f.status === 'ACCEPTED' || f.status === 'PENDING') {
                    engagedUserIds.add(f.requester_id);
                    engagedUserIds.add(f.addressee_id);
                }
            });

            const availableExplorers = discoveredUsers
                .filter((u: any) => !engagedUserIds.has(u.id))
                .map((u: any) => buildExplorerSummary(u, guildMap.get(u.id)))
                .filter((u: any) =>
                    !cleanSearch ||
                    u.name.toLowerCase().includes(cleanSearch) ||
                    u.username.toLowerCase().includes(cleanSearch)
                );

            return {
                friends,
                pendingReceived,
                pendingSent,
                availableExplorers,
            };
        }
    }

    // 2. If userId is not a valid UUID yet, STILL fetch real users from DB if DB is reachable
    const dbUsers = await fetchUsersFromDb(cleanSearch, 200);
    if (dbUsers !== null) {
        const ids = dbUsers.map((u: any) => u.id);
        const guildMap = await fetchGuildMapForUsers(ids);
        const availableExplorers = dbUsers
            .map((u: any) => buildExplorerSummary(u, guildMap.get(u.id)))
            .filter((u: any) =>
                !cleanSearch ||
                u.name.toLowerCase().includes(cleanSearch) ||
                u.username.toLowerCase().includes(cleanSearch)
            );
        return {
            friends: [],
            pendingReceived: [],
            pendingSent: [],
            availableExplorers,
        };
    }

    // 3. Offline fallback ONLY when database is unreachable
    const allFriendships = Array.from(friendshipsStore.values());
    const relevant = allFriendships.filter(
        f => f.requester_id === userId || f.addressee_id === userId
    );

    const friends = relevant
        .filter(f => f.status === 'ACCEPTED')
        .map(f => {
            const friendId = f.requester_id === userId ? f.addressee_id : f.requester_id;
            const exp = SEED_EXPLORERS.find(e => e.id === friendId) || {
                id: friendId,
                name: 'Scholar Explorer',
                username: friendId,
                level: 10,
                xp: 2500,
                avatar_id: '1',
                streak_days: 5,
            };
            const summary = buildExplorerSummary(exp, 'Order of Numeromancy');
            return {
                ...summary,
                id: friendId,
                friend_id: friendId,
                friendship_id: f.id,
                friendshipId: f.id,
                requester_id: f.requester_id,
                addressee_id: f.addressee_id,
                status: f.status,
                created_at: f.created_at,
                friend: summary,
            };
        });

    const pendingReceived = relevant
        .filter(f => f.status === 'PENDING' && f.addressee_id === userId)
        .map(f => {
            const exp = SEED_EXPLORERS.find(e => e.id === f.requester_id) || {
                id: f.requester_id,
                name: 'Adventuring Scholar',
                username: f.requester_id,
                level: 8,
                xp: 1800,
                avatar_id: '1',
                streak_days: 4,
            };
            const summary = buildExplorerSummary(exp, 'Alchemical Conclave');
            return {
                id: f.id,
                friendship_id: f.id,
                friendshipId: f.id,
                requester_id: f.requester_id,
                addressee_id: f.addressee_id,
                status: f.status,
                created_at: f.created_at,
                user: summary,
                sender: summary,
                name: summary.name,
                username: summary.username,
                level: summary.level,
                xp: summary.xp,
                avatar_id: summary.avatar_id,
            };
        });

    const pendingSent = relevant
        .filter(f => f.status === 'PENDING' && f.requester_id === userId)
        .map(f => {
            const exp = SEED_EXPLORERS.find(e => e.id === f.addressee_id) || {
                id: f.addressee_id,
                name: 'Colleague',
                username: f.addressee_id,
                level: 9,
                xp: 2000,
                avatar_id: '1',
                streak_days: 3,
            };
            const summary = buildExplorerSummary(exp);
            return {
                id: f.id,
                friendship_id: f.id,
                friendshipId: f.id,
                requester_id: f.requester_id,
                addressee_id: f.addressee_id,
                friend_id: f.addressee_id,
                status: f.status,
                created_at: f.created_at,
                user: summary,
                recipient: summary,
                name: summary.name,
                username: summary.username,
                level: summary.level,
                xp: summary.xp,
                avatar_id: summary.avatar_id,
            };
        });

    const engagedUserIds = new Set<string>([userId]);
    relevant.forEach(f => {
        if (f.status === 'ACCEPTED' || f.status === 'PENDING') {
            engagedUserIds.add(f.requester_id);
            engagedUserIds.add(f.addressee_id);
        }
    });

    const availableExplorers = SEED_EXPLORERS
        .filter(e => !engagedUserIds.has(e.id))
        .map(e => buildExplorerSummary(e))
        .filter(e =>
            !cleanSearch ||
            e.name.toLowerCase().includes(cleanSearch) ||
            e.username.toLowerCase().includes(cleanSearch)
        );

    return {
        friends,
        pendingReceived,
        pendingSent,
        availableExplorers,
    };
}
