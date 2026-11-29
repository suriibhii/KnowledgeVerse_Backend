import { Router } from 'express';
import { z } from 'zod';
import { DAILY_QUEST_DEFINITIONS, getDailyQuestsSnapshot, recordDailyQuestProgress, claimDailyQuestReward, syncDailyQuestsState, } from '../db/operations.js';
export const dailyQuestsRouter = Router();
const progressBodySchema = z.object({
    userId: z.string().trim().min(1).optional(),
    user_id: z.string().trim().min(1).optional(),
    eventType: z.enum(['lesson', 'challenge', 'pvp_duel', 'custom']).optional(),
    event_type: z.enum(['lesson', 'challenge', 'pvp_duel', 'custom']).optional(),
    subject: z.string().optional(),
    questId: z.string().trim().min(1).optional(),
    quest_id: z.string().trim().min(1).optional(),
    amount: z.coerce.number().int().min(1).max(20).optional(),
    questIncrements: z.record(z.coerce.number().int().min(1).max(20)).optional(),
    quest_increments: z.record(z.coerce.number().int().min(1).max(20)).optional(),
    eventId: z.string().trim().max(160).optional(),
    event_id: z.string().trim().max(160).optional(),
    dateKey: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    date_key: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    tzOffsetMinutes: z.coerce.number().int().min(-840).max(840).optional(),
    tz_offset_minutes: z.coerce.number().int().min(-840).max(840).optional(),
});
const claimBodySchema = z.object({
    userId: z.string().trim().min(1).optional(),
    user_id: z.string().trim().min(1).optional(),
    questId: z.string().trim().min(1).optional(),
    quest_id: z.string().trim().min(1).optional(),
    dateKey: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    date_key: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    tzOffsetMinutes: z.coerce.number().int().min(-840).max(840).optional(),
    tz_offset_minutes: z.coerce.number().int().min(-840).max(840).optional(),
});
const syncBodySchema = z.object({
    userId: z.string().trim().min(1).optional(),
    user_id: z.string().trim().min(1).optional(),
    resetDateKey: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    reset_date_key: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    dateKey: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    tzOffsetMinutes: z.coerce.number().int().min(-840).max(840).optional(),
    tz_offset_minutes: z.coerce.number().int().min(-840).max(840).optional(),
    progress: z.record(z.coerce.number().int().min(0).max(100)).optional(),
    claimed: z.array(z.string()).optional(),
});
function parseQueryInt(value) {
    if (typeof value !== 'string' || !value.trim())
        return undefined;
    const parsed = Number.parseInt(value, 10);
    return Number.isFinite(parsed) ? parsed : undefined;
}
/**
 * @swagger
 * /api/daily-quests/definitions:
 *   get:
 *     summary: Get canonical daily quest definitions
 *     tags: [Daily Quests]
 *     responses:
 *       200:
 *         description: List of daily quest blueprints
 */
dailyQuestsRouter.get('/definitions', (_req, res) => {
    res.json({
        success: true,
        definitions: DAILY_QUEST_DEFINITIONS,
    });
});
/**
 * @swagger
 * /api/daily-quests:
 *   get:
 *     summary: Fetch a player's daily quest progress and reset timer
 *     tags: [Daily Quests]
 *     parameters:
 *       - in: query
 *         name: userId
 *         required: false
 *         schema:
 *           type: string
 *       - in: query
 *         name: dateKey
 *         required: false
 *         schema:
 *           type: string
 *       - in: query
 *         name: tzOffsetMinutes
 *         required: false
 *         schema:
 *           type: integer
 *     responses:
 *       200:
 *         description: Player's current daily quest snapshot
 */
dailyQuestsRouter.get('/', async (req, res) => {
    try {
        const rawUserId = req.query.userId ||
            req.query.user_id ||
            'demo-user-123';
        const dateKey = req.query.dateKey ||
            req.query.date_key;
        const tzOffsetMinutes = parseQueryInt(req.query.tzOffsetMinutes) ??
            parseQueryInt(req.query.tz_offset_minutes);
        const snapshot = await getDailyQuestsSnapshot(rawUserId, {
            dateKey,
            tzOffsetMinutes,
        });
        res.json({
            success: true,
            ...snapshot,
        });
    }
    catch (err) {
        console.error('❌ [DailyQuests GET Error]:', err);
        res.status(500).json({
            success: false,
            error: err?.message || 'Failed to load daily quests',
        });
    }
});
/**
 * @swagger
 * /api/daily-quests/progress:
 *   post:
 *     summary: Increment daily quest progress from a completed activity
 *     tags: [Daily Quests]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               userId:
 *                 type: string
 *               eventType:
 *                 type: string
 *                 enum: [lesson, challenge, pvp_duel, custom]
 *               subject:
 *                 type: string
 *               questId:
 *                 type: string
 *               amount:
 *                 type: integer
 *               eventId:
 *                 type: string
 *     responses:
 *       200:
 *         description: Updated daily quest snapshot
 *       400:
 *         description: Validation error
 */
