import { Router } from 'express';
import { getProfile, getAllProfiles, saveProfile } from '../db/operations.js';
export const profileRouter = Router();
/**
 * @swagger
 * /api/profile/id/{userId}:
 *   get:
 *     summary: Get a user's profile
 *     description: Retrieve a user profile by user ID.
 *     parameters:
 *       - in: path
 *         name: userId
 *         required: true
 *         schema:
 *           type: string
 *         description: The user ID
 *     responses:
 *       200:
 *         description: Successful response
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 profile:
 *                   type: object
 *                   properties:
 *                     id:
 *                       type: string
 *                     name:
 *                       type: string
 *                     username:
 *                       type: string
 *                     level:
 *                       type: number
 *                     xp:
 *                       type: number
 */
profileRouter.get('/id/:userId', async (req, res) => {
    try {
        const { userId } = req.params;
        if (typeof userId !== 'string') {
            res.status(400).json({
                success: false,
                error: 'Invalid user ID',
            });
            return;
        }
        const profile = await getProfile(userId);
        res.json({ success: true, profile });
    }
    catch (err) {
        console.error('❌ [Profile Fetch Error]:', err);
        res.status(500).json({
            success: false,
            error: 'Failed to fetch user profile',
        });
    }
});
/**
 * @swagger
 * /api/profile/all:
 *   get:
 *     summary: Get all user profiles
 *     description: Retrieve all user profiles from the database.
 *     responses:
 *       200:
 *         description: Successful response
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 profiles:
 *                   type: array
 *                   items:
 *                     type: object
 */
profileRouter.get('/all', async (_req, res) => {
    try {
        const profiles = await getAllProfiles();
        res.json({ success: true, profiles });
    }
    catch (err) {
        console.error('❌ [Profiles Fetch Error]:', err);
        res.status(500).json({ success: false, error: 'Failed to fetch user profiles' });
    }
});
/**
 * @swagger
 * /api/profile:
 *   post:
 *     summary: Save or update a user profile
 *     description: Create a new profile or update an existing one.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               id:
 *                 type: string
 *               name:
 *                 type: string
 *               password:
 *                 type: string
 *     responses:
 *       200:
 *         description: Successful response
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 profile:
 *                   type: object
 */
profileRouter.post('/', async (req, res) => {
    try {
        const profileData = req.body || {};
        const updated = await saveProfile(profileData);
        const name = profileData.name || updated?.name || 'Explorer';
        const theme = profileData.world_theme || profileData.worldTheme || 'a mystical floating realm';
        const subjects = Array.isArray(profileData.subjects) && profileData.subjects.length > 0
            ? profileData.subjects.join(' and ')
            : 'Knowledge and Discovery';
        const narration = `${name} — the ancient owls have been waiting for your arrival. Tonight the grand lanterns are lit, and a seat in the Great Hall has been reserved for a true scholar of ${subjects}. Across the water lies ${theme}, and above it a citadel that is not yet complete, because it is yours to raise. Every lesson you master will lay another stone: grand libraries, alchemy laboratories, and towers with candles burning in every window. Your knowledge will forge your world. Step inside — your adventure begins now.`;
        res.json({
            success: true,
            profile: updated,
            narration: narration,
            audio_url: null,
            audio_available: false,
            source: 'backend',
            cache_key: `intro_${name.toLowerCase().replace(/\s/g, '')}_${Date.now()}`
        });
    }
    catch (err) {
        console.error('❌ [Profile Save Error]:', err);
        res.status(500).json({ success: false, error: 'Failed to save profile' });
    }
});
