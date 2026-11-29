import { db, supabase, canUseSupabase, canUseDrizzle, recordSupabaseSuccess, recordSupabaseFailure, recordDrizzleSuccess, recordDrizzleFailure, withTimeout } from './shared.js';
import { subject } from '../../data/model/subject.js';
import { topic } from '../../data/model/topic.js';
import { subtopic } from '../../data/model/subtopic.js';
import { eq, inArray } from 'drizzle-orm';
/**
 * Deterministic seed subjects from sql/04_seed_class_9_10.sql & sql/05_seed_class_11_12.sql
 */
export const SEED_SUBJECTS = [
    { id: 'a0000010-0001-0000-0000-000000000021', class_id: '00000010-0001-0000-0000-000000000000', name: 'Mathematics', description: 'Real numbers, quadratic equations, arithmetic progressions, trigonometry, statistics', image_url: 'calculate' },
    { id: 'a0000010-0002-0000-0000-000000000022', class_id: '00000010-0001-0000-0000-000000000000', name: 'Science', description: 'Chemical reactions, life processes, light optics, electricity, magnetic effects', image_url: 'science' },
    { id: 'a0000010-0003-0000-0000-000000000023', class_id: '00000010-0001-0000-0000-000000000000', name: 'Social Science', description: 'Nationalism in India, federalism, money and credit, resources development', image_url: 'public' },
    { id: 'a0000010-0004-0000-0000-000000000024', class_id: '00000010-0001-0000-0000-000000000000', name: 'Computer Applications', description: 'Networking, cyber ethics, HTML/CSS web design, python scripting', image_url: 'computer' },
    { id: 'a0000011-0001-0000-0000-000000000025', class_id: '00000011-0001-0000-0000-000000000000', name: 'Physics', description: 'Kinematics, laws of motion, thermodynamics, oscillations, gravitation', image_url: 'star' },
    { id: 'a0000011-0002-0000-0000-000000000026', class_id: '00000011-0001-0000-0000-000000000000', name: 'Chemistry', description: 'Atomic structure, chemical bonding, thermodynamics, equilibrium', image_url: 'science' },
    { id: 'a0000011-0004-0000-0000-000000000028', class_id: '00000011-0001-0000-0000-000000000000', name: 'Biology', description: 'Cell division, plant physiology, photosynthesis, human neural & endocrine systems', image_url: 'eco' },
    { id: 'a0000011-0005-0000-0000-000000000029', class_id: '00000011-0001-0000-0000-000000000000', name: 'Computer Science', description: 'Python data structures, algorithms, sorting, boolean logic', image_url: 'computer' },
];
/**
 * Deterministic seed topics covering core subjects across curriculum
 */