dailyQuestsRouter.post('/progress', async (req, res) => {
    try {
        const parsed = progressBodySchema.safeParse(req.body || {});
        if (!parsed.success) {
            return res.status(400).json({
                success: false,
                error: 'Invalid daily quest progress payload',
                details: parsed.error.flatten(),
            });
        }
        const body = parsed.data;
        const userId = body.userId || body.user_id || 'demo-user-123';
        const eventType = body.eventType || body.event_type;
        const questId = body.questId || body.quest_id;
        const questIncrements = body.questIncrements || body.quest_increments;
        if (!eventType && !questId && !questIncrements) {
            return res.status(400).json({
                success: false,
                error: 'One of eventType, questId, or questIncrements is required',
            });
        }
        const result = await recordDailyQuestProgress({
            userId,
            eventType,
            subject: body.subject,
            questId,
            amount: body.amount,
            questIncrements,
            eventId: body.eventId || body.event_id,
            dateKey: body.dateKey || body.date_key,
            tzOffsetMinutes: body.tzOffsetMinutes ?? body.tz_offset_minutes,
        });
        res.json({
            success: true,
            incremented: result.incremented,
            deduplicated: result.deduplicated,
            ...result.snapshot,
        });
    }
    catch (err) {
        console.error('❌ [DailyQuests Progress Error]:', err);
        res.status(500).json({
            success: false,
            error: err?.message || 'Failed to record daily quest progress',
        });
    }
});
/**
 * @swagger
 * /api/daily-quests/claim:
 *   post:
 *     summary: Claim reward for a completed daily quest (duplicate-protected)
 *     tags: [Daily Quests]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [questId]
 *             properties:
 *               userId:
 *                 type: string
 *               questId:
 *                 type: string
 *     responses:
 *       200:
 *         description: Reward granted successfully
 *       400:
 *         description: Quest not completed or invalid request
 *       409:
 *         description: Reward already claimed today
 */
dailyQuestsRouter.post('/claim', async (req, res) => {
    try {
        const parsed = claimBodySchema.safeParse(req.body || {});
        if (!parsed.success) {
            return res.status(400).json({
                success: false,
                claimed: false,
                error: 'Invalid daily quest claim payload',
                details: parsed.error.flatten(),
            });
        }
        const body = parsed.data;
        const questId = body.questId || body.quest_id;
        if (!questId) {
            return res.status(400).json({
                success: false,
                claimed: false,
                error: 'questId is required',
            });
        }
        const result = await claimDailyQuestReward({
            userId: body.userId || body.user_id || 'demo-user-123',
            questId,
            dateKey: body.dateKey || body.date_key,
            tzOffsetMinutes: body.tzOffsetMinutes ?? body.tz_offset_minutes,
        });
        if (result.invalidQuest || result.notCompleted) {
            return res.status(400).json({
                success: false,
                claimed: false,
                error: result.error,
                snapshot: result.snapshot,
            });
        }
        if (result.alreadyClaimed) {
            return res.status(409).json({
                success: false,
                claimed: false,
                alreadyClaimed: true,
                error: result.error,
                snapshot: result.snapshot,
            });
        }
        res.json({
            success: true,
            claimed: true,
            xpAwarded: result.xpAwarded,
            coinsAwarded: result.coinsAwarded,
            xp_awarded: result.xpAwarded,
            coins_awarded: result.coinsAwarded,
            questTitle: result.questTitle,
            quest_title: result.questTitle,
            oldLevel: result.oldLevel,
            newLevel: result.newLevel,
            leveledUp: result.leveledUp,
            profile: result.profile,
            snapshot: result.snapshot,
        });
    }
    catch (err) {
        console.error('❌ [DailyQuests Claim Error]:', err);
        res.status(500).json({
            success: false,
            claimed: false,
            error: err?.message || 'Failed to claim daily quest reward',
        });
    }
});
/**
 * @swagger
 * /api/daily-quests/sync:
 *   post:
 *     summary: Merge client offline daily quest state with backend store
 *     tags: [Daily Quests]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               userId:
 *                 type: string
 *               resetDateKey:
 *                 type: string
 *               progress:
 *                 type: object
 *               claimed:
 *                 type: array
 *                 items:
 *                   type: string
 *     responses:
 *       200:
 *         description: Reconciled canonical daily quest snapshot
 */
dailyQuestsRouter.post('/sync', async (req, res) => {
    try {
        const parsed = syncBodySchema.safeParse(req.body || {});
        if (!parsed.success) {
            return res.status(400).json({
                success: false,
                error: 'Invalid daily quest sync payload',
                details: parsed.error.flatten(),
            });
        }
        const body = parsed.data;
        const snapshot = await syncDailyQuestsState({
            userId: body.userId || body.user_id || 'demo-user-123',
            resetDateKey: body.resetDateKey || body.reset_date_key || body.dateKey,
            tzOffsetMinutes: body.tzOffsetMinutes ?? body.tz_offset_minutes,
            progress: body.progress,
            claimed: body.claimed,
        });
        res.json({
            success: true,
            ...snapshot,
        });
    }
    catch (err) {
        console.error('❌ [DailyQuests Sync Error]:', err);
        res.status(500).json({
            success: false,
            error: err?.message || 'Failed to sync daily quests',
        });
    }
});
/**
 * @swagger
 * /api/daily-quests/{userId}:
 *   get:
 *     summary: Fetch a player's daily quest snapshot by path userId
 *     tags: [Daily Quests]
 *     parameters:
 *       - in: path
 *         name: userId
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Player's daily quest snapshot
 */
dailyQuestsRouter.get('/:userId', async (req, res) => {
    try {
        const userId = String(req.params.userId || '').trim();
        if (!userId) {
            return res.status(400).json({ success: false, error: 'Invalid user ID' });
        }
        const dateKey = req.query.dateKey ||
            req.query.date_key;
        const tzOffsetMinutes = parseQueryInt(req.query.tzOffsetMinutes) ??
            parseQueryInt(req.query.tz_offset_minutes);
        const snapshot = await getDailyQuestsSnapshot(userId, {
            dateKey,
            tzOffsetMinutes,
        });
        res.json({
            success: true,
            ...snapshot,
        });
    }
    catch (err) {
        console.error('❌ [DailyQuests Path GET Error]:', err);
        res.status(500).json({
            success: false,
            error: err?.message || 'Failed to load daily quests',
        });
    }
});
