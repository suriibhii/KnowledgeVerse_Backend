import {
    db,
    supabase,
    computeLevel,
    canUseSupabase,
    canUseDrizzle,
    recordSupabaseSuccess,
    recordSupabaseFailure,
    recordDrizzleSuccess,
    recordDrizzleFailure,
    withTimeout,
    isValidUuid
} from './shared.js';
import { user } from '../../data/model/user.js';
import { classTable } from '../../data/model/class.js';
import { resolveClassRow } from './class.js';
import { eq, and, or, ilike } from 'drizzle-orm';
import bcrypt from 'bcrypt';
import crypto from 'crypto';

const SEED_USERS = [
    {
        id: 'demo-user-123',
        name: 'Alchemist Nova',
        username: 'alchemistnova',
        password: '',
        email: 'nova@knowledgeverse.local',
        level: 12,
        xp: 4200,
        coins: 1450,
        gems: 85,
        energy: 90,
        streak_days: 7,
        avatar_id: '1',
        class_id: '00000010-0001-0000-0000-000000000000',
        difficulty: 'Medium',
        grade: 'Class 10',
        curriculum: 'CBSE',
        subjects: ['Mathematics', 'Computer Science', 'Physics'],
        created_at: new Date(Date.now() - 86400000 * 30).toISOString()
    },
    {
        id: 'user-euler',
        name: 'Arch-Mage Euler',
        username: 'euler',
        password: '',
        email: 'euler@knowledgeverse.local',
        level: 18,
        xp: 9500,
        coins: 3200,
        gems: 210,
        energy: 100,
        streak_days: 28,
        avatar_id: '2',
        class_id: '00000010-0001-0000-0000-000000000000',
        difficulty: 'Hard',
        grade: 'Class 10',
        curriculum: 'CBSE',
        subjects: ['Mathematics', 'Physics'],
        created_at: new Date(Date.now() - 86400000 * 60).toISOString()
    },
    {
        id: 'user-hypatia',
        name: 'Sage Hypatia',
        username: 'hypatia',
        password: '',
        email: 'hypatia@knowledgeverse.local',
        level: 15,
        xp: 7100,
        coins: 2100,
        gems: 140,
        energy: 95,
        streak_days: 19,
        avatar_id: '3',
        class_id: '00000010-0001-0000-0000-000000000000',
        difficulty: 'Medium',
        grade: 'Class 10',
        curriculum: 'CBSE',
        subjects: ['Mathematics', 'History'],
        created_at: new Date(Date.now() - 86400000 * 45).toISOString()
    },
    {
        id: 'user-curie',
        name: 'Grand Alchemist Curie',
        username: 'curie',
        password: '',
        email: 'curie@knowledgeverse.local',
        level: 16,
        xp: 8200,
        coins: 2600,
        gems: 180,
        energy: 100,
        streak_days: 21,
        avatar_id: '4',
        class_id: '00000010-0001-0000-0000-000000000000',
        difficulty: 'Hard',
        grade: 'Class 10',
        curriculum: 'CBSE',
        subjects: ['Chemistry', 'Physics'],
        created_at: new Date(Date.now() - 86400000 * 50).toISOString()
    },
    {
        id: 'user-turing',
        name: 'Ciphermaster Alan',
        username: 'turing',
        password: '',
        email: 'turing@knowledgeverse.local',
        level: 14,
        xp: 6400,
        coins: 1900,
        gems: 120,
        energy: 85,
        streak_days: 14,
        avatar_id: '5',
        class_id: '00000010-0001-0000-0000-000000000000',
        difficulty: 'Medium',
        grade: 'Class 10',
        curriculum: 'CBSE',
        subjects: ['Computer Science', 'Mathematics'],
        created_at: new Date(Date.now() - 86400000 * 40).toISOString()
    }
];

const userProfilesStore = new Map<string, any>(SEED_USERS.map(u => [u.id, { ...u }]));