export const SEED_TOPICS = [
    // Mathematics
    { id: 'b0000010-0001-0000-0000-000000000041', subject_id: 'a0000010-0001-0000-0000-000000000021', name: 'Real Numbers & Quadratic Equations', description: 'Fundamental Theorem of Arithmetic, quadratic formula, discriminant, roots', difficulty: 'Medium', image_url: 'assets/images/island_math.png' },
    { id: 'b0000010-0001-0000-0000-000000000042', subject_id: 'a0000010-0001-0000-0000-000000000021', name: 'Trigonometry & Arithmetic Progressions', description: 'Trigonometric ratios, identities, nth term and sum of AP formulas', difficulty: 'Hard', image_url: 'assets/images/island_math.png' },
    { id: 'b0000009-0001-0000-0000-000000000034', subject_id: 'a0000010-0001-0000-0000-000000000021', name: 'Coordinate Geometry & Triangles', description: 'Cartesian plane, distance formula, congruency criteria, areas', difficulty: 'Medium', image_url: 'assets/images/island_math.png' },
    // Science / Physics
    { id: 'b0000010-0002-0000-0000-000000000044', subject_id: 'a0000010-0002-0000-0000-000000000022', name: 'Optics & Electric Current', description: 'Snell law, lens formula, Ohm law, Joule heating, electromagnetic induction', difficulty: 'Hard', image_url: 'assets/images/island_physics.png' },
    { id: 'b0000009-0002-0000-0000-000000000036', subject_id: 'a0000010-0002-0000-0000-000000000022', name: 'Motion, Force & Gravitation', description: 'Equations of motion, Newton laws, universal law of gravitation, momentum', difficulty: 'Hard', image_url: 'assets/images/island_physics.png' },
    { id: 'b0000011-0001-0000-0000-000000000051', subject_id: 'a0000011-0001-0000-0000-000000000025', name: 'Kinematics & Astrophysics', description: 'Orbital mechanics, vectors, relative velocity, planetary motion', difficulty: 'Hard', image_url: 'assets/images/island_physics.png' },
    // Chemistry
    { id: 'b0000010-0002-0000-0000-000000000043', subject_id: 'a0000010-0002-0000-0000-000000000022', name: 'Chemical Reactions & Carbon Compounds', description: 'Redox reactions, homologous series, functional groups, saponification', difficulty: 'Hard', image_url: 'assets/images/island_chemistry.png' },
    { id: 'b0000011-0002-0000-0000-000000000052', subject_id: 'a0000011-0002-0000-0000-000000000026', name: 'Atomic Structure & Chemical Bonding', description: 'Bohr model, quantum numbers, ionic & covalent bonds, periodic trends', difficulty: 'Hard', image_url: 'assets/images/island_chemistry.png' },
    // Biology
    { id: 'b0000011-0004-0000-0000-000000000053', subject_id: 'a0000011-0004-0000-0000-000000000028', name: 'Cellular Genetics & Ecosystem Balance', description: 'Cell division, DNA replication, photosynthesis, food webs, ecological equilibrium', difficulty: 'Medium', image_url: 'assets/images/island_biology.png' },
    // Computer Science & Programming
    { id: 'b0000010-0004-0000-0000-000000000048', subject_id: 'a0000010-0004-0000-0000-000000000024', name: 'Algorithms & Python Programming', description: 'Conditional branching, for/while loops, data structures, algorithm design', difficulty: 'Medium', image_url: 'assets/images/island_cs.png' },
    { id: 'b0000011-0005-0000-0000-000000000054', subject_id: 'a0000011-0005-0000-0000-000000000029', name: 'Data Structures & Logic Flow', description: 'Arrays, stacks, queues, recursion, binary search, sorting algorithms', difficulty: 'Hard', image_url: 'assets/images/island_cs.png' },
    // Social Science / History
    { id: 'b0000010-0003-0000-0000-000000000045', subject_id: 'a0000010-0003-0000-0000-000000000023', name: 'Nationalism & Constitutional Design', description: 'Freedom struggle in India, federalism, power sharing, democracy', difficulty: 'Medium', image_url: 'assets/images/island_history.png' },
    { id: 'b0000010-0003-0000-0000-000000000046', subject_id: 'a0000010-0003-0000-0000-000000000023', name: 'Economics, Money & Global Trade', description: 'Banking, credit systems, globalization, sustainable economic development', difficulty: 'Easy', image_url: 'assets/images/island_history.png' },
];
/**
 * Deterministic seed subtopics covering core chapters
 */
