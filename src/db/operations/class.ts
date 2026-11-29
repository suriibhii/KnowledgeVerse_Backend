import { db, supabase, canUseSupabase, canUseDrizzle, recordSupabaseSuccess, recordSupabaseFailure, recordDrizzleSuccess, recordDrizzleFailure, withTimeout, isValidUuid } from './shared.js';
import { classTable } from '../../data/model/class.js';
import { and, eq } from 'drizzle-orm';

export const SUPPORTED_BOARDS = ['CBSE', 'ICSE', 'BSEB', 'WBBSE', 'DBSE', 'CAIE'] as const;
export const SUPPORTED_GRADES = [
    'Class 5',
    'Class 6',
    'Class 7',
    'Class 8',
    'Class 9',
    'Class 10',
    'Class 11',
    'Class 12',
] as const;

const BOARD_INDEX: Record<string, string> = {
    CBSE: '0001',
    ICSE: '0002',
    BSEB: '0003',
    WBBSE: '0004',
    DBSE: '0005',
    CAIE: '0006',
};

export function normalizeGrade(rawGrade?: string | null): string {
    const raw = (rawGrade || '').trim();
    if (!raw) return 'Class 10';
    const match = raw.match(/\b(5|6|7|8|9|10|11|12)\b/);
    if (match) {
        return `Class ${match[1]}`;
    }
    return 'Class 10';
}

export function extractGradeNumber(rawGrade?: string | null): number {
    const normalized = normalizeGrade(rawGrade);
    const match = normalized.match(/\b(5|6|7|8|9|10|11|12)\b/);
    return match ? parseInt(match[1], 10) : 10;
}

export function normalizeGradeKey(rawGrade?: string | null): string {
    return `class_${extractGradeNumber(rawGrade)}`;
}

export function normalizeBoard(rawBoard?: string | null): string {
    const clean = (rawBoard || '').trim().toUpperCase();
    if (clean === 'ICSE' || clean === 'ISC') return 'ICSE';
    if (clean === 'BSEB' || clean === 'BIHAR') return 'BSEB';
    if (clean === 'WBBSE' || clean === 'WBCHSE' || clean === 'WEST BENGAL') return 'WBBSE';
    if (clean === 'DBSE' || clean === 'DELHI') return 'DBSE';
    if (clean === 'CAIE' || clean === 'CAMBRIDGE') return 'CAIE';
    return 'CBSE';
}

export function buildDeterministicClassId(grade?: string | null, board?: string | null): string {
    const gradeNum = String(extractGradeNumber(grade)).padStart(2, '0');
    const boardCode = BOARD_INDEX[normalizeBoard(board)] || '0001';
    return `000000${gradeNum}-${boardCode}-0000-0000-000000000000`;
}

export const SEED_CLASSES = SUPPORTED_GRADES.flatMap((gradeName) =>
    SUPPORTED_BOARDS.map((boardName) => ({
        id: buildDeterministicClassId(gradeName, boardName),
        name: gradeName,
        board: boardName,
        description: `Standard ${gradeName.replace('Class ', '')}th Class (${boardName})`,
    }))
);