export async function resolveUserUuid(userIdOrName?: string | null): Promise<string | null> {
    const raw = (userIdOrName || '').trim();
    if (!raw) return null;
    if (isValidUuid(raw)) return raw;
    if (raw === 'demo-user-123' || raw.startsWith('duelist_') || raw.startsWith('user-')) {
        return null;
    }

    const cleanLower = raw.toLowerCase();
    const compactLower = cleanLower.replace(/\s+/g, '');

    if (canUseSupabase()) {
        try {
            const safeRaw = raw.replace(/[,()]/g, ' ').trim();
            const { data, error } = await withTimeout(
                supabase
                    .from('user')
                    .select('id')
                    .or(`username.ilike.${compactLower},username.ilike.${cleanLower},name.ilike.${safeRaw}`)
                    .limit(1),
                8000
            );
            if (!error) {
                recordSupabaseSuccess();
                if (data && data.length > 0 && isValidUuid(data[0].id)) {
                    return data[0].id;
                }
            }
        } catch (e) {
            recordSupabaseFailure(e);
        }
    }

    if (canUseDrizzle()) {
        try {
            const rows = await withTimeout(
                db
                    .select({ id: user.id })
                    .from(user)
                    .where(or(ilike(user.username, compactLower), ilike(user.username, cleanLower), ilike(user.name, raw)))
                    .limit(1),
                8000
            );
            recordDrizzleSuccess();
            if (rows && rows.length > 0 && isValidUuid(rows[0].id)) {
                return rows[0].id;
            }
        } catch (e) {
            recordDrizzleFailure(e);
        }
    }

    return null;
}

export async function isUsernameTaken(username: string, excludeUserId?: string): Promise<boolean> {
    const cleanUser = username.trim().toLowerCase();
    const compactUser = cleanUser.replace(/\s/g, '');

    // Check in-memory store first (only real/seed matches)
    for (const u of userProfilesStore.values()) {
        if (
            u.username?.toLowerCase() === cleanUser ||
            u.username?.toLowerCase() === compactUser ||
            u.name?.toLowerCase().replace(/\s/g, '') === compactUser
        ) {
            if (excludeUserId && u.id === excludeUserId) continue;
            return true;
        }
    }

    if (canUseSupabase()) {
        try {
            const { data, error } = await withTimeout(
                supabase.from('user').select('id, username').ilike('username', compactUser).limit(1),
                8000
            );
            if (!error) {
                recordSupabaseSuccess();
                if (data && data.length > 0) {
                    if (excludeUserId && data[0].id === excludeUserId) return false;
                    return true;
                }
            }
        } catch (e) {
            recordSupabaseFailure(e);
        }
    }

    if (canUseDrizzle()) {
        try {
            const existing = await withTimeout(
                db.select().from(user).where(ilike(user.username, compactUser)).limit(1),
                8000
            );
            recordDrizzleSuccess();
            if (existing && existing.length > 0) {
                if (excludeUserId && existing[0].id === excludeUserId) return false;
                return true;
            }
        } catch (e) {
            recordDrizzleFailure(e);
        }
    }

    return false;
}

