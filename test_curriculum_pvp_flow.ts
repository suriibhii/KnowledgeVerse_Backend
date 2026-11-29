import assert from 'node:assert/strict';
import http from 'node:http';
import { app } from './src/server.js';
import { saveProfile } from './src/db/operations/user.js';
import { resolveStudentAcademicContext, getStudentCurriculumForContext } from './src/services/student_curriculum.js';
import { setGroqClientForTest } from './src/services/groq.js';

async function requestJson(baseUrl: string, method: string, path: string, body?: any) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  return { status: res.status, data };
}

async function run() {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    console.log('1. Registering/saving student profiles across different classes & boards...');
    const pA = await saveProfile({ name: 'Student_A_C8', grade: 'Class 8', curriculum: 'ICSE', password: 'pass' });
    const pB = await saveProfile({ name: 'Student_B_C9', grade: 'Class 9', curriculum: 'CBSE', password: 'pass' });
    const pC = await saveProfile({ name: 'Student_C_C10', grade: 'Class 10', curriculum: 'WBBSE', password: 'pass' });
    const pD = await saveProfile({ name: 'Student_D_C8', grade: 'Class 8', curriculum: 'CBSE', password: 'pass' });
    const pE = await saveProfile({ name: 'Student_E_C7', grade: 'Class 7', curriculum: 'CBSE', password: 'pass' });
    const pF = await saveProfile({ name: 'Student_F_C7', grade: 'Class 7', curriculum: 'ICSE', password: 'pass' });

    // Step 1 & 2: Check class and board from student ID alone
    const ctxA = await resolveStudentAcademicContext({ userId: pA.id });
    assert.equal(ctxA.grade, 'Class 8');
    assert.equal(ctxA.board, 'ICSE');

    const ctxC = await resolveStudentAcademicContext({ userId: pC.id });
    assert.equal(ctxC.grade, 'Class 10');
    assert.equal(ctxC.board, 'WBBSE');

    // Step 3: Check subjects & topics calculated for each student's class & board
    const curE = await getStudentCurriculumForContext(await resolveStudentAcademicContext({ userId: pE.id }), 'Mathematics');
    const curC = await getStudentCurriculumForContext(ctxC, 'Mathematics');
    assert.ok(curE.topics.length > 0, 'Class 7 should have Mathematics topics');
    assert.ok(curC.topics.length > 0, 'Class 10 should have Mathematics topics');
    assert.notEqual(
      curE.topics[0].name,
      curC.topics[0].name,
      'Class 7 and Class 10 Mathematics topics must differ'
    );

    const apiCur = await requestJson(baseUrl, 'GET', `/api/learning/student-curriculum?userId=${encodeURIComponent(pA.id)}`);
    assert.equal(apiCur.status, 200);
    assert.equal(apiCur.data.student.grade, 'Class 8');
    assert.equal(apiCur.data.student.board, 'ICSE');
    assert.ok(Array.isArray(apiCur.data.subjects) && apiCur.data.subjects.length >= 5);
    console.log('   ✅ Steps 1-3 verified: Class -> Board -> Subjects & Topics resolved cleanly');

    // Step 4: Castle Quiz Content endpoint resolves class & board from user_id
    const quizRes = await requestJson(baseUrl, 'POST', '/api/learning/content', {
      user_id: pA.id,
      building_id: 'math_sanctum',
      building_name: 'Linear Equations & Algebraic Identities',
      subject: 'Mathematics',
    });
    assert.equal(quizRes.status, 200);
    assert.equal(quizRes.data.student_context.grade, 'Class 8');
    assert.equal(quizRes.data.student_context.board, 'ICSE');
    assert.ok(Array.isArray(quizRes.data.questions) && quizRes.data.questions.length >= 4);
    console.log(`   ✅ Step 4 verified: Castle quiz returned ${quizRes.data.questions.length} MCQs (source: ${quizRes.data.source})`);

    // Step 5: Multiplayer Battle Royale automatic class isolation
    // A (Class 8), B (Class 9), C (Class 10), D (Class 8)
    const rA = await requestJson(baseUrl, 'POST', '/api/pvp/royale/quick-join', {
      userId: pA.id,
      playerName: pA.name,
      subject: 'Mathematics',
    });
    const rB = await requestJson(baseUrl, 'POST', '/api/pvp/royale/quick-join', {
      userId: pB.id,
      playerName: pB.name,
      subject: 'Mathematics',
    });
    const rC = await requestJson(baseUrl, 'POST', '/api/pvp/royale/quick-join', {
      userId: pC.id,
      playerName: pC.name,
      subject: 'Mathematics',
    });
    const rD = await requestJson(baseUrl, 'POST', '/api/pvp/royale/quick-join', {
      userId: pD.id,
      playerName: pD.name,
      subject: 'Physics',
    });

    const idA = rA.data.match.id;
    const idB = rB.data.match.id;
    const idC = rC.data.match.id;
    const idD = rD.data.match.id;

    assert.notEqual(idA, idB, 'Class 8 and Class 9 must be in different rooms');
    assert.notEqual(idA, idC, 'Class 8 and Class 10 must be in different rooms');
    assert.notEqual(idB, idC, 'Class 9 and Class 10 must be in different rooms');
    assert.equal(idD, idA, 'Class 8 player D MUST join Class 8 player A in Room 1!');
    assert.equal(rD.data.match.grade, 'Class 8');
    assert.equal(rD.data.match.players.length, 2);
    assert.equal(rB.data.match.players.length, 1);
    assert.equal(rC.data.match.players.length, 1);
    console.log('   ✅ Step 5a verified: Royale auto-rooms -> Room1=[A,D](Class 8), Room2=[B](Class 9), Room3=[C](Class 10)');

    // Step 5b: Private Royale room cross-class rejection
    const privC8 = await requestJson(baseUrl, 'POST', '/api/pvp/royale/room/create', {
      userId: pA.id,
      playerName: pA.name,
      subject: 'Mathematics',
    });
    const crossJoin = await requestJson(baseUrl, 'POST', '/api/pvp/royale/room/join', {
      roomCode: privC8.data.match.roomCode,
      userId: pB.id,
      playerName: pB.name,
    });
    assert.equal(crossJoin.status, 400, 'Class 9 must be blocked from joining Class 8 private room');

    // Step 5c & 6: 1v1 Matchmaking class isolation (Class 7 vs Class 10 must NOT pair; Class 7 vs Class 7 MUST pair)
    const mmC10 = await requestJson(baseUrl, 'POST', '/api/pvp/matchmake', {
      userId: pC.id,
      playerName: pC.name,
      subject: 'Mathematics',
      isRanked: true,
    });
    assert.equal(mmC10.data.waiting, true);

    const mmC7First = await requestJson(baseUrl, 'POST', '/api/pvp/matchmake', {
      userId: pE.id,
      playerName: pE.name,
      subject: 'Mathematics',
      isRanked: true,
    });
    assert.equal(mmC7First.data.waiting, true, 'Class 7 must NOT pair with waiting Class 10 player');

    const mmC7Second = await requestJson(baseUrl, 'POST', '/api/pvp/matchmake', {
      userId: pF.id,
      playerName: pF.name,
      subject: 'Mathematics',
      isRanked: true,
    });
    assert.equal(mmC7Second.data.waiting, false);
    assert.equal(mmC7Second.data.matchedWithAI, false);
    assert.equal(mmC7Second.data.session.grade, 'Class 7');
    assert.ok(mmC7Second.data.session.combatants[pE.id], 'Class 7 F should pair with Class 7 E');
    assert.ok(mmC7Second.data.session.combatants[pF.id], 'Class 7 F should be in the session');
    assert.ok(mmC7Second.data.session.questions.length === 5);
    console.log('   ✅ Step 5b & 6 verified: 1v1 matchmaking & room joins strictly isolated by Class');

    // Step 7: Verify Groq Free-Tier Model Cascade (429 fallback), <think> stripping, Batch Pooling & Grade Calibration
    let groqCalls = 0;
    const seenModels: string[] = [];
    setGroqClientForTest({
      chat: {
        completions: {
          create: async ({ model, messages }: any) => {
            groqCalls++;
            seenModels.push(model);
            if (model === 'qwen/qwen3.8-27b') {
              const err: any = new Error('429 rate limit exceeded');
              err.status = 429;
              throw err;
            }
            const userMsg = String(messages?.[1]?.content || '');
            const sysMsg = String(messages?.[0]?.content || '');
            const isClass7 = sysMsg.includes('Class 7') || userMsg.includes('Class 7');
            const qs = Array.from({ length: 10 }, (_, idx) => ({
              id: idx + 1,
              question: `[${isClass7 ? 'Class 7' : 'Class 8'} Groq Q${idx + 1}] Solve sample problem #${idx + 1}?`,
              options: [`Ans_${idx + 1}`, `WrongA_${idx + 1}`, `WrongB_${idx + 1}`, `WrongC_${idx + 1}`],
              correct_index: 0,
              correct_answer_text: `Ans_${idx + 1}`,
              explanation: `Because Ans_${idx + 1} satisfies the rule.`,
            }));
            return {
              choices: [
                {
                  message: {
                    content: `<think>Verifying grade level</think>\n\`\`\`json\n${JSON.stringify({
                      explanation: 'Groq-generated class & board overview.',
                      questions: qs,
                    })}\n\`\`\``,
                  },
                },
              ],
            };
          },
        },
      },
    });

    const groqQuiz1 = await requestJson(baseUrl, 'POST', '/api/learning/content', {
      user_id: pA.id,
      building_id: 'math_sanctum',
      subject: 'Mathematics',
      limit: 4,
    });
    assert.equal(groqQuiz1.status, 200);
    assert.equal(groqQuiz1.data.source, 'groq-openai/gpt-oss-120b', 'Should fail over from 429 qwen to openai/gpt-oss-120b');
    assert.equal(groqQuiz1.data.questions.length, 4);
    assert.ok(groqQuiz1.data.questions[0].question.includes('Class 8 Groq'));
    for (const q of groqQuiz1.data.questions) {
      assert.equal(q.options[q.correct_index], q.correct_answer_text, 'Shuffled correct_index must match correct_answer_text');
    }

    // Second quiz call by same user draws unseen 4 questions from the 10-question Groq pool with 0 extra API calls!
    const callsBeforePoolHit = groqCalls;
    const groqQuiz2 = await requestJson(baseUrl, 'POST', '/api/learning/content', {
      user_id: pA.id,
      building_id: 'math_sanctum',
      subject: 'Mathematics',
      limit: 4,
    });
    assert.equal(groqCalls, callsBeforePoolHit, 'Second call should reuse Groq batch pool (0 extra API calls)');
    const stems1 = new Set(groqQuiz1.data.questions.map((q: any) => q.question));
    for (const q of groqQuiz2.data.questions) {
      assert.equal(stems1.has(q.question), false, 'Pool should serve non-repeating questions');
    }

    // Class 7 PvP match receives Class 7 Groq questions
    const pvpC7 = await requestJson(baseUrl, 'POST', '/api/pvp/matchmake', {
      userId: pE.id,
      playerName: pE.name,
      subject: 'Mathematics',
      isRanked: false,
    });
    assert.equal(pvpC7.status, 200);
    assert.equal(pvpC7.data.session.grade, 'Class 7');
    assert.ok(pvpC7.data.session.questions[0].question.includes('Class 7 Groq'));
    setGroqClientForTest(null);
    console.log('   ✅ Step 7 verified: Groq 429 model rotation, JSON extraction, batch pooling & grade calibration');

    console.log('\nALL BACKEND SCENARIO ASSERTIONS PASSED!');
  } finally {
    server.close();
  }
}

run().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
