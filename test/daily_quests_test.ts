process.env.NODE_ENV = 'test';

import assert from 'node:assert/strict';
import http from 'node:http';
import {
  clearDailyQuestMemoryForTesting,
  resolveDailyDateWindow,
} from '../src/db/operations/daily_quests.js';

async function runTests() {
  const { app } = await import('../src/server.js');
  clearDailyQuestMemoryForTesting();

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const port = (server.address() as any).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  async function req(method: string, path: string, body?: any) {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const json = await res.json();
    return { status: res.status, json };
  }

  try {
    // 1. Definitions endpoint matches canonical 5 missions
    const defsRes = await req('GET', '/api/daily-quests/definitions');
    assert.equal(defsRes.status, 200);
    assert.equal(defsRes.json.success, true);
    assert.equal(defsRes.json.definitions.length, 5);

    // 2. Fresh user profile & initial 0-progress daily quests
    const testUserId = `quest-test-${Date.now()}`;
    const initRes = await req('GET', `/api/daily-quests?userId=${encodeURIComponent(testUserId)}`);
    assert.equal(initRes.status, 200);
    assert.equal(initRes.json.success, true);
    assert.equal(initRes.json.quests.length, 5);
    assert.equal(initRes.json.summary.badgeCount, 5);
    assert.equal(initRes.json.summary.claimableCount, 0);
    assert.ok(initRes.json.nextResetAtMs > initRes.json.serverNowMs);

    // Path param alias works identically
    const aliasRes = await req('GET', `/api/daily-quests/${encodeURIComponent(testUserId)}`);
    assert.equal(aliasRes.status, 200);
    assert.equal(aliasRes.json.quests.length, 5);

    // 3. Record lessons, challenges & PvP duel with eventId idempotency
    const mathEvt1 = await req('POST', '/api/daily-quests/progress', {
      userId: testUserId,
      eventType: 'lesson',
      subject: 'Mathematics',
      eventId: 'evt-math-1',
    });
    assert.equal(mathEvt1.status, 200);
    assert.equal(mathEvt1.json.deduplicated, false);
    assert.equal(mathEvt1.json.incremented.knowledge_seeker, 1);
    assert.equal(mathEvt1.json.incremented.daily_champion, 1);

    // Replay same eventId -> must deduplicate cleanly
    const mathEvt1Replay = await req('POST', '/api/daily-quests/progress', {
      userId: testUserId,
      eventType: 'lesson',
      subject: 'Mathematics',
      eventId: 'evt-math-1',
    });
    assert.equal(mathEvt1Replay.status, 200);
    assert.equal(mathEvt1Replay.json.deduplicated, true);
    assert.deepEqual(mathEvt1Replay.json.incremented, {});

    // Physics + Chemistry -> completes science_explorer (2/2)
    await req('POST', '/api/daily-quests/progress', {
      userId: testUserId,
      eventType: 'challenge',
      subject: 'Physics',
    });
    const chemRes = await req('POST', '/api/daily-quests/progress', {
      userId: testUserId,
      eventType: 'challenge',
      subject: 'Chemistry',
    });
    const sciQuest = chemRes.json.quests.find((q: any) => q.id === 'science_explorer');
    assert.equal(sciQuest.progress, 2);
    assert.equal(sciQuest.isCompleted, true);
    assert.equal(sciQuest.canClaim, true);
    assert.equal(sciQuest.status, 'completed');

    // PvP duel -> completes battle_ready (1/1)
    const pvpRes = await req('POST', '/api/daily-quests/progress', {
      userId: testUserId,
      eventType: 'pvp_duel',
    });
    const pvpQuest = pvpRes.json.quests.find((q: any) => q.id === 'battle_ready');
    assert.equal(pvpQuest.progress, 1);
    assert.equal(pvpQuest.canClaim, true);

    // 4. Reject invalid or incomplete claim requests
    const badClaim = await req('POST', '/api/daily-quests/claim', {
      userId: testUserId,
      questId: 'does_not_exist',
    });
    assert.equal(badClaim.status, 400);
    assert.equal(badClaim.json.claimed, false);

    const incompleteClaim = await req('POST', '/api/daily-quests/claim', {
      userId: testUserId,
      questId: 'knowledge_seeker',
    });
    assert.equal(incompleteClaim.status, 400);
    assert.equal(incompleteClaim.json.claimed, false);

    // 5. Claim battle_ready & verify reward payout + duplicate claim block
    const beforeProf = await req('GET', `/api/profile/id/${encodeURIComponent(testUserId)}`);
    const beforeXp = Number(beforeProf.json.profile.xp);
    const beforeCoins = Number(beforeProf.json.profile.coins);

    const claimOk = await req('POST', '/api/daily-quests/claim', {
      userId: testUserId,
      questId: 'battle_ready',
    });
    assert.equal(claimOk.status, 200);
    assert.equal(claimOk.json.claimed, true);
    assert.equal(claimOk.json.xpAwarded, 150);
    assert.equal(claimOk.json.coinsAwarded, 30);
    assert.equal(claimOk.json.profile.xp, beforeXp + 150);
    assert.equal(claimOk.json.profile.coins, beforeCoins + 30);

    const duplicateClaim = await req('POST', '/api/daily-quests/claim', {
      userId: testUserId,
      questId: 'battle_ready',
    });
    assert.equal(duplicateClaim.status, 409);
    assert.equal(duplicateClaim.json.claimed, false);
    assert.equal(duplicateClaim.json.alreadyClaimed, true);

    // 6. Concurrent claim storm on science_explorer -> exactly ONE succeeds
    const storm = await Promise.all(
      Array.from({ length: 5 }, () =>
        req('POST', '/api/daily-quests/claim', {
          userId: testUserId,
          questId: 'science_explorer',
        })
      )
    );
    const winners = storm.filter((r) => r.status === 200 && r.json.claimed === true);
    const conflicts = storm.filter((r) => r.status === 409 && r.json.alreadyClaimed === true);
    assert.equal(winners.length, 1);
    assert.equal(conflicts.length, 4);

    const afterStormProf = await req('GET', `/api/profile/id/${encodeURIComponent(testUserId)}`);
    assert.equal(afterStormProf.json.profile.xp, beforeXp + 150 + 100);
    assert.equal(afterStormProf.json.profile.coins, beforeCoins + 30 + 20);

    // 7. Offline sync merge (Math.max progress, never unclaims)
    const syncRes = await req('POST', '/api/daily-quests/sync', {
      userId: testUserId,
      progress: {
        knowledge_seeker: 3, // client advanced offline from 1 -> 3
        battle_ready: 0, // stale client 0 must NOT shrink 1 or unclaim
      },
      claimed: [],
    });
    assert.equal(syncRes.status, 200);
    const syncedMath = syncRes.json.quests.find((q: any) => q.id === 'knowledge_seeker');
    const syncedPvp = syncRes.json.quests.find((q: any) => q.id === 'battle_ready');
    assert.equal(syncedMath.progress, 3);
    assert.equal(syncedMath.canClaim, true);
    assert.equal(syncedPvp.progress, 1);
    assert.equal(syncedPvp.isClaimed, true);

    // 8. Validation on empty progress body
    const emptyProg = await req('POST', '/api/daily-quests/progress', {
      userId: testUserId,
    });
    assert.equal(emptyProg.status, 400);

    // 9. Date-window rollover & spoofed far-future date rejection
    const day1 = resolveDailyDateWindow({ nowMs: Date.UTC(2026, 10, 28, 23, 55, 0) });
    const day2 = resolveDailyDateWindow({ nowMs: Date.UTC(2026, 10, 29, 0, 5, 0) });
    assert.equal(day1.resetDateKey, '2026-11-28');
    assert.equal(day2.resetDateKey, '2026-11-29');

    const spoofAttempt = resolveDailyDateWindow({
      nowMs: Date.UTC(2026, 10, 29, 10, 0, 0),
      dateKey: '2099-01-01',
    });
    assert.equal(spoofAttempt.resetDateKey, '2026-11-29');

    // 10. Real saved profile UUID round-trip (Supabase public.user integration check)
    const profRes = await req('POST', '/api/profile', {
      name: `DailyQuestE2E_${Date.now()}`,
      difficulty: 'Medium',
      grade: 'Class 10',
      curriculum: 'CBSE',
      xp: 0,
      coins: 500,
    });
    assert.equal(profRes.status, 200);
    const uuidUser = profRes.json.profile.id;
    assert.ok(uuidUser);

    await req('POST', '/api/daily-quests/progress', {
      userId: uuidUser,
      eventType: 'pvp_duel',
    });
    const uuidClaim = await req('POST', '/api/daily-quests/claim', {
      userId: uuidUser,
      questId: 'battle_ready',
    });
    assert.equal(uuidClaim.status, 200);
    assert.equal(uuidClaim.json.claimed, true);
    assert.equal(uuidClaim.json.profile.xp, 150);
    assert.equal(uuidClaim.json.profile.coins, 530);

    const refetchedUuidProf = await req('GET', `/api/profile/id/${encodeURIComponent(uuidUser)}`);
    assert.equal(refetchedUuidProf.status, 200);
    assert.equal(refetchedUuidProf.json.profile.xp, 150);
    assert.equal(refetchedUuidProf.json.profile.coins, 530);

    console.log('✅ All 10 Daily Quests backend test scenarios passed!');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

runTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('❌ Daily Quests backend test failed:', err);
    process.exit(1);
  });