export async function authenticateUser(username: string, password: string, { email }: { email?: string }): Promise<any | null> {
    const cleanUser = username.trim().toLowerCase();
    const compactUser = cleanUser.replace(/\s/g, '');
    let existingUser: any = null;

    if (canUseSupabase()) {
        try {
            const { data } = await withTimeout(
                supabase
                    .from('user')
                    .select('*')
                    .or(`username.eq.${compactUser},username.eq.${cleanUser},name.ilike.${username.trim()}`)
                    .limit(1),
                8000
            );
            if (data && data.length > 0) {
                existingUser = data[0];
                recordSupabaseSuccess();
            }
        } catch (e) {
            recordSupabaseFailure(e);
        }
    }

    if (!existingUser && canUseDrizzle()) {
        try {
            let [existing] = await withTimeout(
                db.select().from(user).where(eq(user.username, compactUser)).limit(1),
                8000
            );
            if (!existing) {
                [existing] = await withTimeout(
                    db.select().from(user).where(eq(user.username, cleanUser)).limit(1),
                    8000
                );
            }
            if (existing) {
                existingUser = existing;
                recordDrizzleSuccess();
            }
        } catch (e) {
            recordDrizzleFailure(e);
        }
    }

    // Fallback to in-memory store
    if (!existingUser) {
        for (const u of userProfilesStore.values()) {
            if (
                u.username?.toLowerCase() === cleanUser ||
                u.username?.toLowerCase() === compactUser ||
                u.name?.toLowerCase().replace(/\s/g, '') === compactUser
            ) {
                existingUser = u;
                break;
            }
        }
    }

    if (!existingUser) return null;

    // Verify password if set
    if (existingUser.password) {
        if (existingUser.password.startsWith('$2b$')) {
            const isValid = await bcrypt.compare(password, existingUser.password);
            if (!isValid) return null;
        } else if (existingUser.password !== password) {
            return null;
        }
    }

    // Update last_loggedin
    existingUser.last_loggedin = new Date().toISOString();
    userProfilesStore.set(existingUser.id, existingUser);

    if (canUseSupabase() && isValidUuid(existingUser.id)) {
        try {
            await withTimeout(
                supabase.from('user').update({ last_loggedin: existingUser.last_loggedin }).eq('id', existingUser.id),
                1500
            );
            recordSupabaseSuccess();
        } catch (e) {
            recordSupabaseFailure(e);
        }
    }

    if (canUseDrizzle() && isValidUuid(existingUser.id)) {
        try {
            await withTimeout(
                db.update(user).set({ last_loggedin: new Date() }).where(eq(user.id, existingUser.id)),
                1500
            );
            recordDrizzleSuccess();
        } catch (e) {
            recordDrizzleFailure(e);
        }
    }

    return hydrateProfileClass(existingUser);
}

async function hydrateProfileClass(rawProfile: any): Promise<any> {
    if (!rawProfile) return rawProfile;
    const classRow = await resolveClassRow({
        classId: rawProfile.class_id,
        grade: rawProfile.grade,
        board: rawProfile.curriculum,
    });
    return {
        ...rawProfile,
        class_id: classRow.id,
        grade: classRow.name,
        curriculum: classRow.board,
    };
}

export async function getProfile(userId?: string): Promise<any> {
    if (!userId) throw new Error("No user id");

    const cached = userProfilesStore.get(userId);

    if (canUseSupabase() && isValidUuid(userId)) {
        try {
            const { data, error } = await withTimeout(
                supabase.from('user').select('*').eq('id', userId).limit(1),
                8000
            );
            if (!error && data && data.length > 0) {
                recordSupabaseSuccess();
                const merged = await hydrateProfileClass({ ...(cached || {}), ...data[0], exists_in_db: true });
                userProfilesStore.set(userId, merged);
                return merged;
            }
        } catch (e) {
            recordSupabaseFailure(e);
        }
    }

    if (canUseDrizzle() && isValidUuid(userId)) {
        try {
            const [profile] = await withTimeout(
                db.select().from(user).where(eq(user.id, userId)).limit(1),
                8000
            );
            if (profile) {
                recordDrizzleSuccess();
                const merged = await hydrateProfileClass({ ...(cached || {}), ...profile, exists_in_db: true });
                userProfilesStore.set(userId, merged);
                return merged;
            }
        } catch (e) {
            recordDrizzleFailure(e);
        }
    }

    if (cached) {
        return hydrateProfileClass({ ...cached, exists_in_db: false });
    }

    // Default synthesis if user is requested by ID (prevents null reference downstream)
    const fallbackProfile = {
        id: userId,
        name: userId.startsWith('user-') ? userId.replace('user-', '').toUpperCase() : 'Alchemist Nova',
        username: userId.toLowerCase().replace(/[^a-z0-9]/g, ''),
        level: 1,
        xp: 150,
        coins: 500,
        gems: 25,
        energy: 100,
        streak_days: 1,
        avatar_id: '1',
        class_id: '00000010-0001-0000-0000-000000000000',
        grade: 'Class 10',
        curriculum: 'CBSE',
        difficulty: 'Medium',
        subjects: ['Mathematics', 'Computer Science'],
        created_at: new Date().toISOString(),
        exists_in_db: false,
    };
    userProfilesStore.set(userId, fallbackProfile);
    return fallbackProfile;
}