export const SEED_SUBTOPICS = [
    // Math
    { id: 'c0000010-0001-0000-0000-000000000081', topic_id: 'b0000010-0001-0000-0000-000000000041', name: 'Fundamental Theorem of Arithmetic', description: 'Unique prime factorization, HCF and LCM relationship', difficulty: 'Easy', order_index: 1 },
    { id: 'c0000010-0001-0000-0000-000000000082', topic_id: 'b0000010-0001-0000-0000-000000000041', name: 'Nature of Roots & Quadratic Formula', description: 'Discriminant D = b^2 - 4ac, real and equal roots', difficulty: 'Medium', order_index: 2 },
    { id: 'c0000010-0001-0000-0000-000000000083', topic_id: 'b0000010-0001-0000-0000-000000000042', name: 'Trigonometric Ratios & Identities', description: 'sin^2 + cos^2 = 1, complementary angles, standard values', difficulty: 'Hard', order_index: 1 },
    { id: 'c0000010-0001-0000-0000-000000000084', topic_id: 'b0000010-0001-0000-0000-000000000042', name: 'Arithmetic Progression nth Term & Sum', description: 'an = a + (n-1)d, Sn = n/2[2a + (n-1)d]', difficulty: 'Medium', order_index: 2 },
    { id: 'c0000009-0001-0000-0000-000000000067', topic_id: 'b0000009-0001-0000-0000-000000000034', name: 'Cartesian Coordinates & Distance Formula', description: 'Quadrants, plotting points, distance between coordinates', difficulty: 'Easy', order_index: 1 },
    { id: 'c0000009-0001-0000-0000-000000000068', topic_id: 'b0000009-0001-0000-0000-000000000034', name: 'Congruence Criteria of Triangles', description: 'SAS, ASA, AAS, SSS, RHS congruence proofs', difficulty: 'Hard', order_index: 2 },
    // Physics / Science
    { id: 'c0000010-0002-0000-0000-000000000087', topic_id: 'b0000010-0002-0000-0000-000000000044', name: 'Refraction & Lens Formula', description: 'Snell law, refractive index, convex and concave lenses', difficulty: 'Hard', order_index: 1 },
    { id: 'c0000010-0002-0000-0000-000000000088', topic_id: 'b0000010-0002-0000-0000-000000000044', name: 'Ohm Law, Resistance & Electric Power', description: 'V = IR, equivalent series and parallel resistance, heating effect', difficulty: 'Hard', order_index: 2 },
    { id: 'c0000009-0002-0000-0000-000000000071', topic_id: 'b0000009-0002-0000-0000-000000000036', name: 'Equations of Motion & Newton Laws', description: 'Kinematic formulas, force F = ma, action and reaction', difficulty: 'Medium', order_index: 1 },
    { id: 'c0000009-0002-0000-0000-000000000072', topic_id: 'b0000009-0002-0000-0000-000000000036', name: 'Universal Law of Gravitation & Free Fall', description: 'Gravitational constant G, acceleration due to gravity g, mass vs weight', difficulty: 'Hard', order_index: 2 },
    { id: 'c0000011-0001-0000-0000-000000000097', topic_id: 'b0000011-0001-0000-0000-000000000051', name: 'Orbital Mechanics & Escape Velocity', description: 'Kepler laws, satellite orbits, gravitational potential energy', difficulty: 'Hard', order_index: 1 },
    // Chemistry
    { id: 'c0000010-0002-0000-0000-000000000085', topic_id: 'b0000010-0002-0000-0000-000000000043', name: 'Types of Chemical Reactions & Balancing', description: 'Combination, decomposition, displacement, double displacement, redox', difficulty: 'Medium', order_index: 1 },
    { id: 'c0000010-0002-0000-0000-000000000086', topic_id: 'b0000010-0002-0000-0000-000000000043', name: 'Carbon Compounds & Functional Groups', description: 'Covalent bonding, alkanes, alkenes, alkynes, alcohols, carboxylic acids', difficulty: 'Hard', order_index: 2 },
    { id: 'c0000011-0002-0000-0000-000000000098', topic_id: 'b0000011-0002-0000-0000-000000000052', name: 'Quantum Mechanical Model & Hybridization', description: 'Atomic orbitals, sp/sp2/sp3 hybridization, VSEPR molecular geometry', difficulty: 'Hard', order_index: 1 },
    // Biology
    { id: 'c0000011-0004-0000-0000-000000000099', topic_id: 'b0000011-0004-0000-0000-000000000053', name: 'Mendelian Genetics & Inheritance', description: 'Monohybrid cross, dihybrid cross, dominant and recessive alleles', difficulty: 'Medium', order_index: 1 },
    { id: 'c0000011-0004-0000-0000-000000000100', topic_id: 'b0000011-0004-0000-0000-000000000053', name: 'Photosynthesis & Cellular Respiration', description: 'Light-dependent reactions, Calvin cycle, ATP synthesis, glycolysis', difficulty: 'Hard', order_index: 2 },
    // CS
    { id: 'c0000010-0004-0000-0000-000000000095', topic_id: 'b0000010-0004-0000-0000-000000000048', name: 'Control Structures & Functions', description: 'If-else statements, while/for loops, function arguments, return values', difficulty: 'Medium', order_index: 1 },
    { id: 'c0000010-0004-0000-0000-000000000096', topic_id: 'b0000010-0004-0000-0000-000000000048', name: 'Lists, Dictionaries & Strings', description: 'Python collections, indexing, slicing, iteration, string methods', difficulty: 'Medium', order_index: 2 },
    { id: 'c0000011-0005-0000-0000-000000000101', topic_id: 'b0000011-0005-0000-0000-000000000054', name: 'Sorting & Searching Algorithms', description: 'Binary search, merge sort, quicksort, algorithmic time complexity O(N)', difficulty: 'Hard', order_index: 1 },
    // History / Social Science
    { id: 'c0000010-0003-0000-0000-000000000089', topic_id: 'b0000010-0003-0000-0000-000000000045', name: 'The Indian National Movement', description: 'Non-cooperation, Civil disobedience, Quit India movement, freedom leaders', difficulty: 'Medium', order_index: 1 },
    { id: 'c0000010-0003-0000-0000-000000000091', topic_id: 'b0000010-0003-0000-0000-000000000046', name: 'Money, Credit & Banking Operations', description: 'Reserve Bank of India, loan terms, collateral, commercial banking', difficulty: 'Easy', order_index: 1 },
];
/**
 * Canonical Archipelago Islands Definition matching WorldArchipelagoScreen
 */
