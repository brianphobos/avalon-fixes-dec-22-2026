// == R43: an unproven head claim must not take a node out of consensus ==
// node test/false-head-claim.js
//
// `head_block` in NODE_STATUS is whatever the peer says it is. Entering recovery
// on that claim alone used to stop block production and drop every vote until
// the liar disconnected.

const assert = require('assert')

const T0 = 1800000000000
let now = T0
const RealDate = Date
global.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [now])) }
    static now() { return now }
}

global.config = {
    b58Alphabet: '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz',
    originHash: 'origin-hash', leaders: 5, blockTime: 3000, maxDrift: 200, consensusRounds: 2,
    read: () => global.config
}
let head
let applyResult
let catchUps = 0
let applyCalls = 0
global.chain = {
    schedule: { shuffle: [] }, recentBlocks: [],
    getLatestBlock: () => head,
    leaderLadder: () => [],
    markCatchUp: () => { catchUps++ },
    getNewKeyPair: () => ({ pub: 'pub', priv: 'priv' }),
    validateAndAddBlock: (block, revalidate, cb) => { applyCalls++; applyResult(block, cb) }
}
global.logr = { info() {}, warn() {}, debug() {}, error() {}, cons() {}, trace() {}, fatal() {} }
require.cache[require.resolve('../src/logger')] = { exports: global.logr }
global.cache = { rollback() {} }
require.cache[require.resolve('../src/dao')] = { exports: { resetID() {} } }
require.cache[require.resolve('../src/daoMaster')] = { exports: { resetID() {} } }
let votes = []
let signatureOk = true
global.consensus = {
    processed: [], queue: [], maxQueueSize: 10, possBlocks: [],
    verifySignature: (m, cb) => cb(signatureOk),
    round: (r, b, cb) => { if (cb) cb(1) },
    remoteRoundConfirm: (m) => votes.push(m)
}

const p2p = require('../src/p2p.js')

function peer(headBlock) {
    let onMessage
    const ws = {
        sent: [], closed: false, challengeHash: 'c', sentUs: [],
        node_status: { head_block: headBlock, origin_block: 'origin-hash' },
        send: (m) => ws.sent.push(JSON.parse(m)),
        close: () => { ws.closed = true },
        _socket: { remoteAddress: '127.0.0.1' },
        on: (e, fn) => { if (e === 'message') onMessage = fn },
        deliver: (m) => onMessage(JSON.stringify(m))
    }
    p2p.messageHandler(ws)
    return ws
}
function reset(peers) {
    now += 24 * 3600 * 1000
    head = { _id: 1000, hash: 'head', timestamp: now - 10000 }
    p2p.sockets = peers
    p2p.recovering = false
    p2p.recoveringBlocks = []
    p2p.recoveredBlocks = {}
    p2p.pendingRequests = null
    p2p.askedPeers = null
    p2p.applyingBlocks = null
    p2p._recoverTicking = false
    p2p.recoverAttempt = 0
    p2p.recoveryProgress = false
    p2p.lastRecoveredAt = 0
    p2p.unprovenUntil = 0
    p2p.unprovenCooldownUntil = 0
    p2p.lastRefreshHead = null
    votes = []
    signatureOk = true
    catchUps = 0
    applyCalls = 0
    applyResult = (block, cb) => { head = { _id: block._id, hash: block.hash, timestamp: head.timestamp + 3000 }; cb(null, block) }
}
// One watchdog tick, as p2p.init() schedules it.
function tick(ms) {
    now += ms
    p2p._recoverTicking = false
    p2p.refresh()
}
let sig = 0
function sendVote(ws) {
    ws.deliver({ t: 6, s: { n: 'leader', s: 'sig' + (++sig) }, d: { r: 1, ts: now, b: { hash: 'h' } } })
}

let passed = 0
let failed = 0
function test(name, fn) {
    try {
        fn()
        console.log('  PASS: ' + name)
        passed++
    } catch (e) {
        console.log('  FAIL: ' + name + ' — ' + e.message)
        failed++
    }
}

console.log('=== R43: false head claims ===\n')

test('an impossible height is never a reason to catch up', () => {
    reset([peer(1e12)])
    tick(1500)
    assert.strictEqual(p2p.recovering, false)
    sendVote(p2p.sockets[0])
    assert.strictEqual(votes.length, 1, 'votes keep being processed')
})

test('a plausible but unserved claim pauses the node for one short window only', () => {
    const liar = peer(1012)
    reset([liar])
    tick(1500)
    assert.ok(p2p.recovering, 'the claim is investigated')
    assert.strictEqual(p2p.isCatchingUp(), true, 'and pauses production briefly')
    let paused = 0
    for (let s = 0; s < 540; s++) {
        head = Object.assign({}, head, { timestamp: now - 10000 })
        tick(1000)
        if (p2p.isCatchingUp()) paused++
    }
    assert.ok(paused <= 5, 'paused for ' + paused + 's out of 540s')
    votes = []
    sendVote(liar)
    assert.strictEqual(votes.length, 1)
})

test('reconnecting with a new identity does not buy another window', () => {
    reset([peer(1012)])
    let paused = 0
    for (let s = 0; s < 540; s++) {
        if (s % 10 === 0) p2p.sockets = [peer(1012)]
        head = Object.assign({}, head, { timestamp: now - 10000 })
        tick(1000)
        if (p2p.isCatchingUp()) paused++
    }
    assert.ok(paused <= 5, 'paused for ' + paused + 's out of 540s')
})

