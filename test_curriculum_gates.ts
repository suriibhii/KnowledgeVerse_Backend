import assert from 'node:assert/strict';
import {
  resolveStudentAcademicContext,
  getStudentCurriculumForContext,
} from './src/services/student_curriculum.js';

const GRADES = ['Class 5', 'Class 6', 'Class 7', 'Class 8', 'Class 9', 'Class 10', 'Class 11', 'Class 12'];
const BOARDS = ['CBSE', 'ICSE', 'BSEB', 'WBBSE', 'DBSE', 'CAIE'];
const SUBJECTS = ['Mathematics', 'Physics', 'Chemistry', 'Biology', 'Computer Science', 'History', 'English', 'Literature', 'Programming', 'Science'];

async function run() {
  // 1. Every Class x Board x Subject resolves >= 6 strictly unique topics
  for (const grade of GRADES) {
    for (const board of BOARDS) {
      const ctx = await resolveStudentAcademicContext({ grade, board });
      assert.equal(ctx.grade, grade, `Expected grade ${grade}, got ${ctx.grade}`);
      assert.equal(ctx.board, board, `Expected board ${board}, got ${ctx.board}`);

      for (const subject of SUBJECTS) {
        const curriculum = await getStudentCurriculumForContext(ctx, subject);
        assert.ok(
          curriculum.topics.length >= 6,
          `Expected >= 6 topics for ${board} ${grade} ${subject}, got ${curriculum.topics.length}`
        );

        const firstSix = curriculum.topics.slice(0, 6);
        const uniqueNames = new Set(firstSix.map((t) => t.name.trim().toLowerCase()));
        assert.equal(
          uniqueNames.size,
          6,
          `Duplicate topic detected in top 6 for ${board} ${grade} ${subject}: ${firstSix.map((t) => t.name).join(' | ')}`
        );

        const uniqueIds = new Set(firstSix.map((t) => t.id));
        assert.equal(uniqueIds.size, 6, `Duplicate IDs in ${board} ${grade} ${subject}`);
      }
    }
  }

  // 2. Class & Board differentiation checks
  const c10CbseMath = await getStudentCurriculumForContext(
    await resolveStudentAcademicContext({ grade: 'Class 10', board: 'CBSE' }),
    'Mathematics'
  );
  const c10IcseMath = await getStudentCurriculumForContext(
    await resolveStudentAcademicContext({ grade: 'Class 10', board: 'ICSE' }),
    'Mathematics'
  );
  const c9CbseMath = await getStudentCurriculumForContext(
    await resolveStudentAcademicContext({ grade: 'Class 9', board: 'CBSE' }),
    'Mathematics'
  );

  assert.notEqual(
    c10CbseMath.topics[0].name,
    c10IcseMath.topics[0].name,
    'ICSE Class 10 Math should reflect ICSE Commercial Math vs CBSE Real Numbers'
  );
  assert.notEqual(
    c9CbseMath.topics[0].name,
    c10CbseMath.topics[0].name,
    'Class 9 Math should have distinct chapters from Class 10 Math'
  );

  // 3. Literature & History normalize cleanly instead of falling back to Math
  const c10Lit = await getStudentCurriculumForContext(
    await resolveStudentAcademicContext({ grade: 'Class 10', board: 'CBSE' }),
    'Literature'
  );
  assert.equal(c10Lit.topics[0].subject, 'English', 'Literature must normalize to English');

  // 4. Explicit grade/board request overrides mismatched stale classId
  const overrideCtx = await resolveStudentAcademicContext({
    userId: 'demo-user-123',
    classId: '00000010-0001-0000-0000-000000000000', // Class 10 CBSE
    grade: 'Class 8',
    board: 'ICSE',
  });
  assert.equal(overrideCtx.grade, 'Class 8');
  assert.equal(overrideCtx.board, 'ICSE');

  console.log('ALL CURRICULUM GATES ASSERTIONS PASSED!');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
