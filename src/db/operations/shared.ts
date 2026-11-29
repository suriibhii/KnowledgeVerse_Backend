import { drizzleClient as db } from '../drizzle_client.js';
import { supabase } from '../supabase_client.js';
import { env } from '../../config/env.js';
import crypto from 'crypto';

export function isDbConfigured(): boolean {
    const hasSupabase = Boolean(
        (env.SUPABASE_URL || process.env.SUPABASE_URL) &&
        (env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_ANON_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY)
    );
    const hasPg = Boolean(env.POSTGRES_DB_URL || process.env.POSTGRES_DB_URL);
    return hasSupabase || hasPg;
}

export function xpRequiredForLevel(lvl: number): number {
    return Math.max(1, lvl) * 100;
}

export function computeLevel(totalXp: number): number {
    if (totalXp <= 0) return 1;
    let lvl = 1;
    let remainingXp = totalXp;
    while (true) {
        const needed = xpRequiredForLevel(lvl);
        if (remainingXp >= needed) {
            remainingXp -= needed;
            lvl++;
        } else {
            break;
        }
    }
    return lvl;
}

export function isValidUuid(str?: string | null): boolean {
    return Boolean(str && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(str.trim()));
}

export function ensureUuid(str: string): string {
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(str)) {
        return str;
    }
    const hash = crypto.createHash('md5').update(str || 'default').digest('hex');
    return `${hash.substring(0, 8)}-${hash.substring(8, 12)}-4${hash.substring(13, 16)}-a${hash.substring(17, 20)}-${hash.substring(20, 32)}`;
}

// Circuit Breaker state to prevent repeating multi-second timeouts when remote DB is unreachable
let supabaseFailures = 0;
let supabaseLastFailure = 0;
let drizzleFailures = 0;
let drizzleLastFailure = 0;
const COOLDOWN_MS = 20_000; // 20s cooldown after connection failures

export function canUseSupabase(): boolean {
    if (supabaseFailures >= 2 && Date.now() - supabaseLastFailure < COOLDOWN_MS) {
        return false;
    }
    return true;
}

export function recordSupabaseSuccess(): void {
    supabaseFailures = 0;
}

export function recordSupabaseFailure(err?: any): void {
    supabaseFailures++;
    supabaseLastFailure = Date.now();
}

export function canUseDrizzle(): boolean {
    if (drizzleFailures >= 2 && Date.now() - drizzleLastFailure < COOLDOWN_MS) {
        return false;
    }
    return true;
}

export function recordDrizzleSuccess(): void {
    drizzleFailures = 0;
}

export function recordDrizzleFailure(err?: any): void {
    drizzleFailures++;
    drizzleLastFailure = Date.now();
}

export async function withTimeout<T = any>(promise: Promise<T> | any, timeoutMs = 8000): Promise<T> {
    let timer: NodeJS.Timeout;
    const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Timeout after ${timeoutMs}ms`)), timeoutMs);
    });
    return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timer));
}

export const isPostgresAvailable = true;

export { db, supabase, crypto };