export const ARCHIPELAGO_ISLANDS = [
    {
        id: 'math',
        name: 'Mathematics',
        academyTitle: 'Math House Sanctuary',
        subject: 'Mathematics',
        icon: 'calculate',
        themeColor: '#F2CA50',
        textColor: '#3C2F00',
        relativeOffset: { x: 0.50, y: 0.17 },
        description: 'Conquer algebra, calculus, geometry, and numerical logic puzzles.',
        highlights: ['Calculus & Vectors', 'Geometry', 'Number Theory'],
        localAssetPath: 'assets/images/island_math.png',
        fallbackAssetUrl: 'game-assets/buildings/grand_hall_2x.png',
        unlocked: true,
    },
    {
        id: 'astronomy',
        name: 'Physics & Space',
        academyTitle: 'Astronomy Tower',
        subject: 'Physics',
        icon: 'star',
        themeColor: '#89DCEB',
        textColor: '#00515A',
        relativeOffset: { x: 0.80, y: 0.32 },
        description: 'Explore astrophysics, mechanics, gravity, space science, and kinetic simulations.',
        highlights: ['Orbital Mechanics', 'Quantum Theory', 'Optics'],
        localAssetPath: 'assets/images/island_physics.png',
        fallbackAssetUrl: 'game-assets/buildings/astronomy_tower_2x.png',
        unlocked: true,
    },
    {
        id: 'history',
        name: 'History & Civics',
        academyTitle: 'Royal Archives Hall',
        subject: 'History',
        icon: 'castle',
        themeColor: '#FFD167',
        textColor: '#765900',
        relativeOffset: { x: 0.80, y: 0.65 },
        description: 'Uncover the history of computing, ancient civilizations, and societal evolution.',
        highlights: ['Ancient History', 'History of Computing', 'Civic Design'],
        localAssetPath: 'assets/images/island_history.png',
        fallbackAssetUrl: 'game-assets/buildings/history_hall_2x.png',
        unlocked: true,
    },
    {
        id: 'biology',
        name: 'Biology & Life',
        academyTitle: 'Bio Conservatory',
        subject: 'Biology',
        icon: 'eco',
        themeColor: '#94E2D5',
        textColor: '#00515A',
        relativeOffset: { x: 0.50, y: 0.80 },
        description: 'Discover cellular genetics, ecosystem balance, and organic biological structures.',
        highlights: ['Cellular Biology', 'Genetics', 'Ecology'],
        localAssetPath: 'assets/images/island_biology.png',
        fallbackAssetUrl: 'game-assets/buildings/library_2x.png',
        unlocked: true,
    },
    {
        id: 'chemistry',
        name: 'Chemistry',
        academyTitle: 'Potion & Alchemy Lab',
        subject: 'Chemistry',
        icon: 'science',
        themeColor: '#A6E3A1',
        textColor: '#1B6D22',
        relativeOffset: { x: 0.20, y: 0.65 },
        description: 'Conduct chemical reaction simulations, potion brewing, and periodic table experiments.',
        highlights: ['Potion Brewing', 'Organic Reactions', 'Atomic Structure'],
        localAssetPath: 'assets/images/island_chemistry.png',
        fallbackAssetUrl: 'game-assets/buildings/alchemy_lab_2x.png',
        unlocked: true,
    },
    {
        id: 'cs',
        name: 'Computer Science',
        academyTitle: 'Coding Tower Academy',
        subject: 'Programming',
        icon: 'computer',
        themeColor: '#89B4FA',
        textColor: '#181825',
        relativeOffset: { x: 0.20, y: 0.32 },
        description: 'Master programming logic, Dart syntax, algorithms, and software architecture.',
        highlights: ['Dart & Flutter', 'Algorithms', 'Data Structures'],
        localAssetPath: 'assets/images/island_cs.png',
        fallbackAssetUrl: 'game-assets/buildings/coding_tower_2x.png',
        unlocked: true,
    },
    {
        id: 'arena',
        name: 'PvP Duel Arena',
        academyTitle: 'Challengers Arena',
        subject: 'PvP Battles',
        icon: 'sports_mma',
        themeColor: '#FAB387',
        textColor: '#765900',
        relativeOffset: { x: 0.50, y: 0.48 },
        description: 'Test your coding speed and problem-solving skills in real-time timed duels.',
        highlights: ['Timed Quizzes', 'Live Duels', 'Global Leaderboard'],
        localAssetPath: 'assets/images/island_pvp.png',
        fallbackAssetUrl: 'game-assets/buildings/duel_arena_2x.png',
        unlocked: true,
    },
];
export function normalizeSubjectName(input) {
    if (!input)
        return undefined;
    const lower = input.toLowerCase().trim();
    if (lower.includes('physic') || lower.includes('astronomy') || lower.includes('space'))
        return 'Physics';
    if (lower.includes('chem') || lower.includes('potion') || lower.includes('alchemy'))
        return 'Chemistry';
    if (lower.includes('bio') || lower.includes('life'))
        return 'Biology';
    if (lower.includes('math') || lower.includes('calculus') || lower.includes('arithmetic'))
        return 'Mathematics';
    if (lower.includes('computer') || lower.includes('program') || lower.includes('code') || lower.includes('coding') || lower === 'cs')
        return 'Computer Science';
    if (lower.includes('histor') || lower.includes('civic') || lower.includes('social') || lower.includes('geog') || lower.includes('econ'))
        return 'Social Science';
    if (lower.includes('english') || lower.includes('literat') || lower.includes('grammar') || lower.includes('lang'))
        return 'English';
    if (lower.includes('science'))
        return 'Science';
    return input;
}
export function formatSeedTopics(targetSubjectIds) {
    let filtered = SEED_TOPICS;
    if (targetSubjectIds && targetSubjectIds.length > 0) {
        const matched = SEED_TOPICS.filter(t => targetSubjectIds.includes(t.subject_id));
        if (matched.length > 0)
            filtered = matched;
    }
    return filtered.map((t, idx) => {
        const childSubs = SEED_SUBTOPICS.filter(s => s.topic_id === t.id);
        return {
            id: t.id,
            subjectId: t.subject_id,
            subject_id: t.subject_id,
            name: t.name,
            description: t.description || '',
            difficulty: t.difficulty || 'Medium',
            sequenceOrder: idx + 1,
            sequence_order: idx + 1,
            imageUrl: t.image_url || '',
            image_url: t.image_url || '',
            subtopics: childSubs.map((s, sIdx) => ({
                id: s.id,
                topicId: s.topic_id,
                topic_id: s.topic_id,
                name: s.name,
                description: s.description || '',
                orderIndex: s.order_index || (sIdx + 1),
                order_index: s.order_index || (sIdx + 1),
                difficulty: s.difficulty || 'Easy',
            })),
        };
    });
}
export function formatSeedSubtopics(topicId) {
    let filtered = SEED_SUBTOPICS;
    if (topicId) {
        const matched = SEED_SUBTOPICS.filter(s => s.topic_id === topicId);
        if (matched.length > 0)
            filtered = matched;
    }
    return filtered.map((s, idx) => ({
        id: s.id,
        topicId: s.topic_id,
        topic_id: s.topic_id,
        name: s.name,
        description: s.description || '',
        orderIndex: s.order_index || (idx + 1),
        order_index: s.order_index || (idx + 1),
        difficulty: s.difficulty || 'Easy',
    }));
}
export async function getSubjects(options = {}) {
    const { classId, grade, board } = options;
    let targetClassIds = [];
    if (classId) {
        targetClassIds = [classId];
    }
    else if (grade || board) {
        if (canUseSupabase()) {
            try {
                let q = supabase.from('class').select('id, name, board');
                if (grade)
                    q = q.ilike('name', `%${grade}%`);
                if (board)
                    q = q.ilike('board', `%${board}%`);
                const { data: classes } = await withTimeout(q.limit(10));
                if (classes && classes.length > 0) {
                    targetClassIds = classes.map((c) => c.id);
                    recordSupabaseSuccess();
                }
            }
            catch (e) {
                recordSupabaseFailure(e);
            }
        }
    }
    // 1. Query Supabase subject table
    if (canUseSupabase()) {
        try {
            let q = supabase.from('subject').select('id, class_id, name, description, image_url');
            if (targetClassIds.length > 0) {
                q = q.in('class_id', targetClassIds);
            }
            const { data: subjects, error } = await withTimeout(q.limit(100));
            if (!error && subjects && subjects.length > 0) {
                recordSupabaseSuccess();
                return subjects.map((s) => ({
                    id: s.id,
                    name: s.name,
                    description: s.description || '',
                    icon: s.image_url || s.name.toLowerCase(),
                    imageUrl: s.image_url || null,
                    classId: s.class_id,
                    class_id: s.class_id,
                }));
            }
        }
        catch (e) {
            recordSupabaseFailure(e);
        }
    }
    // 2. Fallback to Drizzle
    if (canUseDrizzle()) {
        try {
            let result;
            if (targetClassIds.length > 0) {
                result = await withTimeout(db.select().from(subject).where(inArray(subject.class_id, targetClassIds)));
            }
            else {
                result = await withTimeout(db.select().from(subject));
            }
            if (result && result.length > 0) {
                recordDrizzleSuccess();
                return result.map((s) => ({
                    id: s.id,
                    name: s.name,
                    description: s.description || '',
                    icon: s.image_url || s.name.toLowerCase(),
                    imageUrl: s.image_url || null,
                    classId: s.class_id,
                    class_id: s.class_id,
                }));
            }
        }
        catch (e) {
            recordDrizzleFailure(e);
        }
    }
    // 3. Fallback to Seed Subjects
    let fallback = SEED_SUBJECTS;
    if (targetClassIds.length > 0) {
        const matched = fallback.filter(s => targetClassIds.includes(s.class_id));
        if (matched.length > 0)
            fallback = matched;
    }
    return fallback.map(s => ({
        id: s.id,
        name: s.name,
        description: s.description || '',
        icon: s.image_url || s.name.toLowerCase(),
        imageUrl: null,
        classId: s.class_id,
        class_id: s.class_id,
    }));
}
export async function getTopics(options = {}) {
    const { subjectId, subjectName, grade, board } = options;
    let targetSubjectIds = [];
    if (subjectId) {
        targetSubjectIds = [subjectId];
    }
    else if (subjectName || grade || board) {
        const subjects = await getSubjects({ grade, board });
        const norm = normalizeSubjectName(subjectName);
        const matched = subjects.filter(s => !norm || s.name.toLowerCase().includes(norm.toLowerCase()));
        targetSubjectIds = matched.map(s => s.id);
    }
    // 1. Supabase Query
    if (canUseSupabase()) {
        try {
            let q = supabase.from('topic').select('*');
            if (targetSubjectIds.length > 0) {
                q = q.in('subject_id', targetSubjectIds);
            }
            const { data: topics, error } = await withTimeout(q.limit(100));
            if (!error && topics && topics.length > 0) {
                const topicIds = topics.map((t) => t.id);
                const { data: subtopics } = await withTimeout(supabase.from('subtopic').select('*').in('topic_id', topicIds));
                recordSupabaseSuccess();
                return topics.map((t, idx) => {
                    const childSubs = (subtopics || []).filter((s) => s.topic_id === t.id);
                    return {
                        id: t.id,
                        subjectId: t.subject_id,
                        subject_id: t.subject_id,
                        name: t.name,
                        description: t.description || '',
                        difficulty: t.difficulty || 'Medium',
                        sequenceOrder: idx + 1,
                        sequence_order: idx + 1,
                        imageUrl: t.image_url || '',
                        image_url: t.image_url || '',
                        subtopics: childSubs.map((s, sIdx) => ({
                            id: s.id,
                            topicId: s.topic_id,
                            topic_id: s.topic_id,
                            name: s.name,
                            description: s.description || '',
                            orderIndex: sIdx + 1,
                            order_index: sIdx + 1,
                            difficulty: s.difficulty || 'Easy',
                        })),
                    };
                });
            }
        }
        catch (e) {
            recordSupabaseFailure(e);
        }
    }
    // 2. Drizzle Query
    if (canUseDrizzle()) {
        try {
            let tQuery = db.select().from(topic);
            if (targetSubjectIds.length > 0) {
                tQuery = tQuery.where(inArray(topic.subject_id, targetSubjectIds));
            }
            const topics = await withTimeout(tQuery);
            if (topics && topics.length > 0) {
                const topicIds = topics.map((t) => t.id);
                const subtopics = await withTimeout(db.select().from(subtopic).where(inArray(subtopic.topic_id, topicIds)));
                recordDrizzleSuccess();
                return topics.map((t, idx) => ({
                    id: t.id,
                    subjectId: t.subject_id,
                    subject_id: t.subject_id,
                    name: t.name,
                    description: t.description || '',
                    difficulty: t.difficulty || 'Medium',
                    sequenceOrder: idx + 1,
                    sequence_order: idx + 1,
                    imageUrl: t.image_url || '',
                    image_url: t.image_url || '',
                    subtopics: subtopics.filter((s) => s.topic_id === t.id).map((s, sIdx) => ({
                        id: s.id,
                        topicId: s.topic_id,
                        topic_id: s.topic_id,
                        name: s.name,
                        description: s.description || '',
                        orderIndex: sIdx + 1,
                        order_index: sIdx + 1,
                        difficulty: s.difficulty || 'Easy',
                    })),
                }));
            }
        }
        catch (e) {
            recordDrizzleFailure(e);
        }
    }
    // 3. Robust Fallback to Seed Topics
    return formatSeedTopics(targetSubjectIds);
}
export async function getSubtopics(options = {}) {
    const { topicId } = options;
    if (canUseSupabase()) {
        try {
            let q = supabase.from('subtopic').select('*');
            if (topicId)
                q = q.eq('topic_id', topicId);
            const { data: subtopics, error } = await withTimeout(q.limit(100));
            if (!error && subtopics && subtopics.length > 0) {
                recordSupabaseSuccess();
                return subtopics.map((s, idx) => ({
                    id: s.id,
                    topicId: s.topic_id,
                    topic_id: s.topic_id,
                    name: s.name,
                    description: s.description || '',
                    orderIndex: idx + 1,
                    order_index: idx + 1,
                    difficulty: s.difficulty || 'Easy',
                }));
            }
        }
        catch (e) {
            recordSupabaseFailure(e);
        }
    }
    if (canUseDrizzle()) {
        try {
            let sQuery = db.select().from(subtopic);
            if (topicId)
                sQuery = sQuery.where(eq(subtopic.topic_id, topicId));
            const subtopics = await withTimeout(sQuery);
            if (subtopics && subtopics.length > 0) {
                recordDrizzleSuccess();
                return subtopics.map((s, idx) => ({
                    id: s.id,
                    topicId: s.topic_id,
                    topic_id: s.topic_id,
                    name: s.name,
                    description: s.description || '',
                    orderIndex: idx + 1,
                    order_index: idx + 1,
                    difficulty: s.difficulty || 'Easy',
                }));
            }
        }
        catch (e) {
            recordDrizzleFailure(e);
        }
    }
    // Fallback to seed subtopics
    return formatSeedSubtopics(topicId);
}
export async function getIslands(userId) {
    let dbSubjects = [];
    if (canUseSupabase()) {
        try {
            const { data } = await withTimeout(supabase.from('subject').select('id, name'), 1500);
            if (data && data.length > 0) {
                dbSubjects = data;
                recordSupabaseSuccess();
            }
        }
        catch (e) {
            recordSupabaseFailure(e);
        }
    }
    let userProgression = {};
    if (userId && canUseSupabase()) {
        try {
            const { data: userIslands } = await withTimeout(supabase.from('island').select('*').eq('user_id', userId), 1500);
            if (userIslands && userIslands.length > 0) {
                for (const ui of userIslands) {
                    userProgression[ui.subject_id] = ui;
                }
                recordSupabaseSuccess();
            }
        }
        catch (e) {
            recordSupabaseFailure(e);
        }
    }
    return ARCHIPELAGO_ISLANDS.map(isl => {
        const norm = normalizeSubjectName(isl.subject);
        const matchedSubject = dbSubjects.find(s => s.name.toLowerCase() === norm?.toLowerCase() || s.name.toLowerCase() === isl.name.toLowerCase());
        const userProgress = matchedSubject ? userProgression[matchedSubject.id] : null;
        return {
            id: isl.id,
            name: isl.name,
            subject: isl.subject,
            subjectId: matchedSubject?.id || null,
            description: isl.description,
            academyTitle: isl.academyTitle,
            icon: isl.icon,
            themeColor: isl.themeColor,
            textColor: isl.textColor,
            relativeOffset: isl.relativeOffset,
            highlights: isl.highlights,
            localAssetPath: isl.localAssetPath,
            fallbackAssetUrl: isl.fallbackAssetUrl,
            unlocked: true,
            level: userProgress?.level || 1,
        };
    });
}
