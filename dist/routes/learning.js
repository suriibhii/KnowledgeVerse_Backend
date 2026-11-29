import { Router } from 'express';
import { updateProgressAndStats, getSenseiLearningDossier, supabase } from '../db/operations.js';
import { generateLearningContentWithGroq } from '../services/groq.js';
import { getStudentCurriculumForContext, resolveRequestedTopicFromCurriculum, resolveStudentAcademicContext, } from '../services/student_curriculum.js';
import Groq from 'groq-sdk';
export const learningRouter = Router();
/**
 * @swagger
 * /api/learning/sensei:
 *   get:
 *     summary: Retrieve Sensei Adaptive Dossier, Recommendations, and Training Queue
 *     tags: [Learning]
 */
learningRouter.get('/sensei', async (req, res) => {
    try {
        const userId = req.query.userId;
        const dossier = await getSenseiLearningDossier(userId);
        res.json({
            success: true,
            ...dossier
        });
    }
    catch (err) {
        console.error('❌ [Sensei Dossier Error]:', err);
        res.status(500).json({
            success: false,
            error: 'Failed to retrieve Sensei dossier',
            details: err?.message || err
        });
    }
});
learningRouter.get('/student-curriculum', async (req, res) => {
    try {
        const { userId, user_id, classId, class_id, grade, board, curriculum, subject } = req.query;
        const context = await resolveStudentAcademicContext({
            userId: (userId || user_id),
            classId: (classId || class_id),
            grade: grade,
            board: (board || curriculum),
        });
        const resolved = await getStudentCurriculumForContext(context, subject);
        res.json({
            success: true,
            ...resolved,
        });
    }
    catch (err) {
        console.error('❌ [Student Curriculum Error]:', err);
        res.status(500).json({
            success: false,
            error: 'Failed to resolve student curriculum',
            details: err?.message || err,
        });
    }
});
/**
 * @swagger
 * /api/learning/topics:
 *   get:
 *     summary: Fetch Topics and Subtopics for a Subject from Student's Class & Board
 *     tags: [Learning]
 */
learningRouter.get('/topics', async (req, res) => {
    try {
        const { userId, user_id, subject, classId, class_id, grade, board, curriculum } = req.query;
        const context = await resolveStudentAcademicContext({
            userId: (userId || user_id),
            classId: (classId || class_id),
            grade: grade,
            board: (board || curriculum),
        });
        const resolved = await getStudentCurriculumForContext(context, subject);
        res.json({
            success: true,
            student: resolved.student,
            subjects: resolved.subjects,
            topics: resolved.topics,
        });
    }
    catch (err) {
        console.error('❌ [Learning Topics Error]:', err);
        res.status(500).json({ success: false, error: 'Failed to retrieve curriculum topics', details: err?.message || err });
    }
});
// Cache instances
const groq = process.env.GROQ_API_KEY ? new Groq({ apiKey: process.env.GROQ_API_KEY }) : null;
/**
 * @swagger
 * /api/learning/content:
 *   post:
 *     summary: Fetch Random Questions for a Subtopic or Topic
 *     tags: [Learning]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               subtopic_id:
 *                 type: string
 *                 example: "c0000009-0001-0000-0000-000000000065"
 *               topic_id:
 *                 type: string
 *                 example: "c0000001-0001-0000-0000-000000000000"
 *               limit:
 *                 type: integer
 *                 example: 5
 *     responses:
 *       200:
 *         description: Successful response containing random questions
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 questions:
 *                   type: array
 *                   items:
 *                     type: object
 *       500:
 *         description: Failed to retrieve learning content
 */
