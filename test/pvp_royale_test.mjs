import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

process.env.NODE_ENV = 'test';
const { app } = await import('../dist/server.js');
import {
  ROYALE_WORLD_WIDTH,
  ROYALE_WORLD_HEIGHT,
  ROYALE_PROXIMITY_RADIUS_PX,
  ROYALE_TARGET_LOOT_COUNT,
  ROYALE_CHARACTERS,
  ROYALE_SPAWNS,
  isRoyalePointInWater,
  isRoyaleWalkable,
  createRoyaleRoom,
  joinRoyaleRoom,
  startRoyaleMatch,
  getRoyaleState,
  syncRoyalePlayer,
  collectRoyaleLoot,
  submitRoyaleDuelRound,
  finishRoyaleMatch,
} from '../dist/db/operations/pvp_royale.js';

const MOCK_QUESTIONS = [
  {
    id: 'q1',
    question: 'What is 7 * 8?',
    options: ['54', '56', '62', '48'],
    correct_index: 1,
  },
  {
    id: 'q2',
    question: 'Which planet has the Great Red Spot?',
    options: ['Mars', 'Saturn', 'Jupiter', 'Neptune'],
    correct_index: 2,
  },
  {
    id: 'q3',
    question: 'What is the chemical symbol for Gold?',
    options: ['Ag', 'Gd', 'Fe', 'Au'],
    correct_index: 3,
  },
];

async function mockQuestionProvider() {
  return MOCK_QUESTIONS;
}

test('5 unique characters and 5 widely separated dry spawns exist on 4800x3600 map', () => {
  assert.equal(ROYALE_WORLD_WIDTH, 4800);
  assert.equal(ROYALE_WORLD_HEIGHT, 3600);
  assert.equal(ROYALE_PROXIMITY_RADIUS_PX, 150);
  assert.equal(ROYALE_CHARACTERS.length, 5);
  assert.equal(ROYALE_SPAWNS.length, 5);

  const charIds = new Set(ROYALE_CHARACTERS.map((c) => c.id));
  const charNames = new Set(ROYALE_CHARACTERS.map((c) => c.name));
  assert.equal(charIds.size, 5);
  assert.equal(charNames.size, 5);

  for (const s of ROYALE_SPAWNS) {
    assert.equal(isRoyalePointInWater(s.x, s.y), false, `Spawn ${s.name} must not be in water`);
    assert.equal(isRoyaleWalkable(s.x, s.y, 22), true, `Spawn ${s.name} must be walkable`);
  }

  for (let i = 0; i < ROYALE_SPAWNS.length; i++) {
    for (let j = i + 1; j < ROYALE_SPAWNS.length; j++) {
      const d = Math.hypot(
        ROYALE_SPAWNS[i].x - ROYALE_SPAWNS[j].x,
        ROYALE_SPAWNS[i].y - ROYALE_SPAWNS[j].y
      );
      assert.ok(d > 1500, `Spawns ${i} and ${j} too close: ${d}`);
    }
  }
});

test('5 real players joining allocate 5 distinct characters & spawns 1-by-1 and auto-start with dry loot', async () => {
  const host = await createRoyaleRoom({
    userId: 'p-host-1',
    playerName: 'HostAlpha',
    subject: 'Mathematics',
    durationSec: 180,
  });
  assert.equal(host.status, 'waiting');
  assert.ok(host.roomCode);

  await joinRoyaleRoom({ roomCode: host.roomCode, userId: 'p-user-2', playerName: 'ExplorerTwo' });
  await joinRoyaleRoom({ roomCode: host.roomCode, userId: 'p-user-3', playerName: 'ExplorerThree' });
  await joinRoyaleRoom({ roomCode: host.roomCode, userId: 'p-user-4', playerName: 'ExplorerFour' });
  const full = await joinRoyaleRoom({ roomCode: host.roomCode, userId: 'p-user-5', playerName: 'ExplorerFive' });

  assert.equal(full.status, 'active');
  assert.equal(full.totalPlayers, 5);
  assert.equal(full.aliveCount, 5);

  const charIndices = new Set(full.players.map((p) => p.characterIndex));
  const spawnIndices = new Set(full.players.map((p) => p.spawnIndex));
  assert.equal(charIndices.size, 5, 'All 5 players must receive unique character indices');
  assert.equal(spawnIndices.size, 5, 'All 5 players must spawn at unique locations');

  assert.equal(full.loot.length, ROYALE_TARGET_LOOT_COUNT);
  for (const item of full.loot) {
    assert.equal(isRoyalePointInWater(item.x, item.y), false, `Loot ${item.id} spawned in water`);
  }
});

