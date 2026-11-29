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
import { guild } from '../../data/model/guild.js';
import { guild_chat } from '../../data/model/guild_chat.js';
import { guild_member } from '../../data/model/guild_member.js';
import { user } from '../../data/model/user.js';
import { eq, desc, asc, and, or, ilike, inArray } from 'drizzle-orm';
import crypto from 'crypto';
import { getProfile, resolveUserUuid } from './user.js';

const DB_TIMEOUT_MS = 8000;

const SEED_GUILDS = [
    {
        id: 'guild-1',
        name: 'Order of Numeromancy',
        description: 'Scholars of algebra, geometry, and cosmic equations.',
        motto: 'Truth through Numbers',
        level: 5,
        member_count: 3,
        max_members: 30,
        tag: 'NUM',
        icon_index: 1,
        leader_id: 'user-euler'
    },
    {
        id: 'guild-2',
        name: 'Alchemical Conclave',
        description: 'Masters of elements, reactions, and physical sciences.',
        motto: 'Solve et Coagula',
        level: 4,
        member_count: 1,
        max_members: 25,
        tag: 'ALC',
        icon_index: 2,
        leader_id: 'user-curie'
    },
    {
        id: 'guild-3',
        name: 'Grand Chroniclers',
        description: 'Keepers of ancient lore, historical sagas, and epic chronicles.',
        motto: 'Memory Eternal',
        level: 3,
        member_count: 1,
        max_members: 20,
        tag: 'CHR',
        icon_index: 3,
        leader_id: 'user-hypatia'
    },
];

// In-memory state stores for offline resilience only
const guildsStore = new Map<string, any>(SEED_GUILDS.map(g => [g.id, { ...g }]));

const guildMembersStore = new Map<string, Set<string>>([
    ['guild-1', new Set(['demo-user-123', 'user-euler', 'user-turing'])],
    ['guild-2', new Set(['user-curie'])],
    ['guild-3', new Set(['user-hypatia'])],
]);

const guildMessagesStore = new Map<string, any[]>([
    ['guild-1', [
        {
            id: 'gm-101',
            guild_id: 'guild-1',
            from: 'user-euler',
            sender_id: 'user-euler',
            role: 'Leader',
            content: 'Welcome to Order of Numeromancy! May your calculations always balance.',
            text: 'Welcome to Order of Numeromancy! May your calculations always balance.',
            sent_at: new Date(Date.now() - 3600000).toISOString(),
            created_at: new Date(Date.now() - 3600000).toISOString(),
            sender_name: 'Arch-Mage Euler',
            sender_avatar: '2'
        },
    ]],
]);

function formatGuildMessage(msg: any, sender?: any, leaderId?: string) {
    const senderId = msg.from || msg.sender_id || '';
    const sentAt = msg.sent_at instanceof Date ? msg.sent_at.toISOString() : (msg.sent_at || msg.created_at || new Date().toISOString());
    const role = leaderId && senderId === leaderId ? 'Leader' : (msg.role || 'Member');
    return {
        id: msg.id,
        guild_id: msg.guild_id,
        from: senderId,
        sender_id: senderId,
        sender_name: sender?.name || msg.sender_name || 'Scholar',
        sender_avatar: String(sender?.avatar_id || msg.sender_avatar || '1'),
        role,
        content: msg.content || msg.text || '',
        text: msg.content || msg.text || '',
        sent_at: sentAt,
        created_at: sentAt,
    };
}

function makeHttpError(message: string, statusCode: number = 400): Error & { statusCode: number } {
    const err = new Error(message) as Error & { statusCode: number };
    err.statusCode = statusCode;
    return err;
}

function sanitizePostgrestPattern(q: string): string {
    return q.replace(/[%_*,()]/g, ' ').trim();
}