export async function getAllProfiles(): Promise<any[]> {
    if (canUseSupabase()) {
        try {
            const { data, error } = await withTimeout(supabase.from('user').select('*'), 8000);
            if (!error && data) {
                recordSupabaseSuccess();
                data.forEach((p: any) => userProfilesStore.set(p.id, p));
                return data;
            }
        } catch (e) {
            recordSupabaseFailure(e);
        }
    }

    if (canUseDrizzle()) {
        try {
            const list = await withTimeout(db.select().from(user), 8000);
            if (list) {
                recordDrizzleSuccess();
                list.forEach((p: any) => userProfilesStore.set(p.id, p));
                return list;
            }
        } catch (e) {
            recordDrizzleFailure(e);
        }
    }

    return Array.from(userProfilesStore.values());
}

export async function saveProfile(profile: any): Promise<any> {
    if (profile.password && !profile.password.startsWith('$2b$')) {
        profile.password = await bcrypt.hash(profile.password, 10);
    }

    const resolvedClass = await resolveClassRow({
        classId: profile.class_id,
        grade: profile.grade,
        board: profile.curriculum,
    });
    const classId = resolvedClass.id;
    profile.grade = resolvedClass.name;
    profile.curriculum = resolvedClass.board;

    const username = (profile.username || (profile.name || '').toLowerCase().replace(/\s/g, '') || 'explorer');
    const rawId = typeof profile.id === 'string' ? profile.id.trim() : '';
    let targetUserId: string | undefined = isValidUuid(rawId) ? rawId : undefined;

    if (!targetUserId && (username || profile.name)) {
        for (const [id, u] of userProfilesStore.entries()) {
            if (isValidUuid(id) && u.username?.toLowerCase() === username.toLowerCase()) {
                targetUserId = id;
                break;
            }
        }
    }

    if (!targetUserId && (username || profile.name)) {
        const resolved = await resolveUserUuid(username) || (profile.name ? await resolveUserUuid(profile.name) : null);
        if (resolved) {
            targetUserId = resolved;
        }
    }

    if (targetUserId) {
        const existing = userProfilesStore.get(targetUserId) || {};
        const fullUpdateData: any = {
            ...existing,
            ...profile,
            id: targetUserId,
            name: profile.name || existing.name || 'Explorer',
            username: username,
            avatar_id: profile.avatar_id?.toString() || existing.avatar_id || "1",
            difficulty: profile.difficulty || existing.difficulty || "Medium",
            class_id: classId,
        };
        if (profile.password) fullUpdateData.password = profile.password;
        if (profile.email) fullUpdateData.email = profile.email;
        if (profile.xp !== undefined) fullUpdateData.xp = profile.xp;
        if (profile.level !== undefined) fullUpdateData.level = profile.level;
        if (profile.coins !== undefined) fullUpdateData.coins = profile.coins;
        if (profile.gems !== undefined) fullUpdateData.gems = profile.gems;
        if (profile.energy !== undefined) fullUpdateData.energy = profile.energy;
        if (profile.streak_days !== undefined) fullUpdateData.streak_days = profile.streak_days;

        userProfilesStore.set(targetUserId, fullUpdateData);

        // Only columns that exist on the Postgres "user" table
        const dbUpdateData: any = {
            name: fullUpdateData.name,
            username: fullUpdateData.username,
            avatar_id: fullUpdateData.avatar_id,
            difficulty: fullUpdateData.difficulty,
            class_id: fullUpdateData.class_id,
            updated_at: new Date().toISOString(),
        };
        if (fullUpdateData.password) dbUpdateData.password = fullUpdateData.password;
        if (fullUpdateData.email) dbUpdateData.email = fullUpdateData.email;
        if (fullUpdateData.xp !== undefined) dbUpdateData.xp = fullUpdateData.xp;
        if (fullUpdateData.level !== undefined) dbUpdateData.level = fullUpdateData.level;
        if (fullUpdateData.coins !== undefined) dbUpdateData.coins = fullUpdateData.coins;
        if (fullUpdateData.gems !== undefined) dbUpdateData.gems = fullUpdateData.gems;
        if (fullUpdateData.energy !== undefined) dbUpdateData.energy = fullUpdateData.energy;
        if (fullUpdateData.streak_days !== undefined) dbUpdateData.streak_days = fullUpdateData.streak_days;

        let updatedInDb: any = null;

        if (canUseSupabase() && isValidUuid(targetUserId)) {
            try {
                const { data, error } = await withTimeout(
                    supabase.from('user').update(dbUpdateData).eq('id', targetUserId).select(),
                    8000
                );
                if (!error && data && data.length > 0) {
                    recordSupabaseSuccess();
                    updatedInDb = data[0];
                } else if (error) {
                    recordSupabaseFailure(error);
                }
            } catch (e) {
                recordSupabaseFailure(e);
            }
        }

        if (!updatedInDb && canUseDrizzle() && isValidUuid(targetUserId)) {
            try {
                const dbDrizzleData = { ...dbUpdateData, updated_at: new Date() };
                const [updated] = await withTimeout(
                    db.update(user).set(dbDrizzleData).where(eq(user.id, targetUserId)).returning(),
                    8000
                );
                if (updated) {
                    recordDrizzleSuccess();
                    updatedInDb = updated;
                }
            } catch (e) {
                recordDrizzleFailure(e);
            }
        }

        if (updatedInDb) {
            const merged = { ...fullUpdateData, ...updatedInDb, exists_in_db: true };
            userProfilesStore.set(targetUserId, merged);
            return merged;
        }

        // targetUserId is a UUID not present in the DB yet — resolve by username/name or insert!
        const existingByNameId = await resolveUserUuid(username) || (profile.name ? await resolveUserUuid(profile.name) : null);
        if (existingByNameId && existingByNameId !== targetUserId) {
            targetUserId = existingByNameId;
            fullUpdateData.id = existingByNameId;
            if (canUseSupabase()) {
                try {
                    const { data, error } = await withTimeout(
                        supabase.from('user').update(dbUpdateData).eq('id', existingByNameId).select(),
                        8000
                    );
                    if (!error && data && data.length > 0) {
                        recordSupabaseSuccess();
                        const merged = { ...fullUpdateData, ...data[0], exists_in_db: true };
                        userProfilesStore.set(existingByNameId, merged);
                        return merged;
                    }
                } catch (e) {
                    recordSupabaseFailure(e);
                }
            }
        }

        // Insert missing row with targetUserId (handle username collision cleanly if needed)
        const dbInsertMissing: any = {
            id: targetUserId,
            name: fullUpdateData.name,
            username: username,
            password: fullUpdateData.password || '',
            class_id: fullUpdateData.class_id,
            email: fullUpdateData.email || `${username}@knowledgeverse.local`,
            avatar_id: fullUpdateData.avatar_id,
            difficulty: fullUpdateData.difficulty,
            xp: fullUpdateData.xp ?? 150,
            level: fullUpdateData.level ?? 1,
            coins: fullUpdateData.coins ?? 500,
            gems: fullUpdateData.gems ?? 25,
            energy: fullUpdateData.energy ?? 100,
            streak_days: fullUpdateData.streak_days ?? 1,
        };

        if (canUseSupabase()) {
            try {
                let { data, error } = await withTimeout(
                    supabase.from('user').insert(dbInsertMissing).select().single(),
                    8000
                );
                if (error && String(error.message || '').toLowerCase().includes('username')) {
                    dbInsertMissing.username = `${username}_${targetUserId.slice(0, 6)}`;
                    const retry = await withTimeout(
                        supabase.from('user').insert(dbInsertMissing).select().single(),
                        8000
                    );
                    data = retry.data;
                    error = retry.error;
                }
                if (!error && data) {
                    recordSupabaseSuccess();
                    const merged = { ...fullUpdateData, ...data, exists_in_db: true };
                    userProfilesStore.set(targetUserId, merged);
                    return merged;
                }
            } catch (e) {
                recordSupabaseFailure(e);
            }
        }

        if (canUseDrizzle()) {
            try {
                const [inserted] = await withTimeout(
                    db.insert(user).values(dbInsertMissing).onConflictDoNothing().returning(),
                    8000
                );
                if (inserted) {
                    recordDrizzleSuccess();
                    const merged = { ...fullUpdateData, ...inserted, exists_in_db: true };
                    userProfilesStore.set(targetUserId, merged);
                    return merged;
                }
            } catch (e) {
                recordDrizzleFailure(e);
            }
        }

        return fullUpdateData;
    } else {
        const newId = crypto.randomUUID();
        const fullInsertData: any = {
            id: newId,
            name: profile.name || 'Explorer',
            username: username,
            password: profile.password || '',
            class_id: classId,
            email: profile.email || `${username}@knowledgeverse.local`,
            avatar_id: profile.avatar_id?.toString() || "1",
            difficulty: profile.difficulty || "Medium",
            grade: profile.grade || 'Class 10',
            curriculum: profile.curriculum || 'CBSE',
            world_theme: profile.world_theme || 'Green Highlands',
            learning_goal: profile.learning_goal || 'Master all academic domains',
            subjects: profile.subjects || ['Mathematics', 'Computer Science'],
            xp: profile.xp ?? 150,
            level: profile.level ?? 1,
            coins: profile.coins ?? 500,
            gems: profile.gems ?? 25,
            energy: profile.energy ?? 100,
            streak_days: profile.streak_days ?? 1,
            created_at: new Date().toISOString()
        };

        userProfilesStore.set(newId, fullInsertData);

        const dbInsertData: any = {
            id: newId,
            name: fullInsertData.name,
            username: fullInsertData.username,
            password: fullInsertData.password,
            class_id: fullInsertData.class_id,
            email: fullInsertData.email,
            avatar_id: fullInsertData.avatar_id,
            difficulty: fullInsertData.difficulty,
            xp: fullInsertData.xp,
            level: fullInsertData.level,
            coins: fullInsertData.coins,
            gems: fullInsertData.gems,
            energy: fullInsertData.energy,
            streak_days: fullInsertData.streak_days,
        };

        if (canUseSupabase()) {
            try {
                const { data, error } = await withTimeout(
                    supabase.from('user').insert(dbInsertData).select().single(),
                    8000
                );
                if (!error && data) {
                    recordSupabaseSuccess();
                    const merged = { ...fullInsertData, ...data };
                    userProfilesStore.set(newId, merged);
                    return merged;
                }
            } catch (e) {
                recordSupabaseFailure(e);
            }
        }

        if (canUseDrizzle()) {
            try {
                const [inserted] = await withTimeout(
                    db.insert(user).values(dbInsertData).returning(),
                    8000
                );
                if (inserted) {
                    recordDrizzleSuccess();
                    const merged = { ...fullInsertData, ...inserted };
                    userProfilesStore.set(newId, merged);
                    return merged;
                }
            } catch (e) {
                recordDrizzleFailure(e);
            }
        }

        return fullInsertData;
    }
}