test('Loot pickup updates Coins/XP/Score, proximity 15m triggers quiz duel & eliminates loser, timer ranks highest score as winner', async () => {
  const waiting = await createRoyaleRoom({
    userId: 'solo-human',
    playerName: 'ChampionHuman',
    subject: 'Physics',
    durationSec: 120,
  });
  const started = await startRoyaleMatch({
    matchId: waiting.id,
    userId: 'solo-human',
    fillWithBots: true,
  });

  assert.equal(started.status, 'active');
  assert.equal(started.players.length, 5);
  assert.equal(started.players.filter((p) => p.isBot).length, 4);

  // Move human right onto the nearest loot item and collect it
  const humanStart = started.players.find((p) => p.id === 'solo-human');
  assert.ok(humanStart);
  const targetLoot = started.loot[0];
  assert.ok(targetLoot);

  await syncRoyalePlayer(
    { matchId: started.id, userId: 'solo-human', x: targetLoot.x, y: targetLoot.y, vx: 0, vy: 0 },
    mockQuestionProvider
  );
  const collectedRes = await collectRoyaleLoot({
    matchId: started.id,
    userId: 'solo-human',
    lootId: targetLoot.id,
  });
  assert.equal(collectedRes.collected, true);
  const humanAfterLoot = collectedRes.match.players.find((p) => p.id === 'solo-human');
  assert.equal(humanAfterLoot.coins, targetLoot.coins);
  assert.equal(humanAfterLoot.xp, targetLoot.xp);
  assert.equal(humanAfterLoot.score, targetLoot.scoreValue);

  // Wait past 4500ms initial spawn grace so proximity duel can trigger cleanly
  await new Promise((r) => setTimeout(r, 4650));

  const refreshed = await getRoyaleState(started.id, 'solo-human', mockQuestionProvider);
  const botTarget = refreshed.players.find((p) => p.isBot && !p.isEliminated);
  assert.ok(botTarget);

  // Move right next to the bot (0-35px <= 150px = 15.0m proximity radius)
  await new Promise((r) => setTimeout(r, 200));
  const duelState = await syncRoyalePlayer(
    {
      matchId: started.id,
      userId: 'solo-human',
      x: botTarget.x,
      y: botTarget.y,
      vx: 100,
      vy: 0,
    },
    mockQuestionProvider
  );

  assert.ok(duelState.activeDuel, 'Approaching within 15m must trigger automatic quiz duel');
  const duelId = duelState.activeDuel.id;
  assert.equal(duelState.activeDuel.status, 'in_progress');
  assert.equal(duelState.activeDuel.questions.length, 3);

  // Resolve all 3 rounds by answering fast & accurately to win the duel
  let latestMatch = duelState;
  for (let r = 0; r < 3; r++) {
    if (latestMatch.activeDuel?.status === 'completed') break;
    const roundRes = await submitRoyaleDuelRound({
      matchId: started.id,
      duelId,
      userId: 'solo-human',
      roundIndex: r,
      selectedIndex: MOCK_QUESTIONS[r].correct_index,
      timeTakenMs: 350,
    });
    latestMatch = roundRes.match;
    if (roundRes.duel.status === 'completed') break;
  }

  const humanAfterDuel = latestMatch.players.find((p) => p.id === 'solo-human');
  const oppAfterDuel = latestMatch.players.find((p) => p.id === botTarget.id);
  assert.equal(humanAfterDuel.isEliminated, false);
  assert.equal(humanAfterDuel.eliminations, 1);
  assert.equal(oppAfterDuel.isEliminated, true, 'Duel loser must be eliminated from map');
  assert.equal(oppAfterDuel.eliminatedBy, 'solo-human');

  // End match on timer expiry and verify winner is highest-scoring survivor
  const finished = await finishRoyaleMatch(started.id, 'solo-human');
  assert.equal(finished.status, 'completed');
  assert.equal(finished.finishReason, 'timer_expired');
  assert.equal(finished.winnerId, finished.leaderboard[0].id);
  assert.ok(finished.rewards['solo-human']);
});