export async function getPublicGuilds(searchQuery?: string): Promise<any[]> {
    const trimmed = (searchQuery || '').trim();
    const cleanSearch = trimmed.toLowerCase();

    if (canUseSupabase()) {
        try {
            let gQuery = supabase.from('guild').select('*').order('level', { ascending: false });
            if (trimmed) {
                const safe = sanitizePostgrestPattern(trimmed);
                if (safe) {
                    gQuery = gQuery.or(`name.ilike.%${safe}%,tag.ilike.%${safe}%`);
                }
            }

            const [gRes, gmRes] = await Promise.all([
                withTimeout(gQuery, DB_TIMEOUT_MS),
                withTimeout(supabase.from('guild_member').select('guild_id'), DB_TIMEOUT_MS),
            ]);

            if (!gRes.error && Array.isArray(gRes.data)) {
                recordSupabaseSuccess();
                const counts = new Map<string, number>();
                for (const row of gmRes.data || []) {
                    counts.set(row.guild_id, (counts.get(row.guild_id) || 0) + 1);
                }

                const leaderIds = Array.from(new Set(gRes.data.map((g: any) => g.leader_id).filter(isValidUuid)));
                let leaderNames = new Map<string, string>();
                if (leaderIds.length > 0) {
                    const { data: leaders } = await withTimeout(
                        supabase.from('user').select('id, name').in('id', leaderIds),
                        DB_TIMEOUT_MS
                    );
                    if (leaders) {
                        leaderNames = new Map(leaders.map((u: any) => [u.id, u.name]));
                    }
                }

                const enriched = gRes.data.map((g: any) => {
                    const count = counts.has(g.id) ? counts.get(g.id)! : (Number(g.member_count) || 0);
                    const normalized = {
                        ...g,
                        leader_name: leaderNames.get(g.leader_id) || undefined,
                        member_count: count,
                        max_members: g.max_members || 30,
                        description: g.description || g.motto || 'Scholars uniting across KnowledgeVerse.',
                    };
                    guildsStore.set(g.id, normalized);
                    return normalized;
                });
                return enriched.filter((g: any) =>
                    !cleanSearch ||
                    String(g.name || '').toLowerCase().includes(cleanSearch) ||
                    String(g.tag || '').toLowerCase().includes(cleanSearch)
                );
            }
            if (gRes.error) recordSupabaseFailure(gRes.error);
        } catch (e) {
            recordSupabaseFailure(e);
        }
    }

    if (canUseDrizzle()) {
        try {
            const gPromise = trimmed
                ? db
                    .select()
                    .from(guild)
                    .where(or(ilike(guild.name, `%${trimmed}%`), ilike(guild.tag, `%${trimmed}%`)))
                    .orderBy(desc(guild.level))
                : db.select().from(guild).orderBy(desc(guild.level));

            const [gList, gmList] = await Promise.all([
                withTimeout(gPromise, DB_TIMEOUT_MS),
                withTimeout(db.select({ guild_id: guild_member.guild_id }).from(guild_member), DB_TIMEOUT_MS),
            ]);
            if (Array.isArray(gList)) {
                recordDrizzleSuccess();
                const counts = new Map<string, number>();
                for (const row of gmList || []) {
                    counts.set(row.guild_id, (counts.get(row.guild_id) || 0) + 1);
                }
                const leaderIds = Array.from(new Set(gList.map((g: any) => g.leader_id).filter(isValidUuid)));
                let leaderNames = new Map<string, string>();
                if (leaderIds.length > 0) {
                    const leaders = await withTimeout(
                        db.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, leaderIds)),
                        DB_TIMEOUT_MS
                    );
                    leaderNames = new Map((leaders || []).map((u: any) => [u.id, u.name]));
                }
                const enriched = gList.map((g: any) => {
                    const count = counts.has(g.id) ? counts.get(g.id)! : (Number(g.member_count) || 0);
                    const normalized = {
                        ...g,
                        leader_name: leaderNames.get(g.leader_id) || undefined,
                        member_count: count,
                        max_members: g.max_members || 30,
                        description: g.description || g.motto || 'Scholars uniting across KnowledgeVerse.',
                    };
                    guildsStore.set(g.id, normalized);
                    return normalized;
                });
                return enriched;
            }
        } catch (e) {
            recordDrizzleFailure(e);
        }
    }

    if (isDbConfigured()) {
        return [];
    }

    return Array.from(guildsStore.values())
        .filter(g => !isValidUuid(g.id))
        .filter(g =>
            !cleanSearch ||
            String(g.name || '').toLowerCase().includes(cleanSearch) ||
            String(g.tag || '').toLowerCase().includes(cleanSearch)
        );
}

export async function getGuildMessages(guildId: string): Promise<any[]> {
    if (isValidUuid(guildId) && canUseSupabase()) {
        try {
            const [gRes, mRes] = await Promise.all([
                withTimeout(supabase.from('guild').select('id, leader_id').eq('id', guildId).limit(1), DB_TIMEOUT_MS),
                withTimeout(
                    supabase
                        .from('guild_chat')
                        .select('*')
                        .eq('guild_id', guildId)
                        .order('sent_at', { ascending: false })
                        .limit(50),
                    DB_TIMEOUT_MS
                ),
            ]);

            if (!mRes.error && Array.isArray(mRes.data)) {
                recordSupabaseSuccess();
                const leaderId = gRes.data?.[0]?.leader_id;
                const chronological = [...mRes.data].reverse();
                const senderIds = Array.from(new Set(chronological.map((m: any) => m.from).filter((id: any) => isValidUuid(id))));
                let senderMap = new Map<string, any>();
                if (senderIds.length > 0) {
                    const { data: uList } = await withTimeout(
                        supabase.from('user').select('id, name, avatar_id').in('id', senderIds),
                        DB_TIMEOUT_MS
                    );
                    if (uList) {
                        senderMap = new Map(uList.map((u: any) => [u.id, u]));
                    }
                }
                return chronological.map((m: any) => formatGuildMessage(m, senderMap.get(m.from), leaderId));
            }
            if (mRes.error) recordSupabaseFailure(mRes.error);
        } catch (e) {
            recordSupabaseFailure(e);
        }
    }

    if (isValidUuid(guildId) && canUseDrizzle()) {
        try {
            const [guildRow] = await withTimeout(
                db.select({ id: guild.id, leader_id: guild.leader_id }).from(guild).where(eq(guild.id, guildId)).limit(1),
                DB_TIMEOUT_MS
            );
            const result = await withTimeout(
                db.select({
                    id: guild_chat.id,
                    guild_id: guild_chat.guild_id,
                    from: guild_chat.from,
                    content: guild_chat.content,
                    sent_at: guild_chat.sent_at,
                    sender_name: user.name,
                    sender_avatar: user.avatar_id
                })
                .from(guild_chat)
                .leftJoin(user, eq(guild_chat.from, user.id))
                .where(eq(guild_chat.guild_id, guildId))
                .orderBy(desc(guild_chat.sent_at))
                .limit(50),
                DB_TIMEOUT_MS
            );
            if (Array.isArray(result)) {
                recordDrizzleSuccess();
                const chronological = [...result].reverse();
                return chronological.map((m: any) =>
                    formatGuildMessage(m, { name: m.sender_name, avatar_id: m.sender_avatar }, guildRow?.leader_id)
                );
            }
        } catch (e) {
            recordDrizzleFailure(e);
        }
    }

    const stored = guildMessagesStore.get(guildId) || [];
    return [...stored].sort((a, b) => new Date(a.sent_at).getTime() - new Date(b.sent_at).getTime());
}