export interface RewardDelta {
    xpDelta?: number;
    coinsDelta?: number;
    gemsDelta?: number;
}

export async function awardUserCurrencyAndXp(
    userId: string,
    { xpDelta = 0, coinsDelta = 0, gemsDelta = 0 }: RewardDelta
): Promise<{
    oldLevel: number;
    newLevel: number;
    leveledUp: boolean;
    xpEarned: number;
    coinsEarned: number;
    gemsEarned: number;
    newProfile: any;
}> {
    const profile = await getProfile(userId);
    const currentXp = Number(profile?.xp ?? 0);
    const currentLevel = Number(profile?.level ?? computeLevel(currentXp)) || 1;
    const currentCoins = Number(profile?.coins ?? 500);
    const currentGems = Number(profile?.gems ?? 25);

    const safeXpDelta = Math.max(0, Math.trunc(xpDelta));
    const safeCoinsDelta = Math.trunc(coinsDelta);
    const safeGemsDelta = Math.trunc(gemsDelta);

    const newXp = Math.max(0, currentXp + safeXpDelta);
    const newLevel = computeLevel(newXp);
    const newCoins = Math.max(0, currentCoins + safeCoinsDelta);
    const newGems = Math.max(0, currentGems + safeGemsDelta);

    const updatedProfile = {
        ...(profile || {}),
        id: userId,
        xp: newXp,
        level: newLevel,
        coins: newCoins,
        gems: newGems,
    };

    userProfilesStore.set(userId, updatedProfile);

    let savedInDb = false;

    if (canUseSupabase() && isValidUuid(userId)) {
        try {
            const { data, error } = await withTimeout(
                supabase.from('user')
                    .update({ xp: newXp, level: newLevel, coins: newCoins, gems: newGems })
                    .eq('id', userId)
                    .select(),
                2500
            );
            if (!error) {
                recordSupabaseSuccess();
                if (data && data.length > 0) {
                    const merged = { ...updatedProfile, ...data[0] };
                    userProfilesStore.set(userId, merged);
                    savedInDb = true;
                    return {
                        oldLevel: currentLevel,
                        newLevel,
                        leveledUp: newLevel > currentLevel,
                        xpEarned: safeXpDelta,
                        coinsEarned: safeCoinsDelta,
                        gemsEarned: safeGemsDelta,
                        newProfile: merged,
                    };
                }
            } else {
                recordSupabaseFailure(error);
            }
        } catch (e) {
            recordSupabaseFailure(e);
        }
    }

    if (!savedInDb && canUseDrizzle() && isValidUuid(userId)) {
        try {
            const [saved] = await withTimeout(
                db.update(user)
                    .set({ xp: newXp, level: newLevel, coins: newCoins, gems: newGems })
                    .where(eq(user.id, userId))
                    .returning(),
                2500
            );
            if (saved) {
                recordDrizzleSuccess();
                const merged = { ...updatedProfile, ...saved };
                userProfilesStore.set(userId, merged);
                return {
                    oldLevel: currentLevel,
                    newLevel,
                    leveledUp: newLevel > currentLevel,
                    xpEarned: safeXpDelta,
                    coinsEarned: safeCoinsDelta,
                    gemsEarned: safeGemsDelta,
                    newProfile: merged,
                };
            }
        } catch (e) {
            recordDrizzleFailure(e);
        }
    }

    return {
        oldLevel: currentLevel,
        newLevel,
        leveledUp: newLevel > currentLevel,
        xpEarned: safeXpDelta,
        coinsEarned: safeCoinsDelta,
        gemsEarned: safeGemsDelta,
        newProfile: updatedProfile,
    };
}

export async function updateProgressAndStats(
    userId: string,
    buildingId: string,
    subject: string,
    correctCount: number,
    totalCount: number,
    difficulty: string = "Medium"
): Promise<any> {
    const isPerfect = totalCount > 0 && correctCount >= totalCount;
    // 10 XP per correct question, 0 XP for wrong
    const xpEarned = correctCount * 10;
    const coinsEarned = correctCount * 10;
    const gemsEarned = isPerfect ? 5 : 0;

    return awardUserCurrencyAndXp(userId, {
        xpDelta: xpEarned,
        coinsDelta: coinsEarned,
        gemsDelta: gemsEarned,
    });
}