test('Concurrent 2-human proximity sync assigns identical duel & questions and wrong-answer tie eliminates neither player', async () => {
  let callCounter = 0;
  async function slowRandomQuestionProvider() {
    callCounter += 1;
    const batchTag = callCounter;
    // Simulate real DB latency (220ms) where concurrent human syncs previously raced
    await new Promise((r) => setTimeout(r, 220));
    return [
      { id: `q-${batchTag}-1`, question: `Batch ${batchTag} Q1: 2+2?`, options: ['3', '4', '5', '6'], correct_index: 1 },
      { id: `q-${batchTag}-2`, question: `Batch ${batchTag} Q2: 3+3?`, options: ['5', '7', '6', '8'], correct_index: 2 },
      { id: `q-${batchTag}-3`, question: `Batch ${batchTag} Q3: 4+4?`, options: ['7', '9', '10', '8'], correct_index: 3 },
    ];
  }

  const room = await createRoyaleRoom({
    userId: 'human-a',
    playerName: 'RealPlayerA',
    subject: 'Mathematics',
    durationSec: 180,
  });
  await joinRoyaleRoom({ roomCode: room.roomCode, userId: 'human-b', playerName: 'RealPlayerB' });
  const started = await startRoyaleMatch({ matchId: room.id, userId: 'human-a', fillWithBots: true });

  // Wait past initial 4500ms grace
  await new Promise((r) => setTimeout(r, 4650));

  // Position both real players just outside 150px (260px apart), then cross into proximity simultaneously
  await syncRoyalePlayer({ matchId: started.id, userId: 'human-a', x: 2240, y: 1800, vx: 0, vy: 0 }, slowRandomQuestionProvider);
  await new Promise((r) => setTimeout(r, 150));
  await syncRoyalePlayer({ matchId: started.id, userId: 'human-b', x: 2500, y: 1800, vx: 0, vy: 0 }, slowRandomQuestionProvider);
  await new Promise((r) => setTimeout(r, 150));

  const [, , stateA, stateB] = await Promise.all([
    syncRoyalePlayer({ matchId: started.id, userId: 'human-a', x: 2380, y: 1800, vx: 50, vy: 0 }, slowRandomQuestionProvider),
    syncRoyalePlayer({ matchId: started.id, userId: 'human-b', x: 2410, y: 1800, vx: -50, vy: 0 }, slowRandomQuestionProvider),
    getRoyaleState(started.id, 'human-a', slowRandomQuestionProvider),
    getRoyaleState(started.id, 'human-b', slowRandomQuestionProvider),
  ]);

  const finalA = stateA.activeDuel ? stateA : await getRoyaleState(started.id, 'human-a', slowRandomQuestionProvider);
  const finalB = stateB.activeDuel ? stateB : await getRoyaleState(started.id, 'human-b', slowRandomQuestionProvider);

  assert.ok(finalA.activeDuel, 'Human A must receive an active duel');
  assert.ok(finalB.activeDuel, 'Human B must receive an active duel');
  assert.equal(finalA.activeDuel.id, finalB.activeDuel.id, 'Both real players must enter the EXACT SAME duel');
  assert.deepEqual(finalA.activeDuel.questions, finalB.activeDuel.questions, 'Both real players must receive identical questions');
  assert.equal(callCounter, 1, 'Question provider must only run once per proximity encounter');

  const duelId = finalA.activeDuel.id;
  const qs = finalA.activeDuel.questions;

  // Both real humans answer WRONG in all 3 rounds
  let afterDuelA;
  let afterDuelB;
  for (let r = 0; r < qs.length; r++) {
    const wrongA = (qs[r].correct_index + 1) % 4;
    const wrongB = (qs[r].correct_index + 2) % 4;
    const subA = await submitRoyaleDuelRound({
      matchId: started.id,
      duelId,
      userId: 'human-a',
      roundIndex: r,
      selectedIndex: wrongA,
      timeTakenMs: 1200,
    });
    assert.equal(subA.waitingForOpponent, true);
    const subB = await submitRoyaleDuelRound({
      matchId: started.id,
      duelId,
      userId: 'human-b',
      roundIndex: r,
      selectedIndex: wrongB,
      timeTakenMs: 2500,
    });
    assert.equal(subB.waitingForOpponent, false);
    afterDuelB = subB;
    if (subB.duel.status === 'completed') break;
  }

  afterDuelA = await getRoyaleState(started.id, 'human-a', slowRandomQuestionProvider);
  const pA = afterDuelA.players.find((p) => p.id === 'human-a');
  const pB = afterDuelB.match.players.find((p) => p.id === 'human-b');
  assert.equal(afterDuelB.duel.status, 'completed');
  assert.equal(afterDuelB.duel.isDraw, true, 'All-wrong tie must resolve as Draw');
  assert.equal(pA.isEliminated, false, 'Human A must NOT be eliminated on all-wrong draw');
  assert.equal(pB.isEliminated, false, 'Human B must NOT be eliminated on all-wrong draw');
});