export async function getUserGuild(userId: string): Promise<{ guild: any; members: any[]; messages: any[] }> {
    const effectiveUserId = await resolveUserUuid(userId);

    // 1. Real UUID user flow (Supabase primary, Drizzle fallback)
    if (effectiveUserId) {
        if (canUseSupabase()) {
            try {
                const { data: memberships, error: memErr } = await withTimeout(
                    supabase.from('guild_member').select('guild_id').eq('user_id', effectiveUserId).limit(1),
                    DB_TIMEOUT_MS
                );
                if (!memErr) {
                    recordSupabaseSuccess();
                    const userGuildId = memberships && memberships.length > 0 ? memberships[0].guild_id : null;
                    if (!userGuildId) {
                        return { guild: null, members: [], messages: [] };
                    }

                    const [{ data: guilds }, { data: memberRows }, messages] = await Promise.all([
                        withTimeout(supabase.from('guild').select('*').eq('id', userGuildId).limit(1), DB_TIMEOUT_MS),
                        withTimeout(
                            supabase
                                .from('guild_member')
                                .select('*')
                                .eq('guild_id', userGuildId)
                                .order('joined_at', { ascending: true }),
                            DB_TIMEOUT_MS
                        ),
                        getGuildMessages(userGuildId),
                    ]);

                    const currentGuild = guilds && guilds.length > 0 ? { ...guilds[0] } : null;
                    if (!currentGuild) {
                        return { guild: null, members: [], messages: [] };
                    }

                    const memberUserIds = (memberRows || []).map((m: any) => m.user_id).filter(Boolean);
                    let usersData: any[] = [];
                    if (memberUserIds.length > 0) {
                        const { data: u } = await withTimeout(
                            supabase.from('user').select('id, name, username, level, xp, avatar_id').in('id', memberUserIds),
                            DB_TIMEOUT_MS
                        );
                        if (u) usersData = u;
                    }

                    const members = (memberRows || []).map((m: any) => {
                        const u = usersData.find((x: any) => x.id === m.user_id) || {};
                        const xpVal = Number(u.xp) || 0;
                        return {
                            id: m.user_id,
                            name: u.name || u.username || 'Scholar Explorer',
                            username: u.username || m.user_id,
                            level: Number(u.level) || 1,
                            xp: xpVal,
                            weekly_xp: xpVal,
                            avatar_id: String(u.avatar_id || '1'),
                            role: m.user_id === currentGuild.leader_id ? 'Leader' : 'Member',
                            joined_at: m.joined_at,
                        };
                    });

                    currentGuild.member_count = members.length;
                    currentGuild.max_members = currentGuild.max_members || 30;
                    guildsStore.set(currentGuild.id, currentGuild);

                    return {
                        guild: currentGuild,
                        members,
                        messages,
                    };
                }
                recordSupabaseFailure(memErr);
            } catch (e: any) {
                recordSupabaseFailure(e);
            }
        }

        if (canUseDrizzle()) {
            try {
                const membership = await withTimeout(
                    db.select().from(guild_member).where(eq(guild_member.user_id, effectiveUserId)).limit(1),
                    DB_TIMEOUT_MS
                );
                recordDrizzleSuccess();

                const userGuildId = membership.length > 0 ? membership[0].guild_id : null;
                if (!userGuildId) {
                    return { guild: null, members: [], messages: [] };
                }

                const [[userGuild], rawMembers, messages] = await Promise.all([
                    withTimeout(db.select().from(guild).where(eq(guild.id, userGuildId)).limit(1), DB_TIMEOUT_MS),
                    withTimeout(
                        db
                            .select({
                                id: user.id,
                                name: user.name,
                                username: user.username,
                                level: user.level,
                                xp: user.xp,
                                avatar_id: user.avatar_id,
                                joined_at: guild_member.joined_at,
                            })
                            .from(guild_member)
                            .innerJoin(user, eq(guild_member.user_id, user.id))
                            .where(eq(guild_member.guild_id, userGuildId))
                            .orderBy(asc(guild_member.joined_at)),
                        DB_TIMEOUT_MS
                    ),
                    getGuildMessages(userGuildId),
                ]);

                if (!userGuild) {
                    return { guild: null, members: [], messages: [] };
                }

                const members = rawMembers.map((m: any) => ({
                    ...m,
                    weekly_xp: Number(m.xp) || 0,
                    avatar_id: String(m.avatar_id || '1'),
                    role: m.id === userGuild.leader_id ? 'Leader' : 'Member',
                }));

                const normalizedGuild = {
                    ...userGuild,
                    member_count: members.length,
                    max_members: 30,
                };
                return { guild: normalizedGuild, members, messages };
            } catch (e: any) {
                recordDrizzleFailure(e);
            }
        }

        return { guild: null, members: [], messages: [] };
    }

    if (isDbConfigured()) {
        return { guild: null, members: [], messages: [] };
    }

    // 2. Fallback in-memory store ONLY when DB is not configured
    let targetGuildId: string | null = null;
    for (const [gId, members] of guildMembersStore.entries()) {
        if (members.has(userId)) {
            targetGuildId = gId;
            break;
        }
    }

    if (!targetGuildId && (userId === 'demo-user-123' || userId.includes('demo'))) {
        if (guildsStore.has('guild-1')) {
            targetGuildId = 'guild-1';
            guildMembersStore.get('guild-1')?.add(userId);
        }
    }

    if (!targetGuildId || !guildsStore.has(targetGuildId)) {
        return { guild: null, members: [], messages: [] };
    }

    const currentGuild = guildsStore.get(targetGuildId);
    const memberSet = guildMembersStore.get(targetGuildId) || new Set([userId]);
    const members = Array.from(memberSet).map((mId, index) => ({
        id: mId,
        name:
            mId === userId
                ? 'Alchemist Nova'
                : mId === 'user-euler'
                    ? 'Arch-Mage Euler'
                    : mId === 'user-turing'
                        ? 'Ciphermaster Alan'
                        : `Scholar ${index + 1}`,
        username: mId,
        level: mId === userId ? 12 : 10 + index * 2,
        xp: mId === userId ? 4200 : 3000 + index * 500,
        weekly_xp: mId === userId ? 4200 : 3000 + index * 500,
        avatar_id: (index + 1).toString(),
        role: mId === currentGuild.leader_id ? 'Leader' : 'Member',
        joined_at: new Date(Date.now() - 86400000 * (index + 1)).toISOString(),
    }));

    const messages = await getGuildMessages(targetGuildId);

    return {
        guild: { ...currentGuild, member_count: members.length },
        members,
        messages,
    };
}

