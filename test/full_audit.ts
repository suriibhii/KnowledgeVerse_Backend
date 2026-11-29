process.env.NODE_ENV = 'test';

import http from 'node:http';
import { app } from '../src/server.js';

interface TestResult {
  route: string;
  method: string;
  status: number;
  expectedStatus: number;
  durationMs: number;
  success: boolean;
  notes: string;
}

async function runFullAudit() {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const port = (server.address() as any).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  console.log(`\n=======================================================`);
  console.log(`🚀 KnowledgeVerse Comprehensive End-to-End Audit`);
  console.log(`🔗 Ephemeral Audit Server running at ${baseUrl}`);
  console.log(`=======================================================\n`);

  const results: TestResult[] = [];
  let sharedSessionId = '';
  let sharedRoomCode = '';

  async function test(name: string, method: string, path: string, body?: any, expectedStatus = 200) {
    const start = Date.now();
    let status = 0;
    let success = false;
    let notes = '';

    try {
      const res = await fetch(`${baseUrl}${path}`, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : {},
        body: body ? JSON.stringify(body) : undefined,
      });
      status = res.status;
      const durationMs = Date.now() - start;

      const contentType = res.headers.get('content-type') || '';
      let data: any = null;
      if (contentType.includes('application/json')) {
        data = await res.json();
      } else {
        const text = await res.text();
        data = { raw: text.slice(0, 50) };
      }

      success = status === expectedStatus;
      if (!success) {
        notes = `Expected ${expectedStatus}, got ${status}: ${JSON.stringify(data).slice(0, 100)}`;
      } else {
        notes = `OK (${durationMs}ms) - ` + JSON.stringify(data).slice(0, 60);
      }

      results.push({
        route: name,
        method,
        status,
        expectedStatus,
        durationMs,
        success,
        notes,
      });

      const icon = success ? '✅' : '❌';
      console.log(`${icon} [${method}] ${path.padEnd(35)} -> ${status} (${durationMs}ms)`);
      return data;
    } catch (err: any) {
      const durationMs = Date.now() - start;
      results.push({
        route: name,
        method,
        status: 0,
        expectedStatus,
        durationMs,
        success: false,
        notes: err.message,
      });
      console.log(`❌ [${method}] ${path.padEnd(35)} -> EXCEPTION: ${err.message}`);
      return null;
    }
  }

  // 1. Core Health & System
  await test('Root Status', 'GET', '/');
  await test('Health Check', 'GET', '/api/health');
  await test('TTS Route Alias', 'POST', '/api/tts', { text: 'Test TTS Synthesis' });

  // 2. Auth System
  const uniqueUser = `test_explorer_${Date.now()}`;
  await test('Explorer Registration', 'POST', '/api/auth/register', {
    name: uniqueUser,
    password: 'secretPassword123!',
    grade: 'Class 10',
    curriculum: 'CBSE',
    difficulty: 'Medium'
  });
  await test('Explorer Login', 'POST', '/api/auth/login', {
    username: uniqueUser,
    password: 'secretPassword123!'
  });

  // 3. User Profiles
  await test('Fetch Profile by ID', 'GET', '/api/profile/id/demo-user-123');
  await test('Fetch All Profiles', 'GET', '/api/profile/all');
  await test('Save Profile', 'POST', '/api/profile', {
    name: 'Alchemist Nova',
    difficulty: 'Hard',
    world_theme: 'Crystalline Spires'
  });

  // 4. Classes
  await test('List All Classes', 'GET', '/api/classes');
  await test('List Classes by Board', 'GET', '/api/classes/board/CBSE');

  // 5. Curriculum & Archipelago
  await test('Curriculum Subjects', 'GET', '/api/subjects');
  await test('Curriculum Topics', 'GET', '/api/topics?grade=Class%2010');
  await test('Curriculum Subtopics', 'GET', '/api/subtopics');
  await test('Archipelago Islands', 'GET', '/api/islands?userId=demo-user-123');

  // 6. Learning System
  await test('Learning Topics', 'GET', '/api/learning/topics?subject=Mathematics');
  await test('Sensei Learning Dossier', 'GET', '/api/learning/sensei?userId=demo-user-123');
  await test('Learning Content (GET)', 'GET', '/api/learning/content?subject=Mathematics&limit=3');
  await test('Learning Content (POST)', 'POST', '/api/learning/content', { subject: 'Physics', limit: 3 });
  await test('Submit Quiz Score', 'POST', '/api/learning/submit-quiz', {
    user_id: 'demo-user-123',
    subject: 'Mathematics',
    correct_answers: 4,
    total_questions: 4
  });
  await test('Building Progress (GET)', 'GET', '/api/learning/buildings/progress?userId=demo-user-123');
  await test('Building Progress (POST)', 'POST', '/api/learning/buildings/progress', {
    userId: 'demo-user-123',
    buildingId: 'b-math-1',
    level: 2
  });
  await test('Sensei AI Chat', 'POST', '/api/learning/chat', { message: "Explain Newton's second law" });
  await test('Learning TTS Synthesis', 'POST', '/api/learning/tts', { text: "Knowledge is the ultimate spell!" });

  // 7. Inventory System
  await test('Get Player Inventory', 'GET', '/api/inventory?userId=demo-user-123');
  await test('Equip Inventory Item', 'POST', '/api/inventory/equip', {
    userId: 'demo-user-123',
    itemId: 'inv-armor-1'
  });
  await test('Use Consumable Potion', 'POST', '/api/inventory/use', {
    userId: 'demo-user-123',
    itemId: 'inv-potion-1'
  });

  // 8. Shop System
  await test('Get Shop Catalog', 'GET', '/api/shop/items');
  await test('Filter Shop by Category', 'GET', '/api/shop/items?category=POTIONS');
  await test('Purchase Shop Item', 'POST', '/api/shop/purchase', {
    userId: 'demo-user-123',
    itemId: 'item-potion-1'
  });

  // 9. Leaderboards
  await test('Global Leaderboard', 'GET', '/api/leaderboard?category=GLOBAL');
  await test('Guilds Leaderboard', 'GET', '/api/leaderboard?category=GUILDS');
  await test('Math Domain Leaderboard', 'GET', '/api/leaderboard?category=MATHEMATICS');

  // 10. Social System
  await test('Unified Social Dashboard', 'GET', '/api/social/dashboard?userId=demo-user-123');
  await test('Friends List & Explorers', 'GET', '/api/social/friends?userId=demo-user-123');
  const reqRes = await test('Send Friend Request', 'POST', '/api/social/friends/request', {
    requesterId: 'demo-user-123',
    addresseeId: 'user-lovelace'
  });
  if (reqRes?.friendship?.id) {
    await test('Respond Friend Request', 'POST', '/api/social/friends/respond', {
      friendshipId: reqRes.friendship.id,
      accept: true
    });
  }
  await test('Challenge Friend to Duel', 'POST', '/api/social/duel/challenge', {
    challengerId: 'demo-user-123',
    challengedId: 'user-euler',
    buildingId: 'b-math-1'
  });

  // 11. Guilds System
  await test('Public Guilds Directory', 'GET', '/api/guilds');
  await test('My Guild Details & Chat', 'GET', '/api/guilds/my?userId=demo-user-123');
  await test('Guild Messages Feed', 'GET', '/api/guilds/messages?guildId=guild-1');
  await test('Post Guild Message', 'POST', '/api/guilds/chat', {
    guildId: 'guild-1',
    senderId: 'demo-user-123',
    text: 'Audit test: Guild communications operational!'
  });
  const createdGuild = await test('Create New Guild', 'POST', '/api/guilds/create', {
    leaderId: 'demo-user-123',
    name: `Astral Academy ${Date.now() % 1000}`,
    tag: 'AST',
    motto: 'Reach for the Stars'
  });
  const testGuildId = createdGuild?.guild?.id || 'guild-2';
  await test('Join Guild', 'POST', '/api/guilds/join', {
    userId: 'demo-user-123',
    guildId: testGuildId
  });
  await test('Leave Guild', 'POST', '/api/guilds/leave', {
    userId: 'demo-user-123',
    guildId: testGuildId
  });

  // 12. PvP Duel Engine & Rooms
  const mmResult = await test('PvP Matchmaking', 'POST', '/api/pvp/matchmake', {
    userId: 'demo-user-123',
    tier: 'SILVER',
    buildingId: 'b-math-1'
  });
  sharedSessionId = mmResult?.sessionId || '';

  if (sharedSessionId) {
    await test('Get PvP Session Status', 'GET', `/api/pvp/session/${sharedSessionId}`);
    await test('Submit PvP Round Answer', 'POST', '/api/pvp/round', {
      sessionId: sharedSessionId,
      userId: 'demo-user-123',
      round: 1,
      selectedAnswer: 0,
      timeRemaining: 15
    });
    await test('Finish PvP Match', 'POST', '/api/pvp/finish', {
      sessionId: sharedSessionId
    });
  }

  await test('Get User PvP Stats', 'GET', '/api/pvp/stats/demo-user-123');
  await test('Get PvP Elo Leaderboard', 'GET', '/api/pvp/leaderboard');

  const roomRes = await test('Create PvP Custom Room', 'POST', '/api/pvp/rooms/create', {
    hostId: 'demo-user-123',
    tier: 'GOLD',
    buildingId: 'b-math-1'
  });
  sharedRoomCode = roomRes?.roomCode || '';

  if (sharedRoomCode) {
    await test('Get PvP Room Status', 'GET', `/api/pvp/rooms/${sharedRoomCode}`);
    await test('Join PvP Custom Room', 'POST', '/api/pvp/rooms/join', {
      roomCode: sharedRoomCode,
      userId: 'user-turing'
    });
    await test('Cancel / Close PvP Room', 'POST', '/api/pvp/rooms/cancel', {
      roomCode: sharedRoomCode,
      userId: 'demo-user-123'
    });
  }

  server.close();

  // Summary Report
  const total = results.length;
  const passed = results.filter(r => r.success).length;
  const failed = results.filter(r => !r.success);

  console.log(`\n=======================================================`);
  console.log(`📊 Audit Complete: ${passed}/${total} Endpoints Passed (${Math.round((passed / total) * 100)}%)`);
  if (failed.length > 0) {
    console.log(`❌ Failed Endpoints:`);
    failed.forEach(f => console.log(`  - [${f.method}] ${f.route}: ${f.notes}`));
  } else {
    console.log(`🎉 100% of all endpoints passed with zero errors!`);
  }
  console.log(`=======================================================\n`);

  if (failed.length > 0) {
    process.exit(1);
  } else {
    process.exit(0);
  }
}

runFullAudit().catch(err => {
  console.error('Fatal audit failure:', err);
  process.exit(1);
});