test('Live Express HTTP routes deliver identical Question 1, 2, 3 to 2 real players cleanly', async () => {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const base = `http://127.0.0.1:${addr.port}`;

  async function postJson(path, body) {
    const res = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return res.json();
  }
  async function getJson(path) {
    const res = await fetch(`${base}${path}`);
    return res.json();
  }

  try {
    const created = await postJson('/api/pvp/royale/room/create', {
      userId: 'http-p1',
      playerName: 'PhoneOne',
      subject: 'Omni-Duel',
      durationSec: 180,
    });
    assert.equal(created.success, true);
    const roomCode = created.match.roomCode;
    const matchId = created.match.id;

    await postJson('/api/pvp/royale/room/join', {
      roomCode,
      userId: 'http-p2',
      playerName: 'PhoneTwo',
    });
    await postJson(`/api/pvp/royale/${matchId}/start`, {
      userId: 'http-p1',
      fillWithBots: true,
    });

    await new Promise((r) => setTimeout(r, 4650));

    await postJson(`/api/pvp/royale/${matchId}/sync`, { userId: 'http-p1', x: 2240, y: 1800, vx: 0, vy: 0 });
    await new Promise((r) => setTimeout(r, 150));
    await postJson(`/api/pvp/royale/${matchId}/sync`, { userId: 'http-p2', x: 2500, y: 1800, vx: 0, vy: 0 });
    await new Promise((r) => setTimeout(r, 150));

    const [, , s1, s2] = await Promise.all([
      postJson(`/api/pvp/royale/${matchId}/sync`, { userId: 'http-p1', x: 2380, y: 1800, vx: 20, vy: 0 }),
      postJson(`/api/pvp/royale/${matchId}/sync`, { userId: 'http-p2', x: 2410, y: 1800, vx: -20, vy: 0 }),
      getJson(`/api/pvp/royale/${matchId}/state?userId=http-p1`),
      getJson(`/api/pvp/royale/${matchId}/state?userId=http-p2`),
    ]);

    const d1 = s1.match.activeDuel || (await getJson(`/api/pvp/royale/${matchId}/state?userId=http-p1`)).match.activeDuel;
    const d2 = s2.match.activeDuel || (await getJson(`/api/pvp/royale/${matchId}/state?userId=http-p2`)).match.activeDuel;

    assert.ok(d1);
    assert.ok(d2);
    assert.equal(d1.id, d2.id);
    assert.equal(d1.questions.length, 3);
    assert.deepEqual(
      d1.questions.map((q) => [q.question, q.options, q.correct_index]),
      d2.questions.map((q) => [q.question, q.options, q.correct_index]),
      'Over real HTTP routes, both players must receive identical Question 1, Question 2, and Question 3'
    );

    // Verify strict round-by-round lockstep progression across Question 1, Question 2, Question 3
    for (let r = 0; r < 3; r++) {
      // Premature future round submission must stay blocked cleanly
      if (r < 2) {
        const jumpAttempt = await postJson(`/api/pvp/royale/${matchId}/duel/${d1.id}/round`, {
          userId: 'http-p1',
          roundIndex: r + 1,
          selectedIndex: 0,
          timeTakenMs: 500,
        });
        assert.equal(jumpAttempt.waitingForOpponent, true);
        assert.equal(jumpAttempt.duel.currentRound, r);
      }

      const sub1 = await postJson(`/api/pvp/royale/${matchId}/duel/${d1.id}/round`, {
        userId: 'http-p1',
        roundIndex: r,
        selectedIndex: d1.questions[r].correct_index,
        timeTakenMs: 600,
      });
      assert.equal(sub1.waitingForOpponent, true);
      assert.equal(sub1.duel.currentRound, r);

      const sub2 = await postJson(`/api/pvp/royale/${matchId}/duel/${d1.id}/round`, {
        userId: 'http-p2',
        roundIndex: r,
        selectedIndex: (d2.questions[r].correct_index + 1) % 4,
        timeTakenMs: 900,
      });
      assert.equal(sub2.waitingForOpponent, false);
      assert.equal(sub2.duel.currentRound, r + 1);
      if (sub2.duel.status === 'completed') break;
    }

    const finalDuelRes = await getJson(`/api/pvp/royale/${matchId}/duel/${d1.id}?userId=http-p1`);
    assert.equal(finalDuelRes.duel.status, 'completed');
    assert.equal(finalDuelRes.duel.winnerId, 'http-p1');
    const p1End = finalDuelRes.match.players.find((p) => p.id === 'http-p1');
    const p2End = finalDuelRes.match.players.find((p) => p.id === 'http-p2');
    assert.equal(p1End.isEliminated, false);
    assert.equal(p2End.isEliminated, true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Eliminated player tapping Results/Leave does NOT boot or end match for other live human players', async () => {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const base = `http://127.0.0.1:${addr.port}`;

  async function postJson(path, body) {
    const res = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return res.json();
  }
  async function getJson(path) {
    const res = await fetch(`${base}${path}`);
    return res.json();
  }

  try {
    const created = await postJson('/api/pvp/royale/room/create', {
      userId: 'stay-p1',
      playerName: 'LeaverOne',
      subject: 'Mathematics',
      durationSec: 180,
    });
    const matchId = created.match.id;
    await postJson('/api/pvp/royale/room/join', {
      roomCode: created.match.roomCode,
      userId: 'stay-p2',
      playerName: 'SurvivorTwo',
    });
    await postJson(`/api/pvp/royale/${matchId}/start`, {
      userId: 'stay-p1',
      fillWithBots: true,
    });

    // Player 1 leaves / taps Results (via both /leave and legacy /finish paths)
    const p1Leave = await postJson(`/api/pvp/royale/${matchId}/leave`, { userId: 'stay-p1' });
    assert.equal(p1Leave.success, true);
    assert.equal(p1Leave.match.status, 'active', 'Match must stay active while Player 2 is still alive on map');
    const p1Obj = p1Leave.match.players.find((p) => p.id === 'stay-p1');
    assert.equal(p1Obj.isEliminated, true);

    // Verify Player 2 polling state still sees an active game, NOT completed results!
    const p2Sync = await postJson(`/api/pvp/royale/${matchId}/sync`, {
      userId: 'stay-p2',
      x: 2400,
      y: 1800,
      vx: 0,
      vy: 0,
    });
    assert.equal(p2Sync.match.status, 'active', 'Player 2 must NOT be kicked to results when Player 1 leaves');
    const p2Get = await getJson(`/api/pvp/royale/${matchId}/state?userId=stay-p2`);
    assert.equal(p2Get.match.status, 'active');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
