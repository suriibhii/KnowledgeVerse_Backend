import { db, supabase, canUseSupabase, canUseDrizzle, recordSupabaseSuccess, recordSupabaseFailure, recordDrizzleSuccess, recordDrizzleFailure, withTimeout, isValidUuid } from './shared.js';
import { question } from '../../data/model/question.js';
import { option } from '../../data/model/option.js';
import { subtopic } from '../../data/model/subtopic.js';
import { topic } from '../../data/model/topic.js';
import { subject } from '../../data/model/subject.js';
import { classTable } from '../../data/model/class.js';
import { getQuestionsForBuilding, getSubjectQuestionBank } from '../../data/questionsData.js';
import { SEED_TOPICS, SEED_SUBTOPICS, SEED_SUBJECTS } from './curriculum.js';
import { eq, sql, inArray, and } from 'drizzle-orm';

/**
 * Resolves compound subject names and building identifiers into prioritized candidate
 * database subject names.
 */
export function resolveSubjectCandidates(subjectName?: string, buildingId?: string): string[] {
    const rawSubject = (subjectName || '').trim();
    const rawBuilding = (buildingId || '').trim();
    const combined = `${rawSubject} ${rawBuilding}`.toLowerCase();

    const candidates: string[] = [];

    if (/omni|all\s*domains|mixed/i.test(combined)) {
        return ['Mathematics', 'Physics', 'Chemistry', 'Biology', 'Computer Science', 'Social Science', 'Science'];
    }

    // 1. Semantic keyword mapping for Hexafalls curriculum
    if (/phys|astro|space|mechanic|gravity|quantum/i.test(combined)) {
        candidates.push('Physics', 'Science', 'General Science');
    }
    if (/chem|potion|alchem|element|reaction/i.test(combined)) {
        candidates.push('Chemistry', 'Science', 'General Science');
    }
    if (/bio|life|cell|organ|gene|botany|conservatory/i.test(combined)) {
        candidates.push('Biology', 'General Science', 'Science');
    }
    if (/cs|code|coding|comp|prog|tech|algorithm|software|tower/i.test(combined)) {
        candidates.push('Computer Science', 'Computer Applications');
    }
    if (/math|calc|algebra|arith|geom|number|fraction|matrices/i.test(combined)) {
        candidates.push('Mathematics');
    }
    if (/hist|civic|social|ancient|heritage|archive/i.test(combined)) {
        candidates.push('Social Science', 'Social Studies', 'History');
    }
    if (/eng|grammar|vocab|literature/i.test(combined)) {
        candidates.push('English', 'English Language');
    }

    // 2. Token extraction: split compound strings ("Physics & Space" -> ["Physics", "Space"])
    if (rawSubject) {
        const tokens = rawSubject
            .split(/[\s&/+,_-]+/)
            .map(t => t.trim())
            .filter(t => t.length >= 3 && !['and', 'the', 'for', 'with'].includes(t.toLowerCase()));

        for (const token of tokens) {
            if (!candidates.some(c => c.toLowerCase() === token.toLowerCase())) {
                candidates.push(token);
            }
        }
    }

    if (rawSubject && !candidates.some(c => c.toLowerCase() === rawSubject.toLowerCase())) {
        candidates.push(rawSubject);
    }

    if (candidates.length === 0) {
        candidates.push('Mathematics', 'Computer Science', 'Science');
    }

    return candidates;
}

function isTopicMatchingSpecificScience(requestedSubject: string | undefined, topicName: string, subjectName: string): boolean {
    if (!requestedSubject) return true;
    const req = requestedSubject.toLowerCase();
    const subj = subjectName.toLowerCase();
    // Only filter topics when falling back to combined "Science" or "General Science"
    if (subj !== 'science' && subj !== 'general science') return true;
    const t = topicName.toLowerCase();

    if (/phys|space|astro/i.test(req)) {
        return /optic|light|electric|current|motion|force|gravitation|heat|sound|pressure|magnet/i.test(t);
    }
    if (/chem/i.test(req)) {
        return /chem|matter|atom|molecule|acid|base|carbon|separation/i.test(t);
    }
    if (/bio|life/i.test(req)) {
        return /food|nutrition|circulatory|microorganism|plant|human|crop|cell|organ|life/i.test(t);
    }
    return true;
}