export async function resolveClassRow(params: {
    classId?: string | null;
    grade?: string | null;
    board?: string | null;
}): Promise<{ id: string; name: string; board: string }> {
    const cleanClassId = (params.classId || '').trim();

    // 1. Lookup by exact classId if valid UUID
    if (isValidUuid(cleanClassId)) {
        if (canUseSupabase()) {
            try {
                const { data, error } = await withTimeout(
                    supabase.from('class').select('id, name, board').eq('id', cleanClassId).limit(1) as any,
                    2000
                );
                if (!error && data && data.length > 0) {
                    recordSupabaseSuccess();
                    return {
                        id: data[0].id,
                        name: normalizeGrade(data[0].name),
                        board: normalizeBoard(data[0].board),
                    };
                }
            } catch (e: any) {
                recordSupabaseFailure(e);
            }
        }

        if (canUseDrizzle()) {
            try {
                const rows = await withTimeout(
                    db.select().from(classTable).where(eq(classTable.id, cleanClassId)).limit(1),
                    2000
                );
                if (rows && rows.length > 0) {
                    recordDrizzleSuccess();
                    return {
                        id: rows[0].id,
                        name: normalizeGrade(rows[0].name),
                        board: normalizeBoard(rows[0].board),
                    };
                }
            } catch (e: any) {
                recordDrizzleFailure(e);
            }
        }

        const seedById = SEED_CLASSES.find((c) => c.id.toLowerCase() === cleanClassId.toLowerCase());
        if (seedById) {
            return { id: seedById.id, name: seedById.name, board: seedById.board };
        }
    }

    // 2. Lookup by grade + board
    const targetGrade = normalizeGrade(params.grade);
    const targetBoard = normalizeBoard(params.board);

    if (canUseSupabase()) {
        try {
            const { data, error } = await withTimeout(
                supabase
                    .from('class')
                    .select('id, name, board')
                    .eq('name', targetGrade)
                    .eq('board', targetBoard)
                    .limit(1) as any,
                2000
            );
            if (!error && data && data.length > 0) {
                recordSupabaseSuccess();
                return {
                    id: data[0].id,
                    name: normalizeGrade(data[0].name),
                    board: normalizeBoard(data[0].board),
                };
            }
        } catch (e: any) {
            recordSupabaseFailure(e);
        }
    }

    if (canUseDrizzle()) {
        try {
            const rows = await withTimeout(
                db
                    .select()
                    .from(classTable)
                    .where(and(eq(classTable.name, targetGrade), eq(classTable.board, targetBoard as any)))
                    .limit(1),
                2000
            );
            if (rows && rows.length > 0) {
                recordDrizzleSuccess();
                return {
                    id: rows[0].id,
                    name: normalizeGrade(rows[0].name),
                    board: normalizeBoard(rows[0].board),
                };
            }
        } catch (e: any) {
            recordDrizzleFailure(e);
        }
    }

    const seedByGradeBoard =
        SEED_CLASSES.find((c) => c.name === targetGrade && c.board === targetBoard) ||
        SEED_CLASSES.find((c) => c.name === targetGrade) ||
        SEED_CLASSES[0];

    return {
        id: seedByGradeBoard.id,
        name: seedByGradeBoard.name,
        board: seedByGradeBoard.board,
    };
}

export async function getClassesByBoard(board: any): Promise<any[]> {
    const normBoard = normalizeBoard(String(board || 'CBSE'));
    if (canUseSupabase()) {
        try {
            const { data, error } = await withTimeout(supabase.from('class').select('*').eq('board', normBoard) as any);
            if (!error && data && data.length > 0) {
                recordSupabaseSuccess();
                return data;
            }
        } catch (e: any) {
            recordSupabaseFailure(e);
        }
    }

    if (canUseDrizzle()) {
        try {
            const result = await withTimeout(db.select().from(classTable).where(eq(classTable.board, normBoard as any)));
            if (result && result.length > 0) {
                recordDrizzleSuccess();
                return result;
            }
        } catch (e: any) {
            recordDrizzleFailure(e);
        }
    }

    return SEED_CLASSES.filter(c => c.board.toUpperCase() === normBoard);
}

export async function getAllClasses(): Promise<any[]> {
    if (canUseSupabase()) {
        try {
            const { data, error } = await withTimeout(supabase.from('class').select('*') as any);
            if (!error && data && data.length > 0) {
                recordSupabaseSuccess();
                return data;
            }
        } catch (e: any) {
            recordSupabaseFailure(e);
        }
    }

    if (canUseDrizzle()) {
        try {
            const result = await withTimeout(db.select().from(classTable));
            if (result && result.length > 0) {
                recordDrizzleSuccess();
                return result;
            }
        } catch (e: any) {
            recordDrizzleFailure(e);
        }
    }

    return SEED_CLASSES;
}
