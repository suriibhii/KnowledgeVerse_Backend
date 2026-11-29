import { Groq } from 'groq-sdk';
import { env } from '../config/env.js';
import { getQuestionsForBuilding, getSubjectQuestionBank } from '../data/questionsData.js';
import { normalizeBoard, normalizeGrade, normalizeGradeKey } from '../db/operations/class.js';
const GROQ_API_KEY = env.GROQ_API_KEY || process.env.GROQ_API_KEY || '';
// Verified live Groq Free-Tier text generation models ordered by quality/speed
const GROQ_CHAT_MODELS = [
    'qwen/qwen3.8-27b',
    'openai/gpt-oss-120b',
    'openai/gpt-oss-20b',
    'allam-2-7b',
];
// Per-model rate-limit cooldown tracking to avoid hammering a 429-throttled model
const modelCooldownUntil = new Map();
const MODEL_COOLDOWN_MS = 30_000;
let groqClient = null;
function getGroqClient() {
    if (!groqClient) {
        if (!GROQ_API_KEY) {
            throw new Error('GROQ_API_KEY is not configured');
        }
        groqClient = new Groq({
            apiKey: GROQ_API_KEY,
            maxRetries: 0,
            timeout: 7000,
        });
    }
    return groqClient;
}
/** Allows unit tests to inject a mock Groq client without changing production paths. */
export function setGroqClientForTest(mockClient) {
    groqClient = mockClient;
    questionPoolCache.clear();
    servedBySessionMap.clear();
    modelCooldownUntil.clear();
}
function fisherYatesShuffle(arr) {
    const copy = [...arr];
    for (let i = copy.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
}
/**
 * Extracts valid JSON from LLM outputs that may include <think>...</think> blocks or markdown fences.
 */
function extractJsonFromModelOutput(rawText) {
    let cleaned = rawText
        .replace(/<think>[\s\S]*?<\/think>/gi, '')
        .replace(/```json\s*/gi, '')
        .replace(/```\s*/g, '')
        .trim();
    try {
        return JSON.parse(cleaned);
    }
    catch {
        const firstBrace = cleaned.indexOf('{');
        const lastBrace = cleaned.lastIndexOf('}');
        if (firstBrace >= 0 && lastBrace > firstBrace) {
            cleaned = cleaned.slice(firstBrace, lastBrace + 1);
            return JSON.parse(cleaned);
        }
        throw new Error('Invalid JSON payload from Groq model');
    }
}
function validateAndShuffleQuestions(rawQuestions) {
    const seenStems = new Set();
    const validated = [];
    for (let i = 0; i < rawQuestions.length; i++) {
        const q = rawQuestions[i];
        const qText = String(q?.question || '').trim();
        if (qText.length < 8)
            continue;
        const stemKey = qText.toLowerCase();
        if (seenStems.has(stemKey))
            continue;
        const rawOpts = Array.isArray(q?.options) ? q.options : [];
        const distinctOpts = [];
        const seenOpts = new Set();
        for (const o of rawOpts) {
            const optStr = String(typeof o === 'string' ? o : o?.answer ?? '').trim();
            if (!optStr)
                continue;
            const optKey = optStr.toLowerCase();
            if (!seenOpts.has(optKey)) {
                seenOpts.add(optKey);
                distinctOpts.push(optStr);
            }
        }
        if (distinctOpts.length < 4)
            continue;
        const fourOpts = distinctOpts.slice(0, 4);
        // Resolve true correct answer text before shuffling
        let correctText = String(q?.correct_answer_text || q?.correct_answer || '').trim();
        if (!correctText || !fourOpts.some((opt) => opt.toLowerCase() === correctText.toLowerCase())) {
            let rawIdx = 0;
            if (typeof q?.correct_index === 'number') {
                rawIdx = q.correct_index;
            }
            else if (typeof q?.correct_index === 'string') {
                const upper = q.correct_index.trim().toUpperCase();
                if (upper === 'A')
                    rawIdx = 0;
                else if (upper === 'B')
                    rawIdx = 1;
                else if (upper === 'C')
                    rawIdx = 2;
                else if (upper === 'D')
                    rawIdx = 3;
                else
                    rawIdx = parseInt(upper, 10) || 0;
            }
            if (rawIdx < 0 || rawIdx >= 4)
                rawIdx = 0;
            correctText = fourOpts[rawIdx];
        }
        const shuffledOpts = fisherYatesShuffle(fourOpts);
        const finalIndex = Math.max(0, shuffledOpts.findIndex((opt) => opt.toLowerCase() === correctText.toLowerCase()));
        const finalAnswerText = shuffledOpts[finalIndex];
        seenStems.add(stemKey);
        validated.push({
            id: Number(q?.id) || validated.length + 1,
            question: qText,
            options: shuffledOpts,
            correct_index: finalIndex,
            correct_answer_text: finalAnswerText,
            explanation: String(q?.explanation || `The correct answer is "${finalAnswerText}".`).trim(),
        });
    }
    return validated;
}
async function callGroqJson(systemPrompt, userPrompt, maxTokens = 2600) {
    const groq = getGroqClient();
    const now = Date.now();
    // Order models: non-cooled-down models first, then cooled-down models as last resort
    const activeModels = GROQ_CHAT_MODELS.filter((m) => (modelCooldownUntil.get(m) || 0) <= now);
    const modelsToTry = activeModels.length > 0 ? activeModels : GROQ_CHAT_MODELS;
    let lastError = null;
    for (const model of modelsToTry) {
        try {
            const completion = await groq.chat.completions.create({
                model,
                messages: [
                    { role: 'system', content: systemPrompt },
                    { role: 'user', content: userPrompt },
                ],
                response_format: { type: 'json_object' },
                temperature: 0.75,
                max_tokens: maxTokens,
            });
            const content = completion.choices[0]?.message?.content;
            if (content) {
                const parsed = extractJsonFromModelOutput(content);
                return { data: parsed, model };
            }
        }
        catch (err) {
            lastError = err;
            const status = err?.status || err?.statusCode;
            const msg = String(err?.message || err || '');
            // Retry without response_format if a specific Groq model rejects json_object mode
            if (status === 400 && msg.toLowerCase().includes('response_format')) {
                try {
                    const fallbackCompletion = await groq.chat.completions.create({
                        model,
                        messages: [
                            { role: 'system', content: `${systemPrompt}\nReturn ONLY raw JSON with no markdown or commentary.` },
                            { role: 'user', content: userPrompt },
                        ],
                        temperature: 0.75,
                        max_tokens: maxTokens,
                    });
                    const content = fallbackCompletion.choices[0]?.message?.content;
                    if (content) {
                        return { data: extractJsonFromModelOutput(content), model };
                    }
                }
                catch (retryErr) {
                    lastError = retryErr;
                }
            }
            if (status === 429 || msg.includes('429') || msg.toLowerCase().includes('rate limit')) {
                modelCooldownUntil.set(model, Date.now() + MODEL_COOLDOWN_MS);
                console.warn(`⏳ [Groq Rate Limit on ${model}]: Switching to next free-tier model`);
            }
            else if (!status && msg.toLowerCase().includes('connection error')) {
                console.warn(`⚠️ [Groq Network Offline on ${model}]: ${msg}`);
                break;
            }
            else {
                console.warn(`⚠️ [Groq Model ${model} Error]: ${msg}`);
            }
        }
    }
    throw lastError || new Error('All Groq free-tier models failed');
}
const questionPoolCache = new Map();
const servedBySessionMap = new Map();
const POOL_TTL_MS = 30 * 60 * 1000;
function getGradePedagogyGuidance(grade) {
    const numMatch = grade.match(/\d+/);
    const gNum = numMatch ? parseInt(numMatch[0], 10) : 10;
    if (gNum <= 6) {
        return `Class ${gNum} (Upper Primary): Use clear, approachable language, arithmetic, fractions, basic geometry, foundational science observations, and simple coding logic. Strictly NO algebra quadratics, NO trigonometry, NO calculus.`;
    }
    if (gNum <= 8) {
        return `Class ${gNum} (Middle School): Use middle-school standards (rational numbers, linear equations, basic algebraic identities, force/pressure/sound/light reflection, acids/bases, cell organelles, binary/flowcharts). Strictly NO Class 10+ trigonometry, NO calculus, NO organic reaction mechanisms.`;
    }
    if (gNum <= 10) {
        return `Class ${gNum} (Secondary Board Level): Use secondary standards (quadratics, AP, basic trigonometry, coordinate geometry, Ohm's law, ray optics, balancing chemical equations, carbon compounds, life processes, Python/SQL). Strictly NO calculus derivatives/integrals or Class 11-12 quantum/electromagnetism derivations.`;
    }
    return `Class ${gNum} (Senior Secondary Board Level): Use senior secondary analytical rigor (calculus, vectors/matrices, Gauss law/EMI/modern physics, chemical kinetics/equilibrium/organic mechanisms, molecular genetics/biotech, data structures/complexity).`;
}
function drawUnseenFromPool(poolKey, sessionKey, count) {
    const pool = questionPoolCache.get(poolKey);
    if (!pool || Date.now() - pool.updatedAt > POOL_TTL_MS)
        return [];
    let seen = servedBySessionMap.get(sessionKey);
    if (!seen) {
        seen = new Set();
        servedBySessionMap.set(sessionKey, seen);
    }
    const unseen = pool.questions.filter((q) => !seen.has(q.question.toLowerCase()));
    if (unseen.length < count)
        return [];
    const chosen = fisherYatesShuffle(unseen).slice(0, count);
    for (const q of chosen) {
        seen.add(q.question.toLowerCase());
    }
    if (seen.size > 200)
        seen.clear();
    // Re-shuffle options on every serve
    return validateAndShuffleQuestions(chosen);
}
/**
 * Generates Castle Learning Content & Quiz Questions using Groq Free Tier API,
 * calibrated strictly to the student's resolved Class, Board, Subject, and Topic.
 */
export async function generateLearningContentWithGroq(request) {
    const buildingId = request.building_id || 'code';
    const buildingName = request.building_name || 'Learning Sanctum';
    const subject = request.subject || 'Mathematics';
    const grade = normalizeGrade(request.grade);
    const board = normalizeBoard(request.curriculum);
    const topic = request.topic || buildingName;
    const subtopic = request.subtopic || '';
    const limit = Math.max(4, Math.min(8, Number(request.limit) || 4));
    const poolKey = `learn_${normalizeGradeKey(grade)}_${board}_${subject.toLowerCase()}_${topic.toLowerCase()}_${subtopic.toLowerCase()}`;
    const sessionKey = `${request.user_id || 'anon'}_${poolKey}`;
    // 1. Serve unseen questions from Groq batch pool if available (conserves Groq free-tier quota)
    const existingPool = questionPoolCache.get(poolKey);
    const cachedBatch = drawUnseenFromPool(poolKey, sessionKey, limit);
    if (existingPool && cachedBatch.length >= limit) {
        console.log(`📦 [Groq Pool Hit]: Serving ${limit} fresh MCQs for ${grade} ${board} ${subject} (${topic})`);
        return {
            building_id: buildingId,
            building_name: buildingName,
            subject,
            topic: subtopic ? `${topic} • ${subtopic}` : topic,
            explanation: existingPool.explanation,
            core_principle: existingPool.core_principle,
            key_formula_or_rule: existingPool.key_formula_or_rule,
            key_takeaways: existingPool.key_takeaways,
            questions: cachedBatch,
            audio_available: false,
            source: existingPool.source,
            cache_key: poolKey,
        };
    }
    // 2. Generate a fresh batch (8 questions) via Groq Free Tier API
    const avoidList = existingPool
        ? existingPool.questions.slice(-8).map((q) => `- ${q.question}`).join('\n')
        : '';
    const systemPrompt = `You are the Master Curriculum Scholar of KnowledgeVerse.
Generate an accurate, board-aligned learning module and 8 unique multiple-choice questions strictly tailored to:
- Student Class: ${grade}
- Education Board: ${board}
- Subject: ${subject}
- Chapter/Topic: ${topic}${subtopic ? `\n- Subtopic: ${subtopic}` : ''}

STRICT PEDAGOGICAL CALIBRATION:
${getGradePedagogyGuidance(grade)}
Align terminology and syllabus scope with the ${board} board for ${grade}.

ACCURACY & OUTPUT RULES:
1. Return ONLY a valid JSON object (no markdown fences, no commentary).
2. "explanation": 6 to 8 detailed, textbook-style conceptual sentences across 2-3 paragraphs calibrated for ${grade} (${board}) explaining what the topic means, why it matters, and how it works intuitively.
3. "core_principle": 3 to 4 rich sentences stating the foundational definition, mechanism, edge cases, and derivation/reasoning for ${topic}${subtopic ? ` (${subtopic})` : ''}.
4. "key_formula_or_rule": The primary formula, rule, or governing law for this exact topic in ${grade} ${board} ${subject}.
5. "key_takeaways": Array of 3 concise bullet takeaways specific to ${topic}.
6. "questions": an array of 8 distinct, unambiguous MCQs with 4 distinct options each.
7. Every question MUST include BOTH "correct_index" (0..3) AND "correct_answer_text" matching the exact option string.
8. Include a clear 1-2 sentence step-by-step "explanation" on every question.`;
    const userPrompt = `Create an organized study explanation and 8 unique ${grade} (${board}) ${subject} MCQs on "${topic}"${subtopic ? ` focusing on "${subtopic}"` : ''}.
${request.topic_description ? `Topic context: ${request.topic_description}\n` : ''}${avoidList ? `Avoid repeating these previously asked questions:\n${avoidList}\n` : ''}
JSON format:
{
  "explanation": "3-4 sentence clear overview of the topic...",
  "core_principle": "2 sentence core definition/mechanism...",
  "key_formula_or_rule": "Key formula, rule, or historical/scientific law...",
  "key_takeaways": ["Takeaway 1", "Takeaway 2", "Takeaway 3"],
  "questions": [
    {
      "id": 1,
      "question": "Question text?",
      "options": ["Option A", "Option B", "Option C", "Option D"],
      "correct_index": 0,
      "correct_answer_text": "Option A",
      "explanation": "Why Option A is correct."
    }
  ]
}`;
    try {
        const { data, model } = await callGroqJson(systemPrompt, userPrompt, 3200);
        const validated = validateAndShuffleQuestions(Array.isArray(data?.questions) ? data.questions : []);
        if (validated.length >= 4) {
            const moduleExplanation = String(data?.explanation || '').trim() ||
                `Master ${topic} in ${subject} aligned with ${board} ${grade} standards.`;
            const corePrinciple = String(data?.core_principle || '').trim() || undefined;
            const keyFormulaOrRule = String(data?.key_formula_or_rule || '').trim() || undefined;
            const keyTakeaways = Array.isArray(data?.key_takeaways)
                ? data.key_takeaways.map((x) => String(x).trim()).filter(Boolean).slice(0, 4)
                : undefined;
            const sourceTag = `groq-${model}`;
            questionPoolCache.set(poolKey, {
                explanation: moduleExplanation,
                core_principle: corePrinciple,
                key_formula_or_rule: keyFormulaOrRule,
                key_takeaways: keyTakeaways,
                questions: validated,
                source: sourceTag,
                updatedAt: Date.now(),
            });
            const served = drawUnseenFromPool(poolKey, sessionKey, Math.min(limit, validated.length));
            const finalQuestions = served.length > 0 ? served : validated.slice(0, limit);
            console.log(`⚡ [Groq AI Success (${model})]: Generated ${validated.length} MCQs for ${grade} ${board} ${subject} -> "${topic}"`);
            return {
                building_id: buildingId,
                building_name: buildingName,
                subject,
                topic: subtopic ? `${topic} • ${subtopic}` : topic,
                explanation: moduleExplanation,
                core_principle: corePrinciple,
                key_formula_or_rule: keyFormulaOrRule,
                key_takeaways: keyTakeaways,
                questions: finalQuestions,
                audio_available: false,
                source: sourceTag,
                cache_key: poolKey,
            };
        }
        throw new Error(`Groq returned insufficient valid MCQs (${validated.length})`);
    }
    catch (err) {
        console.warn(`⚠️ [Groq Learning Fallback]: ${err?.message || err}`);
        const fallback = getQuestionsForBuilding(buildingId, subject);
        const shuffledFallback = validateAndShuffleQuestions(fallback.questions);
        return {
            ...fallback,
            building_id: buildingId,
            building_name: buildingName,
            subject,
            topic: subtopic ? `${topic} • ${subtopic}` : topic,
            questions: shuffledFallback.slice(0, limit),
            source: 'offline-fallback',
            cache_key: poolKey,
        };
    }
}
/**
 * Generates class- & board-calibrated PvP duel MCQs via Groq Free Tier API.
 * Used for both 1v1 PvP Duels and 5-Player Battle Royale proximity duels.
 */
export async function generatePvPQuestionsWithGroq(params) {
    const subject = params.subject || 'Mathematics';
    const grade = normalizeGrade(params.grade);
    const board = normalizeBoard(params.board);
    const count = Math.max(3, Math.min(8, params.count || 5));
    const isOmni = /omni|all\s*domains|mixed/i.test(subject);
    const poolKey = `pvp_${normalizeGradeKey(grade)}_${board}_${subject.toLowerCase()}`;
    const sessionKey = `${params.sessionSeed || 'pvp_room'}_${poolKey}`;
    // 1. Draw unseen batch from Groq pool if available
    const existingPool = questionPoolCache.get(poolKey);
    const pooled = drawUnseenFromPool(poolKey, sessionKey, count);
    if (pooled.length >= count && existingPool) {
        console.log(`⚔️ [Groq PvP Pool Hit]: Serving ${count} fair-play MCQs for ${grade} ${board} (${subject})`);
        return pooled.map((q) => ({
            ...q,
            difficulty: 'Medium',
            question_type: 'MCQ',
            source: existingPool.source,
        }));
    }
    // 2. Call Groq Free Tier API to generate 10 crisp timed-duel MCQs for this exact Class + Board
    const avoidList = existingPool
        ? existingPool.questions.slice(-8).map((q) => `- ${q.question}`).join('\n')
        : '';
    const subjectScope = isOmni
        ? `Mixed core subjects studied in ${grade} (${board}): Mathematics, Science (Physics/Chemistry/Biology), Computer Science, and Social Science`
        : `${subject} (${grade}, ${board})`;
    const systemPrompt = `You are the Competitive Arena Arbiter for KnowledgeVerse.
Generate 10 crisp, fast-paced multiple-choice duel questions strictly calibrated for fair play at:
- Student Class: ${grade}
- Education Board: ${board}
- Arena Subject Scope: ${subjectScope}

FAIR-PLAY CALIBRATION (CRITICAL):
${getGradePedagogyGuidance(grade)}
Every question must be answerable in 8-12 seconds by a well-prepared ${grade} (${board}) student—concise stem (under 28 words) and short clear options.
NEVER include questions from higher classes than ${grade}.

ACCURACY RULES:
1. Return ONLY valid JSON with key "questions".
2. Exactly 4 distinct options per question, exactly 1 unambiguously correct answer.
3. Specify BOTH "correct_index" (0..3) AND "correct_answer_text" matching the exact option string.`;
    const userPrompt = `Generate 10 fresh ${grade} (${board}) timed-duel MCQs for ${subjectScope}.
${avoidList ? `Avoid repeating:\n${avoidList}\n` : ''}
JSON format:
{
  "questions": [
    {
      "id": 1,
      "question": "Concise question?",
      "options": ["A", "B", "C", "D"],
      "correct_index": 0,
      "correct_answer_text": "A",
      "explanation": "Short 1-sentence reason."
    }
  ]
}`;
    try {
        const { data, model } = await callGroqJson(systemPrompt, userPrompt, 3000);
        const validated = validateAndShuffleQuestions(Array.isArray(data?.questions) ? data.questions : []);
        if (validated.length >= count) {
            const sourceTag = `groq-${model}`;
            questionPoolCache.set(poolKey, {
                explanation: `${grade} ${board} ${subject}`,
                questions: validated,
                source: sourceTag,
                updatedAt: Date.now(),
            });
            const served = drawUnseenFromPool(poolKey, sessionKey, count);
            const finalQs = served.length >= count ? served : validated.slice(0, count);
            console.log(`⚡ [Groq PvP Success (${model})]: Generated ${validated.length} fair-play MCQs for ${grade} ${board} (${subject})`);
            return finalQs.map((q) => ({
                ...q,
                difficulty: 'Medium',
                question_type: 'MCQ',
                source: sourceTag,
            }));
        }
        throw new Error(`Groq returned only ${validated.length} valid PvP MCQs`);
    }
    catch (err) {
        console.warn(`⚠️ [Groq PvP Fallback]: ${err?.message || err}`);
        const bank = fisherYatesShuffle(getSubjectQuestionBank(subject));
        return validateAndShuffleQuestions(bank)
            .slice(0, count)
            .map((q) => ({
            ...q,
            difficulty: 'Medium',
            question_type: 'MCQ',
            source: 'offline-fallback',
        }));
    }
}
