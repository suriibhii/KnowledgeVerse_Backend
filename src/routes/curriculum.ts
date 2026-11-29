import { Router, Request, Response } from 'express';
import { getIslands } from '../db/operations/curriculum.js';
import { getStudentCurriculumForContext, resolveStudentAcademicContext } from '../services/student_curriculum.js';

export const curriculumRouter = Router();

/**
 * @swagger
 * /api/subjects:
 *   get:
 *     summary: Fetch subjects dynamically from database
 *     tags: [Curriculum]
 *     parameters:
 *       - in: query
 *         name: classId
 *         schema:
 *           type: string
 *           format: uuid
 *         description: Specific class UUID
 *       - in: query
 *         name: grade
 *         schema:
 *           type: string
 *         example: "Class 10"
 *       - in: query
 *         name: board
 *         schema:
 *           type: string
 *         example: "CBSE"
 */
curriculumRouter.get('/subjects', async (req: Request, res: Response) => {
  try {
    const { userId, user_id, classId, class_id, grade, board, curriculum } = req.query;
    const context = await resolveStudentAcademicContext({
      userId: (userId || user_id) as string | undefined,
      classId: (classId || class_id) as string | undefined,
      grade: grade as string | undefined,
      board: (board || curriculum) as string | undefined,
    });
    const resolved = await getStudentCurriculumForContext(context);
    res.json({
      success: true,
      student: resolved.student,
      subjects: resolved.subjects.map((s) => ({
        id: s.id,
        name: s.name,
        description: s.description,
        classId: context.classId,
        class_id: context.classId,
        topicCount: s.topics.length,
      })),
    });
  } catch (err: any) {
    console.error('❌ [Curriculum Subjects Error]:', err);
    res.status(500).json({ success: false, error: 'Failed to fetch subjects', details: err?.message || err });
  }
});

/**
 * @swagger
 * /api/topics:
 *   get:
 *     summary: Fetch curriculum topics dynamically for student's class & board
 *     tags: [Curriculum]
 */
curriculumRouter.get('/topics', async (req: Request, res: Response) => {
  try {
    const { userId, user_id, classId, class_id, subjectName, subject, grade, board, curriculum } = req.query;
    const context = await resolveStudentAcademicContext({
      userId: (userId || user_id) as string | undefined,
      classId: (classId || class_id) as string | undefined,
      grade: grade as string | undefined,
      board: (board || curriculum) as string | undefined,
    });
    const resolved = await getStudentCurriculumForContext(
      context,
      (subjectName || subject) as string | undefined
    );
    res.json({
      success: true,
      student: resolved.student,
      topics: resolved.topics,
    });
  } catch (err: any) {
    console.error('❌ [Curriculum Topics Error]:', err);
    res.status(500).json({ success: false, error: 'Failed to fetch topics', details: err?.message || err });
  }
});

/**
 * @swagger
 * /api/subtopics:
 *   get:
 *     summary: Fetch subtopics dynamically from resolved curriculum
 *     tags: [Curriculum]
 */
curriculumRouter.get('/subtopics', async (req: Request, res: Response) => {
  try {
    const { userId, user_id, classId, class_id, topicId, grade, board, curriculum } = req.query;
    const context = await resolveStudentAcademicContext({
      userId: (userId || user_id) as string | undefined,
      classId: (classId || class_id) as string | undefined,
      grade: grade as string | undefined,
      board: (board || curriculum) as string | undefined,
    });
    const resolved = await getStudentCurriculumForContext(context);
    const matchedTopic = topicId ? resolved.topics.find((t) => t.id === String(topicId)) : undefined;
    const subtopics = matchedTopic
      ? matchedTopic.subtopics
      : resolved.topics.flatMap((t) => t.subtopics);
    res.json({ success: true, student: resolved.student, subtopics });
  } catch (err: any) {
    console.error('❌ [Curriculum Subtopics Error]:', err);
    res.status(500).json({ success: false, error: 'Failed to fetch subtopics', details: err?.message || err });
  }
});

/**
 * @swagger
 * /api/islands:
 *   get:
 *     summary: Fetch archipelago islands metadata dynamically
 *     tags: [Islands]
 *     parameters:
 *       - in: query
 *         name: userId
 *         schema:
 *           type: string
 */
curriculumRouter.get('/islands', async (req: Request, res: Response) => {
  try {
    const { userId } = req.query;
    const islands = await getIslands(userId as string | undefined);
    res.json({ success: true, islands });
  } catch (err: any) {
    console.error('❌ [Islands Error]:', err);
    res.status(500).json({ success: false, error: 'Failed to fetch islands', details: err?.message || err });
  }
});