export async function createGuild(leaderId: string, name: string, tag: string, motto: string): Promise<any> {
    const cleanName = (name || '').trim();
    const cleanTag = (tag || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    const cleanMotto = (motto || '').trim() || 'Knowledge is the Ultimate Spell';

    if (cleanName.length < 2) {
        throw makeHttpError('Guild name must be at least 2 characters.', 400);
    }
    if (cleanTag.length < 2 || cleanTag.length > 5) {
        throw makeHttpError('Guild tag must be 2 to 5 alphanumeric characters.', 400);
    }

    const resolvedLeaderId = (await resolveUserUuid(leaderId)) || leaderId;

    if (!isValidUuid(resolvedLeaderId)) {
        if (isDbConfigured()) {
            throw makeHttpError('Please register or sync your explorer account before creating a guild.', 400);
        }
    }

    const newGuildId = isValidUuid(resolvedLeaderId)
        ? crypto.randomUUID()
        : `guild-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;

    const newGuild: any = {
        id: newGuildId,
        leader_id: resolvedLeaderId,
        name: cleanName,
        tag: cleanTag,
        motto: cleanMotto,
        description: cleanMotto,
        level: 1,
        member_count: 1,
        max_members: 30,
        icon_index: Math.floor(Math.random() * 5) + 1,
        created_at: new Date().toISOString(),
    };

    if (isValidUuid(resolvedLeaderId)) {
        if (canUseSupabase()) {
            try {
                const { data: existingMember } = await withTimeout(
                    supabase.from('guild_member').select('guild_id').eq('user_id', resolvedLeaderId).limit(1),
                    DB_TIMEOUT_MS
                );
                if (existingMember && existingMember.length > 0) {
                    throw makeHttpError('Leave your current guild before creating a new one.', 400);
                }

                const { data: existingTag } = await withTimeout(
                    supabase.from('guild').select('id').eq('tag', cleanTag).limit(1),
                    DB_TIMEOUT_MS
                );
                if (existingTag && existingTag.length > 0) {
                    throw makeHttpError(`Guild tag [${cleanTag}] is already taken.`, 400);
                }

                const { data: insertedGuild, error: gErr } = await withTimeout(
                    supabase
                        .from('guild')
                        .insert({
                            id: newGuildId,
                            leader_id: resolvedLeaderId,
                            name: cleanName,
                            tag: cleanTag,
                            motto: cleanMotto,
                            level: 1,
                            member_count: 1,
                        })
                        .select()
                        .single(),
                    DB_TIMEOUT_MS
                );

                if (gErr) {
                    if (String(gErr.message || '').toLowerCase().includes('unique')) {
                        throw makeHttpError(`Guild tag [${cleanTag}] is already taken.`, 400);
                    }
                    throw makeHttpError(gErr.message, 400);
                }

                const { error: mErr } = await withTimeout(
                    supabase.from('guild_member').insert({ guild_id: newGuildId, user_id: resolvedLeaderId }),
                    DB_TIMEOUT_MS
                );
                if (mErr) {
                    throw makeHttpError(mErr.message, 400);
                }

                await withTimeout(
                    supabase.from('guild_chat').insert({
                        guild_id: newGuildId,
                        from: resolvedLeaderId,
                        content: `Welcome to ${cleanName}! The guild hall is now open.`,
                    }),
                    DB_TIMEOUT_MS
                );

                recordSupabaseSuccess();
                const merged = { ...newGuild, ...(insertedGuild || {}) };
                guildsStore.set(newGuildId, merged);
                guildMembersStore.set(newGuildId, new Set([resolvedLeaderId]));
                return merged;
            } catch (e: any) {
                if (e?.statusCode) throw e;
                recordSupabaseFailure(e);
            }
        }

        if (canUseDrizzle()) {
            try {
                const existingMem = await withTimeout(
                    db.select().from(guild_member).where(eq(guild_member.user_id, resolvedLeaderId)).limit(1),
                    DB_TIMEOUT_MS
                );
                if (existingMem && existingMem.length > 0) {
                    throw makeHttpError('Leave your current guild before creating a new one.', 400);
                }
                const existingTag = await withTimeout(
                    db.select().from(guild).where(eq(guild.tag, cleanTag)).limit(1),
                    DB_TIMEOUT_MS
                );
                if (existingTag && existingTag.length > 0) {
                    throw makeHttpError(`Guild tag [${cleanTag}] is already taken.`, 400);
                }

                const [saved] = await withTimeout(
                    db
                        .insert(guild)
                        .values({
                            id: newGuildId,
                            leader_id: resolvedLeaderId,
                            name: cleanName,
                            tag: cleanTag,
                            motto: cleanMotto,
                            level: 1,
                            member_count: 1,
                        })
                        .returning(),
                    DB_TIMEOUT_MS
                );
                await db.insert(guild_member).values({ guild_id: newGuildId, user_id: resolvedLeaderId }).onConflictDoNothing();
                await db.insert(guild_chat).values({
                    guild_id: newGuildId,
                    from: resolvedLeaderId,
                    content: `Welcome to ${cleanName}! The guild hall is now open.`,
                });
                recordDrizzleSuccess();
                const merged = { ...newGuild, ...(saved || {}) };
                guildsStore.set(newGuildId, merged);
                guildMembersStore.set(newGuildId, new Set([resolvedLeaderId]));
                return merged;
            } catch (e: any) {
                if (e?.statusCode) throw e;
                recordDrizzleFailure(e);
            }
        }

        if (isDbConfigured()) {
            throw makeHttpError('Unable to create guild in database right now.', 503);
        }
    }

    guildsStore.set(newGuildId, newGuild);
    guildMembersStore.set(newGuildId, new Set([resolvedLeaderId]));
    guildMessagesStore.set(newGuildId, [
        formatGuildMessage(
            {
                id: `gm-${Date.now()}`,
                guild_id: newGuildId,
                from: resolvedLeaderId,
                content: `Welcome to ${cleanName}! The guild is officially established.`,
                sent_at: new Date().toISOString(),
                sender_name: 'Guild Founder',
                sender_avatar: '1',
            },
            undefined,
            resolvedLeaderId
        ),
    ]);

    return newGuild;
}

export async function joinGuild(userId: string, guildId: string): Promise<{ success: boolean; error?: string; statusCode?: number }> {
    const resolvedUserId = (await resolveUserUuid(userId)) || userId;

    if (isValidUuid(resolvedUserId) && isValidUuid(guildId)) {
        if (canUseSupabase()) {
            try {
                const [{ data: guildRows }, { data: currentMem }] = await Promise.all([
                    withTimeout(supabase.from('guild').select('*').eq('id', guildId).limit(1), DB_TIMEOUT_MS),
                    withTimeout(supabase.from('guild_member').select('guild_id').eq('user_id', resolvedUserId).limit(1), DB_TIMEOUT_MS),
                ]);

                if (!guildRows || guildRows.length === 0) {
                    return { success: false, statusCode: 404, error: 'Guild not found.' };
                }

                if (currentMem && currentMem.length > 0) {
                    if (currentMem[0].guild_id === guildId) {
                        recordSupabaseSuccess();
                        return { success: true };
                    }
                    return {
                        success: false,
                        statusCode: 400,
                        error: 'You already belong to a guild. Leave your current guild first.',
                    };
                }

                const { error: insErr } = await withTimeout(
                    supabase.from('guild_member').insert({ guild_id: guildId, user_id: resolvedUserId }),
                    DB_TIMEOUT_MS
                );
                if (insErr) {
                    return { success: false, statusCode: 400, error: insErr.message };
                }

                const { count } = await withTimeout(
                    supabase.from('guild_member').select('user_id', { count: 'exact', head: true }).eq('guild_id', guildId),
                    DB_TIMEOUT_MS
                );
                await withTimeout(
                    supabase.from('guild').update({ member_count: count || 1 }).eq('id', guildId),
                    DB_TIMEOUT_MS
                );
                recordSupabaseSuccess();
                return { success: true };
            } catch (e) {
                recordSupabaseFailure(e);
            }
        }

        if (canUseDrizzle()) {
            try {
                const [gRow] = await withTimeout(db.select().from(guild).where(eq(guild.id, guildId)).limit(1), DB_TIMEOUT_MS);
                if (!gRow) {
                    return { success: false, statusCode: 404, error: 'Guild not found.' };
                }

                const existing = await withTimeout(
                    db.select().from(guild_member).where(eq(guild_member.user_id, resolvedUserId)).limit(1),
                    DB_TIMEOUT_MS
                );
                if (existing.length > 0) {
                    if (existing[0].guild_id === guildId) {
                        recordDrizzleSuccess();
                        return { success: true };
                    }
                    return {
                        success: false,
                        statusCode: 400,
                        error: 'You already belong to a guild. Leave your current guild first.',
                    };
                }

                await withTimeout(
                    db.insert(guild_member).values({ guild_id: guildId, user_id: resolvedUserId }).onConflictDoNothing(),
                    DB_TIMEOUT_MS
                );
                const allMembers = await db.select().from(guild_member).where(eq(guild_member.guild_id, guildId));
                await db.update(guild).set({ member_count: allMembers.length }).where(eq(guild.id, guildId));
                recordDrizzleSuccess();
                return { success: true };
            } catch (e) {
                recordDrizzleFailure(e);
            }
        }

        if (isDbConfigured()) {
            return { success: false, statusCode: 503, error: 'Unable to join guild in database right now.' };
        }
    } else if (isDbConfigured()) {
        return {
            success: false,
            statusCode: 400,
            error: 'Please register or sync your explorer account before joining a guild.',
        };
    }

    const targetGuild = guildsStore.get(guildId);
    if (!targetGuild) {
        return { success: false, statusCode: 404, error: 'Guild not found' };
    }
    for (const [otherGId, memSet] of guildMembersStore.entries()) {
        if (otherGId !== guildId && memSet.has(resolvedUserId)) {
            memSet.delete(resolvedUserId);
            const oldG = guildsStore.get(otherGId);
            if (oldG) oldG.member_count = memSet.size;
        }
    }
    if (!guildMembersStore.has(guildId)) {
        guildMembersStore.set(guildId, new Set());
    }
    const memberSet = guildMembersStore.get(guildId)!;
    memberSet.add(resolvedUserId);
    targetGuild.member_count = memberSet.size;
    return { success: true };
}

export async function leaveGuild(userId: string, guildId: string): Promise<boolean> {
    const resolvedUserId = (await resolveUserUuid(userId)) || userId;
    let dbHandled = false;

    if (isValidUuid(resolvedUserId) && isValidUuid(guildId)) {
        if (canUseSupabase()) {
            try {
                await withTimeout(
                    supabase.from('guild_member').delete().eq('guild_id', guildId).eq('user_id', resolvedUserId),
                    DB_TIMEOUT_MS
                );

                const [{ data: guildRows }, { data: remaining }] = await Promise.all([
                    withTimeout(supabase.from('guild').select('*').eq('id', guildId).limit(1), DB_TIMEOUT_MS),
                    withTimeout(
                        supabase
                            .from('guild_member')
                            .select('user_id, joined_at')
                            .eq('guild_id', guildId)
                            .order('joined_at', { ascending: true }),
                        DB_TIMEOUT_MS
                    ),
                ]);

                const rem = remaining || [];
                const g = guildRows?.[0];
                if (rem.length === 0) {
                    await withTimeout(supabase.from('guild_chat').delete().eq('guild_id', guildId), DB_TIMEOUT_MS);
                    await withTimeout(supabase.from('guild').delete().eq('id', guildId), DB_TIMEOUT_MS);
                } else {
                    const patch: any = { member_count: rem.length };
                    if (g && g.leader_id === resolvedUserId) {
                        patch.leader_id = rem[0].user_id;
                    }
                    await withTimeout(supabase.from('guild').update(patch).eq('id', guildId), DB_TIMEOUT_MS);
                }

                recordSupabaseSuccess();
                dbHandled = true;
            } catch (e) {
                recordSupabaseFailure(e);
            }
        }

        if (!dbHandled && canUseDrizzle()) {
            try {
                await withTimeout(
                    db.delete(guild_member).where(and(eq(guild_member.guild_id, guildId), eq(guild_member.user_id, resolvedUserId))),
                    DB_TIMEOUT_MS
                );
                const [g] = await db.select().from(guild).where(eq(guild.id, guildId)).limit(1);
                const rem = await db
                    .select()
                    .from(guild_member)
                    .where(eq(guild_member.guild_id, guildId))
                    .orderBy(asc(guild_member.joined_at));

                if (rem.length === 0) {
                    await db.delete(guild_chat).where(eq(guild_chat.guild_id, guildId));
                    await db.delete(guild).where(eq(guild.id, guildId));
                } else {
                    const patch: any = { member_count: rem.length };
                    if (g && g.leader_id === resolvedUserId) {
                        patch.leader_id = rem[0].user_id;
                    }
                    await db.update(guild).set(patch).where(eq(guild.id, guildId));
                }
                recordDrizzleSuccess();
                dbHandled = true;
            } catch (e) {
                recordDrizzleFailure(e);
            }
        }
    }

    const targetGuild = guildsStore.get(guildId);
    const memberSet = guildMembersStore.get(guildId);
    if (memberSet && memberSet.has(resolvedUserId)) {
        memberSet.delete(resolvedUserId);
        if (memberSet.size === 0) {
            guildsStore.delete(guildId);
            guildMembersStore.delete(guildId);
        } else if (targetGuild) {
            targetGuild.member_count = memberSet.size;
            if (targetGuild.leader_id === resolvedUserId) {
                targetGuild.leader_id = Array.from(memberSet)[0];
            }
        }
    }

    return true;
}

export async function kickGuildMember(
    guildId: string,
    leaderId: string,
    targetUserId: string
): Promise<{ success: boolean; error?: string; statusCode?: number }> {
    const resolvedLeaderId = (await resolveUserUuid(leaderId)) || leaderId;
    const resolvedTargetId = (await resolveUserUuid(targetUserId)) || targetUserId;

    if (!guildId || !resolvedLeaderId || !resolvedTargetId) {
        return { success: false, statusCode: 400, error: 'guildId, leaderId, and targetUserId are required.' };
    }
    if (resolvedLeaderId === resolvedTargetId) {
        return { success: false, statusCode: 400, error: 'You cannot kick yourself; use Leave or Disband Guild.' };
    }

    if (isValidUuid(guildId) && isValidUuid(resolvedLeaderId) && isValidUuid(resolvedTargetId)) {
        if (canUseSupabase()) {
            try {
                const { data: guildRows } = await withTimeout(
                    supabase.from('guild').select('*').eq('id', guildId).limit(1),
                    DB_TIMEOUT_MS
                );
                const g = guildRows?.[0];
                if (!g) return { success: false, statusCode: 404, error: 'Guild not found.' };
                if (g.leader_id !== resolvedLeaderId) {
                    return { success: false, statusCode: 403, error: 'Only the Guild Leader can remove members.' };
                }

                await withTimeout(
                    supabase.from('guild_member').delete().eq('guild_id', guildId).eq('user_id', resolvedTargetId),
                    DB_TIMEOUT_MS
                );
                const { count } = await withTimeout(
                    supabase.from('guild_member').select('user_id', { count: 'exact', head: true }).eq('guild_id', guildId),
                    DB_TIMEOUT_MS
                );
                await withTimeout(
                    supabase.from('guild').update({ member_count: count || 1 }).eq('id', guildId),
                    DB_TIMEOUT_MS
                );
                recordSupabaseSuccess();
                return { success: true };
            } catch (e) {
                recordSupabaseFailure(e);
            }
        }

        if (canUseDrizzle()) {
            try {
                const [g] = await db.select().from(guild).where(eq(guild.id, guildId)).limit(1);
                if (!g) return { success: false, statusCode: 404, error: 'Guild not found.' };
                if (g.leader_id !== resolvedLeaderId) {
                    return { success: false, statusCode: 403, error: 'Only the Guild Leader can remove members.' };
                }

                await db.delete(guild_member).where(and(eq(guild_member.guild_id, guildId), eq(guild_member.user_id, resolvedTargetId)));
                const rem = await db.select().from(guild_member).where(eq(guild_member.guild_id, guildId));
                await db.update(guild).set({ member_count: rem.length }).where(eq(guild.id, guildId));
                recordDrizzleSuccess();
                return { success: true };
            } catch (e) {
                recordDrizzleFailure(e);
            }
        }
    }

    const gMem = guildsStore.get(guildId);
    if (!gMem) return { success: false, statusCode: 404, error: 'Guild not found.' };
    if (gMem.leader_id !== resolvedLeaderId) {
        return { success: false, statusCode: 403, error: 'Only the Guild Leader can remove members.' };
    }
    const set = guildMembersStore.get(guildId);
    set?.delete(resolvedTargetId);
    gMem.member_count = set ? set.size : gMem.member_count;
    return { success: true };
}

export async function disbandGuild(
    guildId: string,
    leaderId: string
): Promise<{ success: boolean; error?: string; statusCode?: number }> {
    const resolvedLeaderId = (await resolveUserUuid(leaderId)) || leaderId;

    if (!guildId || !resolvedLeaderId) {
        return { success: false, statusCode: 400, error: 'guildId and leaderId are required.' };
    }

    if (isValidUuid(guildId) && isValidUuid(resolvedLeaderId)) {
        let dbHandled = false;
        if (canUseSupabase()) {
            try {
                const { data: guildRows } = await withTimeout(
                    supabase.from('guild').select('*').eq('id', guildId).limit(1),
                    DB_TIMEOUT_MS
                );
                const g = guildRows?.[0];
                if (!g) return { success: false, statusCode: 404, error: 'Guild not found.' };
                if (g.leader_id !== resolvedLeaderId) {
                    return { success: false, statusCode: 403, error: 'Only the Guild Leader can disband the guild.' };
                }

                await withTimeout(supabase.from('guild_chat').delete().eq('guild_id', guildId), DB_TIMEOUT_MS);
                await withTimeout(supabase.from('guild_member').delete().eq('guild_id', guildId), DB_TIMEOUT_MS);
                await withTimeout(supabase.from('guild').delete().eq('id', guildId), DB_TIMEOUT_MS);
                recordSupabaseSuccess();
                dbHandled = true;
            } catch (e) {
                recordSupabaseFailure(e);
            }
        }

        if (!dbHandled && canUseDrizzle()) {
            try {
                const [g] = await db.select().from(guild).where(eq(guild.id, guildId)).limit(1);
                if (!g) return { success: false, statusCode: 404, error: 'Guild not found.' };
                if (g.leader_id !== resolvedLeaderId) {
                    return { success: false, statusCode: 403, error: 'Only the Guild Leader can disband the guild.' };
                }
                await db.delete(guild_chat).where(eq(guild_chat.guild_id, guildId));
                await db.delete(guild_member).where(eq(guild_member.guild_id, guildId));
                await db.delete(guild).where(eq(guild.id, guildId));
                recordDrizzleSuccess();
                dbHandled = true;
            } catch (e) {
                recordDrizzleFailure(e);
            }
        }
    } else {
        const gMem = guildsStore.get(guildId);
        if (!gMem) return { success: false, statusCode: 404, error: 'Guild not found.' };
        if (gMem.leader_id !== resolvedLeaderId) {
            return { success: false, statusCode: 403, error: 'Only the Guild Leader can disband the guild.' };
        }
    }

    guildsStore.delete(guildId);
    guildMembersStore.delete(guildId);
    guildMessagesStore.delete(guildId);
    return { success: true };
}

export async function sendGuildMessage(guildId: string, senderId: string, text: string): Promise<any> {
    const cleanText = (text || '').trim();
    if (!cleanText) {
        throw makeHttpError('Message text cannot be empty.', 400);
    }

    const resolvedSenderId = (await resolveUserUuid(senderId)) || senderId;
    let senderProfile: any = null;
    if (isValidUuid(resolvedSenderId)) {
        senderProfile = await getProfile(resolvedSenderId).catch(() => null);
    }

    const msgId = isValidUuid(guildId) ? crypto.randomUUID() : `gm-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
    let leaderId: string | undefined = guildsStore.get(guildId)?.leader_id;

    if (isValidUuid(guildId) && isValidUuid(resolvedSenderId)) {
        if (canUseSupabase()) {
            try {
                if (!leaderId) {
                    const { data: gRow } = await withTimeout(
                        supabase.from('guild').select('leader_id').eq('id', guildId).limit(1),
                        DB_TIMEOUT_MS
                    );
                    leaderId = gRow?.[0]?.leader_id;
                }

                const { data: saved, error } = await withTimeout(
                    supabase
                        .from('guild_chat')
                        .insert({
                            id: msgId,
                            guild_id: guildId,
                            from: resolvedSenderId,
                            content: cleanText,
                        })
                        .select()
                        .single(),
                    DB_TIMEOUT_MS
                );

                if (!error && saved) {
                    recordSupabaseSuccess();
                    return formatGuildMessage(
                        saved,
                        senderProfile || { name: 'Scholar', avatar_id: '1' },
                        leaderId
                    );
                }
            } catch (e) {
                recordSupabaseFailure(e);
            }
        }

        if (canUseDrizzle()) {
            try {
                if (!leaderId) {
                    const [gRow] = await db.select({ leader_id: guild.leader_id }).from(guild).where(eq(guild.id, guildId)).limit(1);
                    leaderId = gRow?.leader_id;
                }
                const [saved] = await withTimeout(
                    db
                        .insert(guild_chat)
                        .values({
                            id: msgId,
                            guild_id: guildId,
                            from: resolvedSenderId,
                            content: cleanText,
                        })
                        .returning(),
                    DB_TIMEOUT_MS
                );
                if (saved) {
                    recordDrizzleSuccess();
                    return formatGuildMessage(
                        saved,
                        senderProfile || { name: 'Scholar', avatar_id: '1' },
                        leaderId
                    );
                }
            } catch (e) {
                recordDrizzleFailure(e);
            }
        }

        if (isDbConfigured()) {
            throw makeHttpError('Failed to save guild chat message to database.', 503);
        }
    }

    const msg = formatGuildMessage(
        {
            id: msgId,
            guild_id: guildId,
            from: resolvedSenderId,
            content: cleanText,
            sent_at: new Date().toISOString(),
            sender_name: senderProfile?.name || (resolvedSenderId === 'demo-user-123' ? 'Alchemist Nova' : 'Scholar'),
            sender_avatar: senderProfile?.avatar_id || '1',
        },
        senderProfile,
        leaderId
    );

    const messages = guildMessagesStore.get(guildId) || [];
    messages.push(msg);
    guildMessagesStore.set(guildId, messages);
    return msg;
}