async function handleLearningContentRequest(input) {
    // 1 & 2. Check student's current Class and Board from backend profile / class table
    const studentCtx = await resolveStudentAcademicContext({
        userId: input.user_id || input.userId,
        classId: input.class_id || input.classId,
        grade: input.grade,
        board: input.board || input.curriculum,
    });
    // 3. Calculate/find the subjects & topics that student reads in that class + board
    const curriculum = await getStudentCurriculumForContext(studentCtx, input.subject);
    const resolvedTarget = resolveRequestedTopicFromCurriculum(curriculum, {
        subject: input.subject,
        topic: input.topic,
        topicId: input.topic_id || input.topicId,
        subtopicId: input.subtopic_id || input.subtopicId,
        buildingId: input.building_id || input.buildingId,
        buildingName: input.building_name || input.buildingName,
    });
    // 4. Generate castle quiz questions via Groq Free Tier API tailored to that exact Class, Board, Subject & Topic
    const limit = Number(input.limit) || 4;
    const generated = await generateLearningContentWithGroq({
        user_id: studentCtx.userId,
        building_id: input.building_id || input.buildingId || 'sanctum',
        building_name: input.building_name || input.buildingName || resolvedTarget.topicName,
        subject: resolvedTarget.subject,
        difficulty: input.difficulty || 'Medium',
        student_level: Number(input.student_level || input.studentLevel) || 1,
        topic: resolvedTarget.topicName,
        subtopic: resolvedTarget.subtopicName,
        topic_description: resolvedTarget.topicDescription,
        grade: studentCtx.grade,
        curriculum: studentCtx.board,
        limit,
    });
    return {
        success: true,
        ...generated,
        student_context: {
            user_id: studentCtx.userId || null,
            class_id: studentCtx.classId,
            grade: studentCtx.grade,
            board: studentCtx.board,
            resolved_from: studentCtx.resolvedFrom,
        },
        available_subjects: curriculum.subjects.map((s) => s.name),
        resolved_topic_id: resolvedTarget.topicId || null,
        resolved_subtopic_id: resolvedTarget.subtopicId || null,
    };
}
learningRouter.get('/content', async (req, res) => {
    try {
        const payload = await handleLearningContentRequest(req.query);
        res.json(payload);
    }
    catch (err) {
        console.error('❌ [Learning Content GET Error]:', err);
        res.status(500).json({ success: false, error: 'Failed to retrieve learning content', details: err?.message || err });
    }
});
learningRouter.post('/content', async (req, res) => {
    try {
        const payload = await handleLearningContentRequest(req.body || {});
        res.json(payload);
    }
    catch (err) {
        console.error('❌ [Learning Content Error]:', err);
        res.status(500).json({ success: false, error: 'Failed to retrieve learning content', details: err?.message || err });
    }
});
/**
 * @swagger
 * /api/learning/chat:
 *   post:
 *     summary: Chat with AI Tutor using Groq
 *     tags: [Learning]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               message:
 *                 type: string
 *                 example: "Can you explain Newton's second law?"
 *     responses:
 *       200:
 *         description: AI Tutor response
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 response:
 *                   type: string
 *                   example: "Newton's second law states that Force equals mass times acceleration (F=ma)."
 *       500:
 *         description: Server Error
 */
