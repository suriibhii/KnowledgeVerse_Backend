import { Router } from 'express';
import { matchmakePvP, cancelMatchmaking, getPvPSession, submitPvPRound, finishPvPSession, getUserPvPStats, getPvPLeaderboard, getPendingPvPChallenges, respondToPvPChallenge, consumePvPChallenge, createDuelChallenge, createPvPRoom, joinPvPRoom, getPvPRoomStatus, cancelPvPRoom, getChallengeSubject, getRandomQuestions, fisherYatesShuffle, createRoyaleRoom, joinRoyaleRoom, quickJoinRoyale, startRoyaleMatch, getRoyaleState, syncRoyalePlayer, collectRoyaleLoot, submitRoyaleDuelRound, getRoyaleDuelState, leaveRoyaleMatch, finishRoyaleMatch, warmupRoyaleQuestionPool, } from '../db/operations.js';
import { getSubjectQuestionBank } from '../data/questionsData.js';
import { generatePvPQuestionsWithGroq } from '../services/groq.js';
import { resolveStudentAcademicContext } from '../services/student_curriculum.js';
import { normalizeBoard, normalizeGrade } from '../db/operations/class.js';
export const pvpRouter = Router();
function formatPvPQuestionPayload(q) {
    const rawOptions = Array.isArray(q.options) ? q.options : [];
    const optionTexts = rawOptions.map((o) => (typeof o === 'string' ? o : o?.answer || '')).filter(Boolean);
    let correctIndex = typeof q.correct_index === 'number' ? q.correct_index : -1;
    if (correctIndex < 0 || correctIndex >= optionTexts.length) {
        const optIdx = rawOptions.findIndex((o) => typeof o === 'object' && o?.is_correct === true);
        if (optIdx >= 0) {
            correctIndex = optIdx;
        }
        else if (typeof q.correct_answer_text === 'string') {
            correctIndex = optionTexts.indexOf(q.correct_answer_text);
        }
        else if (typeof q.correct_answer === 'string') {
            correctIndex = optionTexts.indexOf(q.correct_answer);
        }
    }
    if (correctIndex < 0)
        correctIndex = 0;
    // Re-shuffle options cleanly with index tracking so correct slot is randomized across A/B/C/D
    const indexed = optionTexts.map((text, idx) => ({
        text,
        isCorrect: idx === correctIndex,
    }));
    const shuffled = fisherYatesShuffle(indexed);
    const finalOptions = shuffled.map((x) => x.text);
    const finalCorrectIdx = Math.max(0, shuffled.findIndex((x) => x.isCorrect));
    const finalCorrectText = finalOptions[finalCorrectIdx] || '';
    return {
        id: q.id || `pvp-q-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        question: q.question,
        options: finalOptions,
        correct_index: finalCorrectIdx,
        correct_answer: finalCorrectText,
        correct_answer_text: finalCorrectText,
        explanation: q.explanation || `The correct answer is "${finalCorrectText}".`,
        difficulty: q.difficulty || 'Medium',
        question_type: 'MCQ',
    };
}
/**
 * Fetch 5 validated, option-shuffled 4-choice MCQs calibrated strictly to the room's Class & Board
 * via Groq Free Tier API (with emergency fallback only if Groq is unavailable).
 */
async function getPvPQuestions(subject, grade = 'Class 10', curriculum = 'CBSE') {
    const normGrade = normalizeGrade(grade);
    const normBoard = normalizeBoard(curriculum);
    const formatted = [];
    const seenQuestions = new Set();
    const pushUnique = (qObj) => {
        const key = String(qObj?.question || '').trim().toLowerCase();
        if (!key || seenQuestions.has(key))
            return;
        const opts = Array.isArray(qObj.options) ? qObj.options : [];
        if (opts.length < 4)
            return;
        seenQuestions.add(key);
        formatted.push(formatPvPQuestionPayload(qObj));
    };
    // 1. Primary: Groq Free Tier API calibrated to (Class, Board, Subject)
    try {
        const groqQuestions = await Promise.race([
            generatePvPQuestionsWithGroq({
                subject,
                grade: normGrade,
                board: normBoard,
                count: 5,
            }),
            new Promise((resolve) => setTimeout(() => resolve([]), 3500)),
        ]);
        if (groqQuestions && groqQuestions.length > 0) {
            for (const q of groqQuestions) {
                pushUnique(q);
            }
        }
    }
    catch (err) {
        console.error('PvP Groq Question Fetch Error:', err);
    }
    // 2. Emergency fallback to DB / curated subject bank only if Groq failed/timed out
    if (formatted.length < 5) {
        try {
            const qs = await Promise.race([
                getRandomQuestions(undefined, undefined, 5, subject, undefined, normGrade),
                new Promise((resolve) => setTimeout(() => resolve([]), 800)),
            ]);
            if (qs && qs.length > 0) {
                for (const q of qs) {
                    pushUnique(q);
                }
            }
        }
        catch (err) {
            console.error('PvP DB Question Fetch Error:', err);
        }
    }
    if (formatted.length < 5) {
        const bank = fisherYatesShuffle(getSubjectQuestionBank(subject));
        for (const q of bank) {
            if (formatted.length >= 5)
                break;
            pushUnique({
                ...q,
                correct_index: typeof q.correct_index === 'number' ? q.correct_index : 0,
            });
        }
    }
    return formatted.slice(0, 5);
}
// 1. MATCHMAKING QUEUE / INSTANT AI MATCH (Practice) / REAL DUEL POOL
/**
 * @swagger
 * /api/pvp/matchmake:
 *   post:
 *     summary: Matchmake PvP
 *     tags: [Pvp]
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               userId: { type: string }
 *               playerName: { type: string }
 *               subject: { type: string }
 *               stakeCoins: { type: number }
 *               isRanked: { type: boolean }
 *               grade: { type: string }
 *               curriculum: { type: string }
 *     responses:
 *       200:
 *         description: Successful response
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 matchedWithAI: { type: boolean }
 *                 session: { type: object }
 *                 waiting: { type: boolean }
 */
pvpRouter.post('/matchmake', async (req, res) => {
    try {
        const { userId, playerName, subject, stakeCoins, isRanked, grade, curriculum, board, classId } = req.body || {};
        const uId = userId || 'demo-user-123';
        const sub = subject || 'Mathematics';
        const stake = Number(stakeCoins) >= 0 ? Number(stakeCoins) : 50;
        const ranked = isRanked !== false;
        const studentCtx = await resolveStudentAcademicContext({
            userId: String(uId),
            classId,
            grade,
            board: board || curriculum,
        });
        console.log(`⚔️ [PvP Matchmake Request]: Player "${playerName || uId}" (${uId}) | ${studentCtx.grade} (${studentCtx.board}) | ${sub}`);
        const questions = await getPvPQuestions(sub, studentCtx.grade, studentCtx.board);
        const result = await matchmakePvP(uId, sub, stake, ranked, questions, playerName || 'Explorer', studentCtx.grade, studentCtx.board);
        res.json({
            success: true,
            matchedWithAI: result.matchedWithAI,
            session: result.session,
            waiting: result.waiting || false,
            student_context: {
                grade: studentCtx.grade,
                board: studentCtx.board,
                class_id: studentCtx.classId,
            },
        });
    }
    catch (err) {
        console.error('❌ [PvP Matchmake Error]:', err);
        res.status(400).json({
            success: false,
            error: err.message || 'Failed to matchmake PvP duel',
        });
    }
});
// CANCEL MATCHMAKING QUEUE
/**
 * @swagger
 * /api/pvp/matchmake/cancel:
 *   post:
 *     summary: Cancel matchmaking
 *     tags: [Pvp]
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               userId: { type: string }
 *     responses:
 *       200:
 *         description: Successful response
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 */
pvpRouter.post('/matchmake/cancel', async (req, res) => {
    try {
        const { userId } = req.body || {};
        cancelMatchmaking(String(userId || 'demo-user-123'));
        res.json({ success: true });
    }
    catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});
// 2. GET SESSION STATE
/**
 * @swagger
 * /api/pvp/session/{sessionId}:
 *   get:
 *     summary: Get session state
 *     tags: [Pvp]
 *     parameters:
 *       - in: path
 *         name: sessionId
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Successful response
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 session: { type: object }
 */
pvpRouter.get('/session/:sessionId', async (req, res) => {
    try {
        const sessionId = String(req.params.sessionId);
        const forUserId = req.query.userId || req.query.user_id || undefined;
        const session = await getPvPSession(sessionId, forUserId);
        if (!session) {
            return res.status(404).json({ success: false, error: 'PvP Session not found' });
        }
        res.json({ success: true, session });
    }
    catch (err) {
        console.error('❌ [PvP Get Session Error]:', err);
        res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
});
// 3. SUBMIT ROUND ANSWER & COMPUTE DAMAGE
/**
 * @swagger
 * /api/pvp/session/{sessionId}/round:
 *   post:
 *     summary: Submit round answer
 *     tags: [Pvp]
 *     parameters:
 *       - in: path
 *         name: sessionId
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               user_id: { type: string }
 *               round_index: { type: number }
 *               selected_index: { type: number }
 *               time_taken_ms: { type: number }
 *     responses:
 *       200:
 *         description: Successful response
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 session: { type: object }
 *                 roundResult: { type: object }
 */
pvpRouter.post(['/session/:sessionId/round', '/round'], async (req, res) => {
    try {
        const sessionId = String(req.params.sessionId || req.body?.sessionId || req.body?.session_id);
        const user_id = req.body?.user_id || req.body?.userId;
        const round_index = req.body?.round_index !== undefined ? req.body.round_index : (req.body?.round !== undefined ? req.body.round - 1 : 0);
        const selected_index = req.body?.selected_index !== undefined ? req.body.selected_index : (req.body?.selectedAnswer !== undefined ? req.body.selectedAnswer : 0);
        const time_taken_ms = req.body?.time_taken_ms || (req.body?.timeRemaining ? (30 - req.body.timeRemaining) * 1000 : 3000);
        if (!user_id || round_index === undefined || selected_index === undefined) {
            return res.status(400).json({ success: false, error: 'Missing required round submission fields' });
        }
        const result = await submitPvPRound({
            user_id: String(user_id),
            session_id: sessionId,
            round_index: Number(round_index),
            selected_index: Number(selected_index),
            time_taken_ms: Number(time_taken_ms) || 3000,
        });
        res.json({
            success: true,
            waitingForOpponent: Boolean(result.waitingForOpponent),
            session: result.session,
            roundResult: result.roundResult,
        });
    }
    catch (err) {
        console.error('❌ [PvP Submit Round Error]:', err);
        res.status(400).json({ success: false, error: err.message || 'Failed to process round answer' });
    }
});
// 4. FINISH PVP SESSION & DISTRIBUTE REWARDS
/**
 * @swagger
 * /api/pvp/session/{sessionId}/finish:
 *   post:
 *     summary: Finish session
 *     tags: [Pvp]
 *     parameters:
 *       - in: path
 *         name: sessionId
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Successful response
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 session: { type: object }
 *                 winnerId: { type: string }
 *                 isDraw: { type: boolean }
 *                 rewards: { type: object }
 */
pvpRouter.post(['/session/:sessionId/finish', '/finish'], async (req, res) => {
    try {
        const sessionId = String(req.params.sessionId || req.body?.sessionId || req.body?.session_id);
        const forUserId = (req.body?.userId || req.body?.user_id || req.query?.userId);
        const result = await finishPvPSession(sessionId, forUserId);
        console.log(`🏆 [PvP Match Completed]: Winner: ${result.winnerId || 'DRAW'} (Session: ${sessionId})`);
        res.json({
            success: true,
            session: result.session,
            winnerId: result.winnerId,
            isDraw: result.isDraw,
            rewards: result.rewards,
            updatedProfiles: result.updatedProfiles,
            matchResult: result.matchResult,
            ratingChange: result.ratingChange,
            newRating: result.newRating,
        });
    }
    catch (err) {
        console.error('❌ [PvP Finish Session Error]:', err);
        res.status(400).json({ success: false, error: err.message || 'Failed to finish PvP duel session' });
    }
});
// 5. GET USER PVP STATS & TIER
/**
 * @swagger
 * /api/pvp/stats/{userId}:
 *   get:
 *     summary: Get user stats
 *     tags: [Pvp]
 *     parameters:
 *       - in: path
 *         name: userId
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Successful response
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 stats: { type: object }
 */
pvpRouter.get('/stats/:userId', async (req, res) => {
    try {
        const userId = String(req.params.userId || 'demo-user-123');
        const stats = await getUserPvPStats(userId);
        res.json({ success: true, stats });
    }
    catch (err) {
        console.error('❌ [PvP Get Stats Error]:', err);
        res.status(500).json({ success: false, error: 'Failed to fetch user PvP stats' });
    }
});
// 6. GET PVP LEADERBOARD
/**
 * @swagger
 * /api/pvp/leaderboard:
 *   get:
 *     summary: Get leaderboard
 *     tags: [Pvp]
 *     responses:
 *       200:
 *         description: Successful response
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 leaderboard: { type: array, items: { type: object } }
 */
pvpRouter.get('/leaderboard', async (_req, res) => {
    try {
        const leaderboard = await getPvPLeaderboard();
        res.json({ success: true, leaderboard });
    }
    catch (err) {
        console.error('❌ [PvP Leaderboard Error]:', err);
        res.status(500).json({ success: false, error: 'Failed to fetch PvP leaderboard' });
    }
});
// 7. GET PENDING CHALLENGES
/**
 * @swagger
 * /api/pvp/challenges:
 *   get:
 *     summary: Get pending challenges
 *     tags: [Pvp]
 *     parameters:
 *       - in: query
 *         name: userId
 *         required: false
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Successful response
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 received: { type: array, items: { type: object } }
 *                 sent: { type: array, items: { type: object } }
 */
pvpRouter.get('/challenges', async (req, res) => {
    try {
        const userId = req.query.userId || 'demo-user-123';
        const challenges = await getPendingPvPChallenges(userId);
        res.json({
            success: true,
            received: challenges.received,
            sent: challenges.sent,
        });
    }
    catch (err) {
        console.error('❌ [PvP Challenges Error]:', err);
        res.status(500).json({ success: false, error: 'Failed to fetch duel challenges' });
    }
});
// 8. SEND CHALLENGE TO FRIEND
/**
 * @swagger
 * /api/pvp/challenge:
 *   post:
 *     summary: Send challenge
 *     tags: [Pvp]
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               challengerId: { type: string }
 *               challengedId: { type: string }
 *               subject: { type: string }
 *               stakeCoins: { type: number }
 *               challengerName: { type: string }
 *               challengedName: { type: string }
 *     responses:
 *       200:
 *         description: Successful response
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 message: { type: string }
 *                 duel: { type: object }
 */
pvpRouter.post('/challenge', async (req, res) => {
    try {
        const { challengerId, challengedId, subject, stakeCoins, challengerName, challengedName } = req.body || {};
        if (!challengedId) {
            return res.status(400).json({ success: false, error: 'challengedId is required' });
        }
        const duel = await createDuelChallenge(challengerId || 'demo-user-123', challengedId, 'arena', subject || 'Mathematics', Number(stakeCoins) || 50, challengerName, challengedName);
        res.json({
            success: true,
            message: 'Duel challenge sent successfully',
            duel,
        });
    }
    catch (err) {
        console.error('❌ [PvP Send Challenge Error]:', err);
        res.status(500).json({ success: false, error: 'Failed to send duel challenge' });
    }
});
// 9. RESPOND TO CHALLENGE (ACCEPT / DECLINE)
/**
 * @swagger
 * /api/pvp/challenges/respond:
 *   post:
 *     summary: Respond to challenge
 *     tags: [Pvp]
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               challengeId: { type: string }
 *               accept: { type: boolean }
 *               grade: { type: string }
 *               curriculum: { type: string }
 *               subject: { type: string }
 *     responses:
 *       200:
 *         description: Successful response
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 session: { type: object }
 *                 message: { type: string }
 */
pvpRouter.post('/challenges/respond', async (req, res) => {
    try {
        const { challengeId, accept, grade, curriculum, board, subject, userId } = req.body || {};
        if (!challengeId) {
            return res.status(400).json({ success: false, error: 'challengeId is required' });
        }
        const studentCtx = await resolveStudentAcademicContext({
            userId: userId ? String(userId) : undefined,
            grade,
            board: board || curriculum,
        });
        const resolvedSubject = subject || (await getChallengeSubject(String(challengeId))) || 'Mathematics';
        let questions = [];
        if (accept !== false) {
            questions = await getPvPQuestions(resolvedSubject, studentCtx.grade, studentCtx.board);
        }
        const result = await respondToPvPChallenge(challengeId, accept !== false, questions, resolvedSubject);
        res.json({
            success: result.success,
            session: result.session,
            message: accept !== false ? 'Challenge accepted! Duel session created.' : 'Challenge declined.',
        });
    }
    catch (err) {
        console.error('❌ [PvP Respond Challenge Error]:', err);
        res.status(500).json({ success: false, error: 'Failed to respond to duel challenge' });
    }
});
// 9b. CONSUME CHALLENGE (Mark as joined to prevent repeated auto-start loops)
/**
 * @swagger
 * /api/pvp/challenges/consume:
 *   post:
 *     summary: Consume challenge
 *     tags: [Pvp]
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               challengeId: { type: string }
 *               sessionId: { type: string }
 *     responses:
 *       200:
 *         description: Successful response
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 */
pvpRouter.post('/challenges/consume', async (req, res) => {
    try {
        const { challengeId, sessionId } = req.body || {};
        if (challengeId) {
            await consumePvPChallenge(challengeId, sessionId);
        }
        res.json({ success: true });
    }
    catch (_) {
        res.json({ success: true });
    }
});
// 10. CREATE PRIVATE ROOM CODE
/**
 * @swagger
 * /api/pvp/room/create:
 *   post:
 *     summary: Create room
 *     tags: [Pvp]
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               userId: { type: string }
 *               playerName: { type: string }
 *               subject: { type: string }
 *               stakeCoins: { type: number }
 *               grade: { type: string }
 *               curriculum: { type: string }
 *     responses:
 *       200:
 *         description: Successful response
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 roomCode: { type: string }
 *                 room: { type: object }
 */
pvpRouter.post(['/room/create', '/rooms/create'], async (req, res) => {
    try {
        const { userId, playerName, subject, stakeCoins, grade, curriculum, board, classId } = req.body || {};
        const uId = String(userId || 'player-1');
        const studentCtx = await resolveStudentAcademicContext({
            userId: uId,
            classId,
            grade,
            board: board || curriculum,
        });
        const questions = await getPvPQuestions(subject || 'Mathematics', studentCtx.grade, studentCtx.board);
        const result = await createPvPRoom({
            userId: uId,
            playerName: playerName ? String(playerName) : undefined,
            subject: String(subject || 'Mathematics'),
            stakeCoins: Number(stakeCoins) || 50,
            grade: studentCtx.grade,
            curriculum: studentCtx.board,
            questions,
        });
        res.json({
            success: true,
            roomCode: result.roomCode,
            room: result.room,
        });
    }
    catch (err) {
        console.error('❌ [PvP Create Room Error]:', err);
        res.status(500).json({ success: false, error: err.message || 'Failed to create room' });
    }
});
// 11. JOIN PRIVATE ROOM CODE
/**
 * @swagger
 * /api/pvp/room/join:
 *   post:
 *     summary: Join room
 *     tags: [Pvp]
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               roomCode: { type: string }
 *               userId: { type: string }
 *               playerName: { type: string }
 *     responses:
 *       200:
 *         description: Successful response
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 session: { type: object }
 */
pvpRouter.post(['/room/join', '/rooms/join'], async (req, res) => {
    try {
        const { roomCode, userId, playerName, grade, curriculum, board, classId } = req.body || {};
        if (!roomCode) {
            return res.status(400).json({ success: false, error: 'Room code is required' });
        }
        const uId = String(userId || 'player-2');
        const studentCtx = await resolveStudentAcademicContext({
            userId: uId,
            classId,
            grade,
            board: board || curriculum,
        });
        const result = await joinPvPRoom({
            roomCode: String(roomCode),
            userId: uId,
            playerName: playerName ? String(playerName) : undefined,
            grade: studentCtx.grade,
        });
        if (!result.success) {
            return res.status(400).json({ success: false, error: result.error || 'Failed to join room' });
        }
        res.json({
            success: true,
            session: result.session,
        });
    }
    catch (err) {
        console.error('❌ [PvP Join Room Error]:', err);
        res.status(500).json({ success: false, error: err.message || 'Failed to join room' });
    }
});
// 12. GET PRIVATE ROOM STATUS
/**
 * @swagger
 * /api/pvp/room/status/{roomCode}:
 *   get:
 *     summary: Get room status
 *     tags: [Pvp]
 *     parameters:
 *       - in: path
 *         name: roomCode
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Successful response
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 */
pvpRouter.get(['/room/status/:roomCode', '/rooms/status/:roomCode', '/rooms/:roomCode', '/room/:roomCode'], async (req, res) => {
    try {
        const roomCode = String(req.params.roomCode);
        const forUserId = req.query.userId || req.query.user_id || undefined;
        const result = getPvPRoomStatus(roomCode, forUserId);
        res.json(result);
    }
    catch (err) {
        console.error('❌ [PvP Room Status Error]:', err);
        res.status(500).json({ success: false, error: 'Failed to get room status' });
    }
});
// 13. CANCEL PRIVATE ROOM
/**
 * @swagger
 * /api/pvp/room/cancel:
 *   post:
 *     summary: Cancel room
 *     tags: [Pvp]
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               roomCode: { type: string }
 *               userId: { type: string }
 *     responses:
 *       200:
 *         description: Successful response
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 */
pvpRouter.post(['/room/cancel', '/rooms/cancel'], async (req, res) => {
    try {
        const { roomCode, userId } = req.body || {};
        if (roomCode) {
            cancelPvPRoom(String(roomCode), userId ? String(userId) : undefined);
        }
        res.json({ success: true });
    }
    catch (err) {
        console.error('❌ [PvP Cancel Room Error]:', err);
        res.status(500).json({ success: false, error: 'Failed to cancel room' });
    }
});
// ============================================================================
// 5-PLAYER BATTLE ROYALE MAP MODE ENDPOINTS (/api/pvp/royale/*)
// ============================================================================
pvpRouter.post('/royale/room/create', async (req, res) => {
    try {
        const { userId, playerName, subject, durationSec, grade, curriculum, board, classId } = req.body || {};
        const uId = String(userId || `explorer-${Date.now()}`);
        const studentCtx = await resolveStudentAcademicContext({
            userId: uId,
            classId,
            grade,
            board: board || curriculum,
        });
        const match = await createRoyaleRoom({
            userId: uId,
            playerName: String(playerName || 'Explorer'),
            subject: subject ? String(subject) : 'Omni-Duel',
            durationSec: Number(durationSec) || 180,
            grade: studentCtx.grade,
            curriculum: studentCtx.board,
        });
        warmupRoyaleQuestionPool(match.id, getPvPQuestions);
        res.json({ success: true, match });
    }
    catch (err) {
        res.status(400).json({ success: false, error: err.message || 'Failed to create royale room' });
    }
});
pvpRouter.post('/royale/room/join', async (req, res) => {
    try {
        const { roomCode, userId, playerName, grade, curriculum, board, classId } = req.body || {};
        if (!roomCode) {
            return res.status(400).json({ success: false, error: 'Room code is required' });
        }
        const uId = String(userId || `explorer-${Date.now()}`);
        const studentCtx = await resolveStudentAcademicContext({
            userId: uId,
            classId,
            grade,
            board: board || curriculum,
        });
        const match = await joinRoyaleRoom({
            roomCode: String(roomCode),
            userId: uId,
            playerName: String(playerName || 'Explorer'),
            grade: studentCtx.grade,
        });
        res.json({ success: true, match });
    }
    catch (err) {
        res.status(400).json({ success: false, error: err.message || 'Failed to join royale room' });
    }
});
pvpRouter.post('/royale/quick-join', async (req, res) => {
    try {
        const { userId, playerName, subject, durationSec, grade, curriculum, board, classId } = req.body || {};
        const uId = String(userId || `explorer-${Date.now()}`);
        const studentCtx = await resolveStudentAcademicContext({
            userId: uId,
            classId,
            grade,
            board: board || curriculum,
        });
        const match = await quickJoinRoyale({
            userId: uId,
            playerName: String(playerName || 'Explorer'),
            subject: subject ? String(subject) : 'Omni-Duel',
            durationSec: Number(durationSec) || 180,
            grade: studentCtx.grade,
            curriculum: studentCtx.board,
        });
        warmupRoyaleQuestionPool(match.id, getPvPQuestions);
        res.json({ success: true, match });
    }
    catch (err) {
        res.status(400).json({ success: false, error: err.message || 'Failed to quick-join royale' });
    }
});
pvpRouter.post('/royale/:matchId/start', async (req, res) => {
    try {
        const matchId = String(req.params.matchId);
        const { userId, fillWithBots } = req.body || {};
        const match = await startRoyaleMatch({
            matchId,
            userId: userId ? String(userId) : undefined,
            fillWithBots: fillWithBots !== false,
        });
        warmupRoyaleQuestionPool(match.id, getPvPQuestions);
        res.json({ success: true, match });
    }
    catch (err) {
        res.status(400).json({ success: false, error: err.message || 'Failed to start royale match' });
    }
});
pvpRouter.get('/royale/:matchId/state', async (req, res) => {
    try {
        const matchId = String(req.params.matchId);
        const userId = req.query.userId || undefined;
        const match = await getRoyaleState(matchId, userId, getPvPQuestions);
        if (!match) {
            return res.status(404).json({ success: false, error: 'Royale match not found' });
        }
        res.json({ success: true, match });
    }
    catch (err) {
        res.status(500).json({ success: false, error: err.message || 'Failed to get royale state' });
    }
});
pvpRouter.post('/royale/:matchId/sync', async (req, res) => {
    try {
        const matchId = String(req.params.matchId);
        const { userId, x, y, vx, vy } = req.body || {};
        if (!userId) {
            return res.status(400).json({ success: false, error: 'userId is required' });
        }
        const match = await syncRoyalePlayer({
            matchId,
            userId: String(userId),
            x: typeof x === 'number' ? x : undefined,
            y: typeof y === 'number' ? y : undefined,
            vx: typeof vx === 'number' ? vx : undefined,
            vy: typeof vy === 'number' ? vy : undefined,
        }, getPvPQuestions);
        res.json({ success: true, match });
    }
    catch (err) {
        res.status(400).json({ success: false, error: err.message || 'Failed to sync royale player' });
    }
});
pvpRouter.post('/royale/:matchId/collect', async (req, res) => {
    try {
        const matchId = String(req.params.matchId);
        const { userId, lootId } = req.body || {};
        if (!userId || !lootId) {
            return res.status(400).json({ success: false, error: 'userId and lootId are required' });
        }
        const result = await collectRoyaleLoot({
            matchId,
            userId: String(userId),
            lootId: String(lootId),
        });
        res.json({ success: true, ...result });
    }
    catch (err) {
        res.status(400).json({ success: false, error: err.message || 'Failed to collect loot' });
    }
});
pvpRouter.post('/royale/:matchId/duel/:duelId/round', async (req, res) => {
    try {
        const matchId = String(req.params.matchId);
        const duelId = String(req.params.duelId);
        const { userId, roundIndex, selectedIndex, timeTakenMs } = req.body || {};
        if (!userId || roundIndex === undefined || selectedIndex === undefined) {
            return res.status(400).json({ success: false, error: 'Missing duel round fields' });
        }
        const result = await submitRoyaleDuelRound({
            matchId,
            duelId,
            userId: String(userId),
            roundIndex: Number(roundIndex),
            selectedIndex: Number(selectedIndex),
            timeTakenMs: Number(timeTakenMs) || 3500,
        });
        res.json({ success: true, ...result });
    }
    catch (err) {
        res.status(400).json({ success: false, error: err.message || 'Failed to submit duel round' });
    }
});
pvpRouter.get('/royale/:matchId/duel/:duelId', async (req, res) => {
    try {
        const matchId = String(req.params.matchId);
        const duelId = String(req.params.duelId);
        const userId = req.query.userId || undefined;
        const result = await getRoyaleDuelState(matchId, duelId, userId, getPvPQuestions);
        if (!result) {
            return res.status(404).json({ success: false, error: 'Royale duel not found' });
        }
        res.json({ success: true, ...result });
    }
    catch (err) {
        res.status(500).json({ success: false, error: err.message || 'Failed to get duel state' });
    }
});
pvpRouter.post('/royale/:matchId/leave', async (req, res) => {
    try {
        const matchId = String(req.params.matchId);
        const userId = req.body?.userId ? String(req.body.userId) : undefined;
        const match = await leaveRoyaleMatch(matchId, userId);
        res.json({ success: true, match });
    }
    catch (err) {
        res.status(400).json({ success: false, error: err.message || 'Failed to leave royale match' });
    }
});
pvpRouter.post('/royale/:matchId/finish', async (req, res) => {
    try {
        const matchId = String(req.params.matchId);
        const userId = req.body?.userId ? String(req.body.userId) : undefined;
        const match = await finishRoyaleMatch(matchId, userId);
        res.json({ success: true, match });
    }
    catch (err) {
        res.status(400).json({ success: false, error: err.message || 'Failed to finish royale match' });
    }
});