export function fisherYatesShuffle<T>(arr: T[]): T[] {
    const copy = [...arr];
    for (let i = copy.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
}

function normalizeValidatedMcq(item: any): any | null {
    if (!item || !item.question || typeof item.question !== 'string') return null;
    if (item.question_type && String(item.question_type).toUpperCase() !== 'MCQ') return null;

    const rawOpts = Array.isArray(item.options) ? item.options : (Array.isArray(item.option) ? item.option : []);
    const seen = new Set<string>();
    const validOpts: any[] = [];
    for (const o of rawOpts) {
        const text = String(o?.answer ?? '').trim();
        if (!text) continue;
        const key = text.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        validOpts.push({
            id: o.id,
            answer: text,
            is_correct: Boolean(o.is_correct),
            image_url: o.image_url || null,
        });
    }

    if (validOpts.length < 4) return null;
    const correctCount = validOpts.filter(o => o.is_correct).length;
    if (correctCount !== 1) return null;

    const shuffledOpts = fisherYatesShuffle(validOpts.slice(0, 4));
    const correctIndex = shuffledOpts.findIndex(o => o.is_correct);
    const correctAnswer = shuffledOpts[correctIndex]?.answer || '';

    return {
        id: item.id,
        question: item.question.trim(),
        difficulty: item.difficulty || 'Medium',
        xp: item.xp || 50,
        image_urls: item.image_urls || [],
        options: shuffledOpts,
        correct_index: correctIndex >= 0 ? correctIndex : 0,
        correct_answer: correctAnswer,
        correct_answer_text: correctAnswer,
    };
}

export function getSubjectTheme(subjectName: string): { color: string; icon: string } {
    const lower = (subjectName || '').toLowerCase();
    if (lower.includes('math')) {
        return { color: '#E5A93C', icon: 'calculate_rounded' };
    }
    if (lower.includes('phys') || lower.includes('space')) {
        return { color: '#4FC3F7', icon: 'rocket_launch_rounded' };
    }
    if (lower.includes('comp') || lower.includes('code')) {
        return { color: '#81C784', icon: 'terminal_rounded' };
    }
    if (lower.includes('chem') || lower.includes('alchem')) {
        return { color: '#A6E3A1', icon: 'science_rounded' };
    }
    if (lower.includes('bio') || lower.includes('life')) {
        return { color: '#94E2D5', icon: 'eco_rounded' };
    }
    if (lower.includes('hist') || lower.includes('civic') || lower.includes('social')) {
        return { color: '#FFD167', icon: 'castle_rounded' };
    }
    return { color: '#B39DDB', icon: 'auto_stories_rounded' };
}

/**
 * Fetch questions and their options from Supabase via HTTPS REST.
 * Handles both PostgREST embedded joins and fallback separate table queries
 * in case relationship metadata is not present in PostgREST cache.
 */
async function fetchSupabaseQuestionsWithOptions(
    filterFn: (query: any) => any,
    poolSize: number = 40
): Promise<any[]> {
    if (!canUseSupabase()) return [];

    // Attempt 1: PostgREST embedded join filtering strictly to MCQ
    try {
        let q = supabase
            .from('question')
            .select('id, question, difficulty, xp, image_urls, question_type, option(id, answer, is_correct, image_url)')
            .eq('question_type', 'MCQ');
        q = filterFn(q);
        const { data, error } = await withTimeout(q.limit(poolSize) as any, 2500);

        if (!error && data && data.length > 0) {
            recordSupabaseSuccess();
            return data
                .map((item: any) => normalizeValidatedMcq(item))
                .filter(Boolean);
        }
    } catch (e: any) {
        recordSupabaseFailure(e);
    }

    // Attempt 2: Separate table queries
    if (canUseSupabase()) {
        try {
            let q = supabase.from('question').select('*').eq('question_type', 'MCQ');
            q = filterFn(q);
            const { data: questions, error } = await withTimeout(q.limit(poolSize) as any, 2500);

            if (!error && questions && questions.length > 0) {
                const qIds = questions.map((item: any) => item.id);
                const { data: options } = await withTimeout(
                    supabase.from('option').select('*').in('question_id', qIds) as any,
                    2500
                );

                recordSupabaseSuccess();
                return questions
                    .map((item: any) => {
                        const qOptions = (options || []).filter((o: any) => o.question_id === item.id);
                        return normalizeValidatedMcq({ ...item, options: qOptions });
                    })
                    .filter(Boolean);
            }
        } catch (e: any) {
            recordSupabaseFailure(e);
        }
    }

    return [];
}

export async function getRandomQuestions(
    subtopicId?: string,
    topicId?: string,
    limit: number = 5,
    subjectName?: string,
    buildingId?: string,
    grade?: string
): Promise<any[]> {
    const isOmni = Boolean(subjectName && /omni|all\s*domains|mixed/i.test(subjectName));
    const poolLimit = Math.max(limit * 12, 80);
    const collected: any[] = [];
    const seenIds = new Set<string>();

    const addUnique = (items: any[]) => {
        for (const item of fisherYatesShuffle(items)) {
            const key = String(item.id || item.question);
            if (!seenIds.has(key)) {
                seenIds.add(key);
                collected.push(item);
            }
        }
    };

    // 1. Try Supabase JS Client (HTTPS REST API)
    if (canUseSupabase()) {
        try {
            // Step A: Specific Subtopic UUID
            if (isValidUuid(subtopicId)) {
                const results = await fetchSupabaseQuestionsWithOptions(
                    q => q.eq('subtopic_id', subtopicId),
                    Math.max(limit * 6, 30)
                );
                addUnique(results);
                if (collected.length >= limit) return collected.slice(0, limit);
            }

            // Step B: Specific Topic UUID
            if (isValidUuid(topicId)) {
                const { data: subtopics } = await withTimeout(
                    supabase.from('subtopic').select('id').eq('topic_id', topicId),
                    1500
                );

                if (subtopics && subtopics.length > 0) {
                    const subtopicIds = subtopics.map((s: any) => s.id);
                    const results = await fetchSupabaseQuestionsWithOptions(
                        q => q.in('subtopic_id', subtopicIds),
                        Math.max(limit * 8, 40)
                    );
                    addUnique(results);
                    if (collected.length >= limit) return collected.slice(0, limit);
                }
            }

            // Step C: Omni-Duel -> balanced sample across subjects
            if (isOmni) {
                const pool = await fetchSupabaseQuestionsWithOptions(q => q, Math.max(limit * 20, 120));
                addUnique(pool);
                if (collected.length >= limit) return fisherYatesShuffle(collected).slice(0, limit);
            }

            // Step D: Subject Name lookup with multi-candidate + grade preference + science topic filtering
            let preferredClassIds: string[] = [];
            if (grade && grade.trim().length > 0) {
                const { data: matchedClasses } = await withTimeout(
                    supabase.from('class').select('id').ilike('name', `%${grade.trim()}%`).limit(10),
                    1200
                );
                if (matchedClasses && matchedClasses.length > 0) {
                    preferredClassIds = matchedClasses.map((c: any) => c.id);
                }
            }

            const candidates = resolveSubjectCandidates(subjectName, buildingId);

            // Helper to query a candidate subject list (optionally restricted to preferredClassIds)
            const queryCandidate = async (candidate: string, classIdsFilter: string[]) => {
                let sQuery = supabase.from('subject').select('id, name, class_id').ilike('name', `%${candidate}%`);
                if (classIdsFilter.length > 0) {
                    sQuery = sQuery.in('class_id', classIdsFilter);
                }
                const { data: subjects } = await withTimeout(sQuery.limit(15) as any, 1500);
                if (!subjects || subjects.length === 0) return;

                const subjectIds = subjects.map((s: any) => s.id);
                const subjectNameById = new Map<string, string>(subjects.map((s: any) => [s.id, s.name]));
                const { data: topics } = await withTimeout(
                    supabase.from('topic').select('id, name, subject_id').in('subject_id', subjectIds),
                    1500
                );
                if (!topics || topics.length === 0) return;

                const filteredTopics = topics.filter((t: any) =>
                    isTopicMatchingSpecificScience(subjectName, t.name || '', subjectNameById.get(t.subject_id) || '')
                );
                const activeTopics = filteredTopics.length > 0 ? filteredTopics : topics;
                const topicIds = activeTopics.map((t: any) => t.id);

                const { data: subtopics } = await withTimeout(
                    supabase.from('subtopic').select('id').in('topic_id', topicIds),
                    1500
                );
                if (!subtopics || subtopics.length === 0) return;

                const subtopicIds = subtopics.map((s: any) => s.id);
                const pool = await fetchSupabaseQuestionsWithOptions(
                    q => q.in('subtopic_id', subtopicIds),
                    poolLimit
                );
                addUnique(pool);
            };

            // First pass: prefer matching grade if provided
            if (preferredClassIds.length > 0) {
                for (const candidate of candidates) {
                    await queryCandidate(candidate, preferredClassIds);
                    if (collected.length >= limit) return fisherYatesShuffle(collected).slice(0, limit);
                }
            }

            // Second pass: widen across all classes for this subject
            for (const candidate of candidates) {
                await queryCandidate(candidate, []);
                if (collected.length >= limit) return fisherYatesShuffle(collected).slice(0, limit);
            }

            if (collected.length > 0) {
                return fisherYatesShuffle(collected).slice(0, limit);
            }

            // Step E: Only fallback to any MCQ questions if no subject was requested at all
            if (!subjectName && !buildingId) {
                const anyQuestions = await fetchSupabaseQuestionsWithOptions(q => q, poolLimit);
                addUnique(anyQuestions);
                if (collected.length > 0) return collected.slice(0, limit);
            }
        } catch (e: any) {
            recordSupabaseFailure(e);
            console.warn('⚠️ [Supabase JS getRandomQuestions warning]:', e?.message || e);
        }
    }

    // 2. Try Drizzle direct SQL (strictly filtered by question_type = 'MCQ' and subject!)
    if (canUseDrizzle()) {
        try {
            let subtopicIdsFilter: string[] | null = null;
            if (isValidUuid(subtopicId)) {
                subtopicIdsFilter = [subtopicId!];
            } else if (isValidUuid(topicId)) {
                const subtopics = await withTimeout(
                    db.select({ id: subtopic.id }).from(subtopic).where(eq(subtopic.topic_id, topicId!)),
                    1500
                );
                subtopicIdsFilter = (subtopics || []).map((s: any) => s.id);
            } else if (!isOmni && (subjectName || buildingId)) {
                const candidates = resolveSubjectCandidates(subjectName, buildingId);
                const allSubjects = await withTimeout(db.select().from(subject), 1500);
                const matchedSubjectIds = (allSubjects || [])
                    .filter((s: any) => candidates.some(c => s.name.toLowerCase().includes(c.toLowerCase())))
                    .map((s: any) => s.id);

                if (matchedSubjectIds.length > 0) {
                    const matchedTopics = await withTimeout(
                        db.select().from(topic).where(inArray(topic.subject_id, matchedSubjectIds)),
                        1500
                    );
                    const topicIds = (matchedTopics || []).map((t: any) => t.id);
                    if (topicIds.length > 0) {
                        const matchedSubs = await withTimeout(
                            db.select({ id: subtopic.id }).from(subtopic).where(inArray(subtopic.topic_id, topicIds)),
                            1500
                        );
                        subtopicIdsFilter = (matchedSubs || []).map((s: any) => s.id);
                    }
                }
            }

            let qQuery = db.select({
                id: question.id,
                question: question.question,
                difficulty: question.difficulty,
                xp: question.xp,
                image_urls: question.image_urls,
                question_type: question.question_type,
            }).from(question).$dynamic();

            if (subtopicIdsFilter && subtopicIdsFilter.length > 0) {
                qQuery = qQuery.where(and(eq(question.question_type, 'MCQ'), inArray(question.subtopic_id, subtopicIdsFilter)));
            } else {
                qQuery = qQuery.where(eq(question.question_type, 'MCQ'));
            }

            const randomQuestions = await withTimeout(qQuery.orderBy(sql`RANDOM()`).limit(Math.max(limit * 6, 40)), 2000);
            if (randomQuestions && randomQuestions.length > 0) {
                recordDrizzleSuccess();
                const qIds = randomQuestions.map((q: any) => q.id);
                const options = await withTimeout(
                    db.select().from(option).where(inArray(option.question_id, qIds)),
                    2000
                );
                const valid = randomQuestions
                    .map((q: any) => {
                        const qOptions = (options || []).filter((o: any) => o.question_id === q.id);
                        return normalizeValidatedMcq({ ...q, options: qOptions });
                    })
                    .filter(Boolean);
                addUnique(valid);
                if (collected.length > 0) {
                    return fisherYatesShuffle(collected).slice(0, limit);
                }
            }
        } catch (e: any) {
            recordDrizzleFailure(e);
            console.warn('⚠️ [Drizzle getRandomQuestions warning]:', e?.message || e);
        }
    }

    // 3. Fallback to curated subject question bank (never dummy meta-questions)
    const fallbackBank = getSubjectQuestionBank(subjectName || buildingId || 'Mathematics');
    if (fallbackBank.length > 0) {
        const mapped = fisherYatesShuffle(fallbackBank).slice(0, limit).map((q, qIndex) => {
            const indexedOpts = q.options.map((optText, optIndex) => ({
                id: `fallback-opt-${qIndex}-${optIndex}`,
                answer: optText,
                is_correct: optIndex === q.correct_index,
                image_url: null,
            }));
            const shuffledOpts = fisherYatesShuffle(indexedOpts);
            const newCorrectIdx = shuffledOpts.findIndex(o => o.is_correct);
            return {
                id: `fallback-${qIndex + 1}-${q.id}`,
                question: q.question,
                difficulty: 'Medium',
                xp: 50,
                image_urls: [],
                options: shuffledOpts,
                correct_index: newCorrectIdx >= 0 ? newCorrectIdx : 0,
                correct_answer: shuffledOpts[newCorrectIdx]?.answer || '',
                correct_answer_text: shuffledOpts[newCorrectIdx]?.answer || '',
                explanation: q.explanation,
            };
        });
        return mapped;
    }

    return [];
}

export async function getCurriculumTopics(
    subjectName?: string,
    classId?: string,
    grade?: string,
    board?: string
): Promise<any[]> {
    if (canUseSupabase()) {
        try {
            let targetClassId = classId;
            if (!targetClassId && (grade || board)) {
                let classQuery = supabase.from('class').select('id');
                if (grade) classQuery = classQuery.ilike('name', `%${grade}%`);
                if (board) classQuery = classQuery.ilike('board', `%${board}%`);
                const { data: matchedClasses } = await withTimeout(classQuery.limit(1) as any);
                if (matchedClasses && matchedClasses.length > 0) {
                    targetClassId = matchedClasses[0].id;
                }
            }

            let subjectQuery = supabase.from('subject').select('id, name, class_id');
            if (targetClassId) {
                subjectQuery = subjectQuery.eq('class_id', targetClassId);
            }
            if (subjectName) {
                subjectQuery = subjectQuery.ilike('name', `%${subjectName}%`);
            }
            const { data: subjects, error: subjErr } = await withTimeout(subjectQuery.limit(10) as any);

            let subjectIds: string[] = [];
            if (!subjErr && subjects && subjects.length > 0) {
                subjectIds = subjects.map((s: any) => s.id);
            }

            let topicQuery = supabase.from('topic').select('*');
            if (subjectIds.length > 0) {
                topicQuery = topicQuery.in('subject_id', subjectIds);
            }
            const { data: topics, error: topErr } = await withTimeout(topicQuery.limit(50) as any);

            if (!topErr && topics && topics.length > 0) {
                const topicIds = topics.map((t: any) => t.id);
                const { data: subtopics } = await withTimeout(supabase
                    .from('subtopic')
                    .select('*')
                    .in('topic_id', topicIds) as any);

                recordSupabaseSuccess();
                return topics.map((t: any) => {
                    const matchingSubtopics = (subtopics || []).filter((s: any) => s.topic_id === t.id);
                    const parentSubject = (subjects || []).find((s: any) => s.id === t.subject_id);
                    return {
                        id: t.id,
                        name: t.name,
                        subject: parentSubject?.name || subjectName || 'General',
                        description: t.description || '',
                        subtopics: matchingSubtopics.map((s: any) => ({
                            id: s.id,
                            name: s.name,
                            description: s.description || '',
                        })),
                    };
                });
            }
        } catch (e: any) {
            recordSupabaseFailure(e);
        }
    }

    // Fallback to high-quality Seed Topics & Subtopics
    let filteredTopics = SEED_TOPICS;
    if (subjectName) {
        const norm = subjectName.toLowerCase();
        const matched = SEED_TOPICS.filter(t => {
            const subj = SEED_SUBJECTS.find(s => s.id === t.subject_id);
            return subj?.name.toLowerCase().includes(norm) || t.name.toLowerCase().includes(norm);
        });
        if (matched.length > 0) filteredTopics = matched;
    }

    return filteredTopics.map(t => {
        const matchingSubtopics = SEED_SUBTOPICS.filter(s => s.topic_id === t.id);
        const parentSubject = SEED_SUBJECTS.find(s => s.id === t.subject_id);
        return {
            id: t.id,
            name: t.name,
            subject: parentSubject?.name || subjectName || 'General',
            description: t.description || '',
            subtopics: matchingSubtopics.map(s => ({
                id: s.id,
                name: s.name,
                description: s.description || '',
            })),
        };
    });
}

/**
 * Dynamically computes the Sensei Learning Dossier for a student,
 * querying user stats, building progression, and curriculum topics from Supabase.
 */
export async function getSenseiLearningDossier(userId?: string): Promise<{
    lessons: any[];
    recommendations: any[];
    profile: {
        strengths: string[];
        needsPractice: string[];
        currentFocus: string;
        streakDays: number;
        masteredLessons: number;
        focusXp: number;
        masteryArchetype: string;
    };
}> {
    const isUuid = (id?: string) => Boolean(id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id));

    // 1. Fetch User Record
    let userRecord: any = null;
    if (canUseSupabase()) {
        if (isUuid(userId)) {
            try {
                const { data } = await withTimeout(supabase.from('user').select('*').eq('id', userId!).limit(1) as any, 1000);
                if (data && data.length > 0) userRecord = data[0];
            } catch (e) {}
        }
        if (!userRecord) {
            try {
                const { data } = await withTimeout(supabase.from('user').select('*').limit(1) as any, 1000);
                if (data && data.length > 0) userRecord = data[0];
            } catch (e) {}
        }
    }
    if (!userRecord) {
        userRecord = { id: userId || 'student-demo', name: 'Scholar', level: 1, xp: 500, streak_days: 1 };
    }

    // 2. Fetch User Buildings Progression
    let buildings: any[] = [];
    if (canUseSupabase()) {
        try {
            const { data: bData } = await withTimeout(supabase
                .from('building')
                .select('id, user_id, topic_id, level, answered_questions')
                .eq('user_id', userRecord.id) as any, 1000);
            if (bData && bData.length > 0) buildings = bData;
        } catch (e) {}
    }

    // 3. Fetch Curriculum Topics & Subjects
    let topics: any[] = [];
    let subjectsMap = new Map<string, string>();
    if (canUseSupabase()) {
        try {
            const { data: topicsData } = await withTimeout(supabase
                .from('topic')
                .select('id, name, description, difficulty, subject_id')
                .limit(40) as any, 1000);
            if (topicsData && topicsData.length > 0) topics = topicsData;

            const { data: subjectsData } = await withTimeout(supabase.from('subject').select('id, name') as any, 1000);
            if (subjectsData) {
                for (const s of subjectsData) subjectsMap.set(s.id, s.name);
            }
        } catch (e) {}
    }

    // Fallback if DB topics are not available
    if (topics.length === 0) {
        topics = SEED_TOPICS.map(t => ({
            id: t.id,
            name: t.name,
            description: t.description,
            difficulty: t.difficulty,
            subject_id: t.subject_id,
        }));
    }
    if (subjectsMap.size === 0) {
        for (const s of SEED_SUBJECTS) {
            subjectsMap.set(s.id, s.name);
        }
    }

    // 4. Build Active Training Lessons
    const topicBuildingMap = new Map<string, any>();
    for (const b of buildings) topicBuildingMap.set(b.topic_id, b);

    const lessons: any[] = [];
    for (const t of topics) {
        const b = topicBuildingMap.get(t.id);
        if (b) {
            const subjName = subjectsMap.get(t.subject_id) || 'General Science';
            const theme = getSubjectTheme(subjName);
            const progress = Math.min(1.0, Math.max(0.1, (b.level * 0.2) + (b.answered_questions * 0.05)));
            const status = progress >= 0.8 ? 'MASTERY' : progress >= 0.4 ? 'IN PROGRESS' : 'REVISION';
            lessons.push({
                id: t.id,
                subject: subjName,
                title: t.name,
                progress: Number(progress.toFixed(2)),
                estimatedMinutes: t.difficulty === 'Hard' ? 25 : t.difficulty === 'Medium' ? 18 : 12,
                status,
                subjectColor: theme.color,
                subjectIcon: theme.icon,
                topicNotes: t.description || `${t.name} core principles and problem solving`,
            });
        }
    }

    // Supplement to ensure at least 3 active lessons
    if (lessons.length < 3) {
        for (const t of topics) {
            if (lessons.length >= 3) break;
            if (topicBuildingMap.has(t.id)) continue;
            const subjName = subjectsMap.get(t.subject_id) || 'General';
            const theme = getSubjectTheme(subjName);
            const sampleProgress = lessons.length === 0 ? 0.45 : lessons.length === 1 ? 0.30 : 0.15;
            lessons.push({
                id: t.id,
                subject: subjName,
                title: t.name,
                progress: sampleProgress,
                estimatedMinutes: t.difficulty === 'Hard' ? 24 : 18,
                status: 'IN PROGRESS',
                subjectColor: theme.color,
                subjectIcon: theme.icon,
                topicNotes: t.description || `${t.name} fundamental principles and practice questions`,
            });
        }
    }

    // 5. Build Recommendations
    const recommendations: any[] = [];
    const unmastered = topics.filter(t => {
        const b = topicBuildingMap.get(t.id);
        return !b || b.level < 4;
    });
    const candidateRecs = unmastered.length >= 3 ? unmastered : topics;
    const badges = ['RECOMMENDED NEXT', 'FOUNDATION STEP', 'ALGORITHM BOOSTER', 'MASTERY BUILDER'];

    for (let i = 0; i < Math.min(3, candidateRecs.length); i++) {
        const t = candidateRecs[i];
        const subjName = subjectsMap.get(t.subject_id) || 'Curriculum';
        const theme = getSubjectTheme(subjName);
        const isPrimary = i === 0;

        let reason = `Your recent learning trials indicate readiness for ${t.name}. Solidifying this will expand your ${subjName} mastery score.`;
        if (i === 1) reason = `Mastering ${t.name} unlocks advanced multi-step questions and grants bonus XP in PvP Duels.`;
        if (i === 2) reason = `Direct continuation in ${subjName} to reinforce foundational intuition and chapter retention.`;

        const diffInt = t.difficulty === 'Hard' ? 4 : t.difficulty === 'Medium' ? 3 : 2;

        recommendations.push({
            id: `rec_${t.id}`,
            subject: subjName,
            title: t.name,
            difficulty: diffInt,
            estimatedMinutes: diffInt * 7,
            reason,
            isPrimary,
            subjectColor: theme.color,
            subjectIcon: theme.icon,
            badge: badges[i % badges.length],
        });
    }

    // 6. Build Profile Dossier
    const strengths = lessons.filter(l => l.progress >= 0.3).map(l => l.title);
    const resolvedStrengths = strengths.length > 0 
        ? strengths.slice(0, 3) 
        : [topics[0]?.name || 'Logical reasoning', topics[1]?.name || 'Problem solving'];

    const practiceLessons = lessons.filter(l => l.progress < 0.3).map(l => l.title);
    const hardTopics = topics.filter(t => t.difficulty === 'Hard').map(t => t.name);
    const resolvedNeedsPractice = practiceLessons.length > 0
        ? practiceLessons.slice(0, 3)
        : (hardTopics.length > 0 ? hardTopics.slice(0, 3) : ['Complex calculations', 'Theoretical derivations']);

    const currentFocus = recommendations[0]?.title || lessons[0]?.title || 'Core Foundations';
    const masteredCount = buildings.filter(b => b.level >= 3).length;

    let masteryArchetype = 'Balanced Arcanist';
    const topSubject = lessons[0]?.subject || '';
    if (topSubject.includes('Comp')) masteryArchetype = 'Arcane Logic Adept';
    else if (topSubject.includes('Phys')) masteryArchetype = 'Celestial Mechanist';
    else if (topSubject.includes('Math')) masteryArchetype = 'Calculus Archmage';
    else if (topSubject.includes('Chem')) masteryArchetype = 'Alchemical Artisan';
    else if (topSubject.includes('Bio')) masteryArchetype = 'Bio-Weaver';

    return {
        lessons,
        recommendations,
        profile: {
            strengths: resolvedStrengths,
            needsPractice: resolvedNeedsPractice,
            currentFocus,
            streakDays: userRecord.streak_days || 1,
            masteredLessons: Math.max(masteredCount, Math.floor((userRecord.level || 1) / 2)),
            focusXp: userRecord.xp || 500,
            masteryArchetype,
        }
    };
}
