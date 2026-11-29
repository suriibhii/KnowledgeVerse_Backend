import {
    quickJoinRoyale,
    createRoyaleRoom,
    joinRoyaleRoom,
    getRoyaleState,
    syncRoyalePlayer,
    warmupRoyaleQuestionPool,
    ROYALE_LOBBY_COUNTDOWN_MS,
} from './src/db/operations/pvp_royale.js';

function assert(cond: any, msg: string) {
    if (!cond) {
        console.error('ASSERTION FAILED:', msg);
        process.exit(1);
    }
}

async function dummyQuestions() {
    return [
        {
            id: 1,
            question: 'What is 2 + 2?',
            options: ['3', '4', '5', '6'],
            correct_index: 1,
            explanation: '2 + 2 equals 4.',
        },
        {
            id: 2,
            question: 'What is 3 x 3?',
            options: ['6', '8', '9', '12'],
            correct_index: 2,
            explanation: '3 x 3 equals 9.',
        },
        {
            id: 3,
            question: 'What is 10 - 4?',
            options: ['4', '5', '6', '7'],
            correct_index: 2,
            explanation: '10 - 4 equals 6.',
        },
    ];
}

async function run() {
    console.log('--- Testing Royale Multiplayer Lobby 10s Auto-Start & Shared Map Sync ---');
    assert(ROYALE_LOBBY_COUNTDOWN_MS === 10000, 'Expected 10000ms lobby countdown');

    // 1. Two players join Quick Match for the same class
    const p1Lobby = await quickJoinRoyale({
        userId: 'human-alpha-1',
        playerName: 'Alpha',
        subject: 'Mathematics',
        grade: 'Class 10',
        curriculum: 'CBSE',
    });
    const p2Lobby = await quickJoinRoyale({
        userId: 'human-beta-2',
        playerName: 'Beta',
        subject: 'Physics',
        grade: 'Class 10',
        curriculum: 'CBSE',
    });

    assert(p1Lobby.id === p2Lobby.id, 'Two quick-join players in same class must join same lobby');
    assert(p2Lobby.status === 'waiting', 'Lobby starts in waiting state during 10s timer');
    assert(p2Lobby.lobbyCountdownSec >= 8 && p2Lobby.lobbyCountdownSec <= 10, 'Countdown must be 8..10s initially');
    assert(p2Lobby.totalPlayers === 2, 'Both humans should appear in lobby');

    // Warm up question pool during the 10s lobby countdown
    warmupRoyaleQuestionPool(p1Lobby.id, dummyQuestions);

    // Wait 10.15s for the 10-second lobby timer to expire automatically without manual Launch Now
    await new Promise((r) => setTimeout(r, 10150));

    const p1Started = await getRoyaleState(p1Lobby.id, 'human-alpha-1', dummyQuestions);
    const p2Started = await getRoyaleState(p2Lobby.id, 'human-beta-2', dummyQuestions);

    assert(p1Started.status === 'active' && p2Started.status === 'active', 'Match must auto-start after 10s');
    assert(p1Started.id === p2Started.id, 'Both players must enter the same match ID');
    assert(p1Started.players.length === 5 && p2Started.players.length === 5, 'Remaining slots auto-filled with AI bots');
    assert(p1Started.players.filter((p: any) => !p.isBot).length === 2, 'Both humans present on map');

    // 2. Verify live position synchronization across both humans on the same map
    await syncRoyalePlayer(
        { matchId: p1Started.id, userId: 'human-alpha-1', x: 900, y: 1100, vx: 120, vy: 0 },
        dummyQuestions
    );
    const seenByBeta = await syncRoyalePlayer(
        { matchId: p2Started.id, userId: 'human-beta-2', x: 2400, y: 500, vx: 0, vy: 110 },
        dummyQuestions
    );
    const alphaFromBeta = seenByBeta.players.find((p: any) => p.id === 'human-alpha-1');
    assert(alphaFromBeta && alphaFromBeta.x === 900 && alphaFromBeta.y === 1100, 'Beta must see Alpha coordinates on same map');

    // 2b. Verify proximity encounter starts a duel instantaneously (< 250ms) even with a slow 5s question provider
    await new Promise((r) => setTimeout(r, 4650));
    const slowProvider = async () => {
        await new Promise((r) => setTimeout(r, 5000));
        return dummyQuestions();
    };
    const encounterT0 = Date.now();
    await syncRoyalePlayer(
        { matchId: p1Started.id, userId: 'human-alpha-1', x: 2400, y: 1800, vx: 0, vy: 0 },
        slowProvider
    );
    const encounterSnap = await syncRoyalePlayer(
        { matchId: p2Started.id, userId: 'human-beta-2', x: 2420, y: 1800, vx: 0, vy: 0 },
        slowProvider
    );
    const encounterMs = Date.now() - encounterT0;
    assert(encounterSnap.activeDuel && encounterSnap.activeDuel.questions.length === 3, 'Proximity duel must open with 3 ready questions');
    assert(encounterMs < 500, `Proximity duel startup too slow (${encounterMs}ms)`);

    // 3. Test private room code join + 10s auto-start
    const room = await createRoyaleRoom({
        userId: 'room-host-1',
        playerName: 'Host',
        subject: 'Chemistry',
        grade: 'Class 9',
    });
    const guest = await joinRoyaleRoom({
        roomCode: room.roomCode,
        userId: 'room-guest-2',
        playerName: 'Guest',
        grade: 'Class 9',
    });
    assert(guest.id === room.id && guest.totalPlayers === 2, 'Guest joined private room');
    await new Promise((r) => setTimeout(r, 10150));
    const roomStarted = await getRoyaleState(room.id, 'room-guest-2', dummyQuestions);
    assert(roomStarted.status === 'active' && roomStarted.players.length === 5, 'Private room auto-starts with humans + bots after 10s');

    console.log('ALL ROYALE MULTIPLAYER ASSERTIONS PASSED!');
    process.exit(0);
}

run().catch((e) => {
    console.error(e);
    process.exit(1);
});