learningRouter.post('/chat', async (req, res) => {
    try {
        const { message, messages, studentContext } = req.body || {};
        if (!message)
            return res.status(400).json({ success: false, error: 'Message is required' });
        const grade = studentContext?.grade || 'Class 10';
        const board = studentContext?.curriculum || 'CBSE';
        const subject = studentContext?.subject || 'General Studies';
        const topic = studentContext?.activeTopic || studentContext?.attunedChapter || '';
        const systemPrompt = `You are Archmage Aetherius, a clear, concise, encouraging AI Tutor in KnowledgeVerse.\n` +
            `Student Context: ${grade} (${board} board), Subject: ${subject}${topic ? `, Chapter: ${topic}` : ''}.\n` +
            `Calibrate explanations and examples strictly to ${grade} (${board}) level. ` +
            `Format cleanly with short paragraphs and plain bullet points (no raw LaTeX delimiters or noisy markdown tables).`;
        const historyTurns = Array.isArray(messages)
            ? messages
                .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
                .slice(-12)
                .map((m) => ({ role: m.role, content: String(m.content) }))
            : [];
        const groqMessages = [
            { role: 'system', content: systemPrompt },
            ...(historyTurns.length > 0 ? historyTurns : [{ role: 'user', content: String(message) }]),
        ];
        if (groq) {
            const chatModels = ['qwen/qwen3.8-27b', 'openai/gpt-oss-120b', 'openai/gpt-oss-20b'];
            for (const model of chatModels) {
                try {
                    const completion = await groq.chat.completions.create({
                        model,
                        messages: groqMessages,
                        temperature: 0.65,
                        max_tokens: 900,
                    });
                    const rawReply = completion.choices[0]?.message?.content;
                    if (rawReply) {
                        const cleanReply = rawReply.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
                        return res.json({
                            success: true,
                            response: cleanReply || rawReply,
                        });
                    }
                }
                catch (aiErr) {
                    console.warn(`⚠️ [Groq Chat ${model}]:`, aiErr?.message || aiErr);
                }
            }
        }
        // High quality offline Sensei educational response
        const query = message.toLowerCase();
        let responseText = `Greetings, explorer! As your KnowledgeVerse Sensei, I am here to illuminate your path. `;
        if (query.includes('newton') || query.includes('force') || query.includes('law')) {
            responseText += `Newton's laws govern classical mechanics: First (Inertia: an object at rest stays at rest), Second (F = ma, Force equals mass times acceleration), and Third (Action & Reaction: every action has an equal and opposite reaction).`;
        }
        else if (query.includes('pythagor') || query.includes('triangle') || query.includes('hypotenuse')) {
            responseText += `The Pythagorean Theorem states that in any right triangle, the square of the hypotenuse equals the sum of the squares of the other two sides: a² + b² = c².`;
        }
        else if (query.includes('cell') || query.includes('mitochondria') || query.includes('bio')) {
            responseText += `In biology, the cell is the fundamental unit of life. Mitochondria are the powerhouses of the eukaryotic cell, generating ATP through cellular respiration!`;
        }
        else if (query.includes('atom') || query.includes('element') || query.includes('chem')) {
            responseText += `Atoms are the building blocks of matter, composed of protons and neutrons in the central nucleus, orbited by electrons in distinct energy shells.`;
        }
        else if (query.includes('code') || query.includes('algorithm') || query.includes('binary')) {
            responseText += `In computer science, algorithms are step-by-step procedures to solve problems. Modern computers represent data in binary (0s and 1s), representing high and low electrical voltages.`;
        }
        else {
            responseText += `You asked: "${message}". In your studies, remember to break down complex problems into fundamental axioms, formulate hypotheses, and test your understanding through practice questions!`;
        }
        res.json({
            success: true,
            response: responseText
        });
    }
    catch (err) {
        console.error('❌ [Chat Error]:', err);
        res.status(500).json({ success: false, error: 'Failed to generate response' });
    }
});
/**
 * @swagger
 * /api/learning/submit-quiz:
 *   post:
 *     summary: Submit Quiz Answers and Award XP & Coins
 *     tags: [Learning]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               user_id:
 *                 type: string
 *               building_id:
 *                 type: string
 *               subject:
 *                 type: string
 *               correct_answers:
 *                 type: integer
 *               total_questions:
 *                 type: integer
 *               difficulty:
 *                 type: string
 *     responses:
 *       200:
 *         description: Successful response
 *       500:
 *         description: Failed to submit quiz results
 */
learningRouter.post('/submit-quiz', async (req, res) => {
    try {
        const { user_id, building_id, subject, correct_answers, total_questions } = req.body || {};
        const uId = user_id || 'demo-user-123';
        const bId = building_id || 'code';
        const subName = subject || 'Computer Science';
        const correctCount = Number(correct_answers) || 0;
        const totalCount = Number(total_questions) || 4;
        const difficultyLevel = req.body.difficulty || "Medium";
        const result = await updateProgressAndStats(uId, bId, subName, correctCount, totalCount, difficultyLevel);
        res.json({
            success: true,
            message: 'Quiz score submitted successfully',
            xp_earned: result.xpEarned,
            coins_earned: result.coinsEarned,
            gems_earned: result.gemsEarned,
            new_xp: result.newProfile.xp,
            new_level: result.newProfile.level,
            new_coins: result.newProfile.coins,
            new_gems: result.newProfile.gems,
            profile: result.newProfile,
        });
    }
    catch (err) {
        console.error('❌ [Quiz Submit Error]:', err);
        res.status(500).json({ success: false, error: 'Failed to submit quiz results' });
    }
});
/**
 * @swagger
 * /api/learning/buildings/progress:
 *   get:
 *     summary: Retrieve building progression for a user
 *     tags: [Learning]
 *     parameters:
 *       - in: query
 *         name: userId
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Building progression data
 */