test('a peer that never answers stops being treated as ahead, then gets another chance', () => {
    const liar = peer(1012)
    reset([liar])
    tick(1500)
    tick(16000)
    tick(16000)
    assert.ok(liar.distrustUntil > now, 'distrusted after two unanswered requests')
    assert.strictEqual(p2p.isPeerAhead(liar, head._id), false)
    tick(1000)
    assert.strictEqual(p2p.recovering, false, 'recovery ends')
    assert.strictEqual(catchUps, 0, 'and does not start the post-catch-up grace period')
    now += 61000
    assert.strictEqual(p2p.isPeerAhead(liar, head._id), true)
})

test('an intrinsically invalid block counts against the peer that served it', () => {
    // The block extends our chain (phash matches our head) but fails validation,
    // so it is genuinely the supplier's fault.
    const liar = peer(1012)
    reset([liar])
    applyResult = (block, cb) => { const e = new Error('invalid block'); e.invalidBlock = true; cb(e, block) }
    tick(1500)
    for (let i = 0; i < 2; i++) {
        liar.deliver({ t: 3, d: { _id: 1001, hash: 'junk', phash: 'head' } })
        p2p._recoverTicking = false
        p2p.recover()
    }
    assert.strictEqual(applyCalls, 2)
    assert.ok(liar.distrustUntil > now)
})

test('a block that does not extend our chain is a fork, not the peer\'s fault', () => {
    // A phash mismatch means WE are on a minority branch; the peer served an
    // honest block. It must not be struck (regression from the G10 all-leaders
    // -down drill, where a diverged leader distrusted every honest peer and
    // could never catch up).
    const honest = peer(1012)
    reset([honest])
    applyResult = (block, cb) => { const e = new Error('invalid phash'); e.invalidBlock = true; cb(e, block) }
    tick(1500)
    for (let i = 0; i < 4; i++) {
        honest.deliver({ t: 3, d: { _id: 1001, hash: 'junk', phash: 'a-different-branch' } })
        p2p._recoverTicking = false
        p2p.recover()
    }
    assert.ok(applyCalls >= 2)
    assert.ok(!(honest.distrustUntil > now), 'an honest peer on the winning branch is never distrusted')
})

test('a local storage error is not blamed on the peer', () => {
    const honest = peer(1012)
    reset([honest])
    applyResult = (block, cb) => cb(new Error('mongo down'), block)
    tick(1500)
    for (let i = 0; i < 4; i++) {
        honest.deliver({ t: 3, d: { _id: 1001, hash: 'b', phash: 'head' } })
        p2p._recoverTicking = false
        p2p.recover()
    }
    assert.ok(applyCalls >= 2)
    assert.ok(!(honest.distrustUntil > now))
})

test('a real catch-up keeps the node paused until it is level', () => {
    const honest = peer(1040)
    reset([honest])
    head.timestamp = now - 130000
    tick(1500)
    let served = 0
    while (head._id < 1040) {
        assert.strictEqual(p2p.isCatchingUp(), true, 'paused at #' + head._id)
        honest.deliver({ t: 3, d: { _id: head._id + 1, hash: 'b' + (head._id + 1), phash: head.hash } })
        now += 400
        p2p._recoverTicking = false
        p2p.recover()
        assert.ok(++served < 100, 'the catch-up must make progress')
    }
    assert.strictEqual(p2p.recovering, false)
    assert.strictEqual(p2p.isCatchingUp(), false)
    assert.strictEqual(catchUps, 1, 'the grace period starts after a real catch-up')
})

test('a slow apply keeps the node paused', () => {
    const honest = peer(1012)
    reset([honest])
    applyResult = () => {} // never settles
    tick(1500)
    honest.deliver({ t: 3, d: { _id: 1001, hash: 'b', phash: 'head' } })
    now += 60000
    assert.strictEqual(p2p.isCatchingUp(), true)
})

test('a rollback always pauses the node', () => {
    reset([])
    p2p._rollbackPending = true
    assert.strictEqual(p2p.isCatchingUp(), true)
    p2p._rollbackPending = false
})

test('a badly signed vote is dropped while an unproven recovery is open', () => {
    const liar = peer(1012)
    reset([liar])
    tick(1500)
    assert.strictEqual(p2p.isCatchingUp(), true)
    now += 6000
    assert.ok(p2p.recovering)
    assert.strictEqual(p2p.isCatchingUp(), false)
    signatureOk = false
    sendVote(liar)
    assert.strictEqual(votes.length, 0, 'a forged vote must never be counted')
})

test('the supplier tag never reaches the stored block', () => {
    const honest = peer(1012)
    reset([honest])
    let keys
    applyResult = (block, cb) => { keys = JSON.stringify(block); cb(null, block) }
    tick(1500)
    honest.deliver({ t: 3, d: { _id: 1001, hash: 'b', phash: 'head' } })
    assert.strictEqual(keys, '{"_id":1001,"hash":"b","phash":"head"}')
})

console.log('\n' + (failed === 0 ? 'ALL PASS' : failed + ' FAILED') + ' (' + passed + ' passed, ' + failed + ' failed)')
process.exit(failed === 0 ? 0 : 1)