learningRouter.get('/buildings/progress', async (req, res) => {
    try {
        const userId = req.query.userId;
        let buildings = [];
        if (userId) {
            try {
                const { data } = await supabase.from('building').select('*').eq('user_id', userId);
                if (data && data.length > 0) {
                    buildings = data.map((b) => ({
                        building_id: b.id || b.topic_id || 'code',
                        subject: b.subject || 'Mathematics',
                        level: b.level || 1,
                        answered_questions: b.answered_questions || 0,
                        xp: b.xp || 0
                    }));
                }
            }
            catch (e) { }
        }
        res.json({
            success: true,
            buildings,
            islands: []
        });
    }
    catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});
learningRouter.post('/buildings/progress', async (req, res) => {
    try {
        const { userId, buildingId, subject, level, answeredQuestions, xp } = req.body || {};
        if (userId) {
            try {
                await supabase.from('building').upsert({
                    user_id: userId,
                    topic_id: buildingId || 'b0000010-0001-0000-0000-000000000041',
                    level: level || 1,
                    answered_questions: answeredQuestions || 0
                });
            }
            catch (e) { }
        }
        res.json({ success: true });
    }
    catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});
/**
 * @swagger
 * /api/learning/tts:
 *   post:
 *     summary: TTS Endpoint for Question / Lesson Audio using ElevenLabs
 *     tags: [Learning]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               text:
 *                 type: string
 *                 example: "Welcome to KnowledgeVerse!"
 *     responses:
 *       200:
 *         description: Successful response containing raw audio stream
 *         content:
 *           audio/mpeg:
 *             schema:
 *               type: string
 *               format: binary
 *       500:
 *         description: Error
 */
learningRouter.post('/tts', async (req, res) => {
    try {
        const { text } = req.body || {};
        if (!text)
            return res.status(400).json({ success: false, error: 'Text is required' });
        const apiKey = process.env.ELEVEN_LABS_API_KEY;
        if (!apiKey) {
            // Graceful offline fallback: return valid lightweight MPEG audio frame
            const fallbackAudio = Buffer.from([
                0xFF, 0xFB, 0x90, 0x64, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00
            ]);
            res.setHeader('Content-Type', 'audio/mpeg');
            res.setHeader('Content-Length', fallbackAudio.length);
            return res.send(fallbackAudio);
        }
        // Using "Rachel" voice as default
        const voiceId = "21m00Tcm4TlvDq8ikWAM";
        const response = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}?output_format=mp3_44100_128`, {
            method: 'POST',
            headers: {
                'Accept': 'audio/mpeg',
                'xi-api-key': apiKey,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                text: text,
                model_id: "eleven_monolingual_v1",
                voice_settings: {
                    stability: 0.5,
                    similarity_boost: 0.5
                }
            })
        });
        if (!response.ok) {
            const errText = await response.text();
            throw new Error(`ElevenLabs API error: ${response.status} ${errText}`);
        }
        const arrayBuffer = await response.arrayBuffer();
        const buffer = Buffer.from(arrayBuffer);
        res.setHeader('Content-Type', 'audio/mpeg');
        res.setHeader('Content-Length', buffer.length);
        res.send(buffer);
    }
    catch (err) {
        console.warn('⚠️ [TTS Offline Fallback]:', err?.message || err);
        const fallbackAudio = Buffer.from([
            0xFF, 0xFB, 0x90, 0x64, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00
        ]);
        res.setHeader('Content-Type', 'audio/mpeg');
        res.setHeader('Content-Length', fallbackAudio.length);
        res.send(fallbackAudio);
    }
});
