// == R52: only blocks being applied may keep a node out of production ==
// node test/r52-catch-up-gate.js
//
// R43 stops a false head claim from STARTING a recovery. Once a genuine
// catch-up has started, `recovering` still stays set for as long as any peer
// claims a plausible higher head, so a silent peer that keeps reconnecting could
// hold the node there. Mining and voting use p2p.isCatchingUp() instead.

const assert = require('assert')

const RealDate = Date
let now = 1800000000000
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
let catchUps = 0
let hangApply = false
global.chain = {
    schedule: { shuffle: [] }, recentBlocks: [],
    getLatestBlock: () => head,
    leaderLadder: () => [],
    markCatchUp: () => { catchUps++ },
    getNewKeyPair: () => ({ pub: 'pub', priv: 'priv' }),
    validateAndAddBlock: (block, revalidate, cb) => {
        if (hangApply) return
        head = { _id: block._id, hash: block.hash, timestamp: head.timestamp + 3000 }
        cb(null, block)
    }
}
global.logr = { info() {}, warn() {}, debug() {}, error() {}, cons() {}, trace() {}, fatal() {} }
require.cache[require.resolve('../src/logger')] = { exports: global.logr }
global.cache = { rollback() {} }
global.events = { emit() {} }
global.dao = { resetID() {} }
global.daoMaster = { resetID() {} }
let votes = 0
let signatureOk = true
global.consensus = {
    processed: [], queue: [], maxQueueSize: 10, possBlocks: [],
    verifySignature: (m, cb) => cb(signatureOk),
    round: (r, b, cb) => { if (cb) cb(1) },
    remoteRoundConfirm: () => { votes++ }
}

const p2p = require('../src/p2p.js')
global.p2p = p2p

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
    head = { _id: 1000, hash: 'b1000', timestamp: now - 10000 }
    p2p.sockets = peers
    p2p.recovering = false
    p2p.recoveringBlocks = []
    p2p.recoveredBlocks = {}
    p2p.pendingRequests = null
    p2p.applyingBlocks = null
    p2p._recoverTicking = false
    p2p.recoveryProgress = false
    p2p.lastRecoveredAt = 0
    p2p.unprovenUntil = 0
    p2p.unprovenCooldownUntil = 0
    votes = 0
    signatureOk = true
    catchUps = 0
    hangApply = false
}
let sig = 0
const sendVote = (ws) =>
    ws.deliver({ t: 6, s: { n: 'leader', s: 'sig' + (++sig) }, d: { r: 1, ts: now, b: { hash: 'h' } } })
const serve = (ws) =>
    ws.deliver({ t: 3, d: { _id: head._id + 1, hash: 'b' + (head._id + 1), phash: head.hash, txs: [] } })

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

test('a silent peer that keeps reconnecting cannot extend a finished catch-up', () => {
    const honest = peer(1003)
    reset([honest])
    p2p.recover()
    serve(honest)
    assert.strictEqual(head._id, 1001)
    assert.strictEqual(p2p.isCatchingUp(), true, 'a real catch-up pauses the node')
    let paused = 0
    let recovering = 0
    for (let s = 0; s < 600; s++) {
        now += 1000
        head = Object.assign({}, head, { timestamp: now - 1000 })
        if (s % 30 === 0) p2p.sockets = [peer(head._id + 4)]
        p2p._recoverTicking = false
        p2p.recover()
        if (p2p.recovering) recovering++
        if (p2p.isCatchingUp()) paused++
    }
    assert.ok(recovering > 500, 'the attack keeps `recovering` set (' + recovering + 's)')
    assert.ok(paused <= 10, 'paused for ' + paused + 's out of 600s')
    votes = 0
    sendVote(p2p.sockets[0])
    assert.strictEqual(votes, 1, 'and votes are processed')
})

test('a real catch-up pauses the node until it is level', () => {
    const honest = peer(1040)
    reset([honest])
    head.timestamp = now - 130000
    p2p.recover()
    let served = 0
    while (head._id < 1040) {
        assert.strictEqual(p2p.isCatchingUp(), true, 'paused at #' + head._id)
        serve(honest)
        now += 400
        p2p._recoverTicking = false
        p2p.recover()
        assert.ok(++served < 100, 'the catch-up must make progress')
    }
    assert.strictEqual(p2p.recovering, false)
    assert.strictEqual(p2p.isCatchingUp(), false)
    assert.strictEqual(catchUps, 1, 'and the grace period starts once')
})

test('a recovery that applied nothing does not start the grace period', () => {
    const liar = peer(1003)
    reset([liar])
    p2p.recover()
    assert.ok(p2p.recovering)
    p2p.sockets = []
    p2p.sockets = [peer(1000)]
    p2p._recoverTicking = false
    p2p.recover()
    assert.strictEqual(p2p.recovering, false)
    assert.strictEqual(catchUps, 0)
})

test('a slow apply and a rollback keep the node paused', () => {
    const honest = peer(1003)
    reset([honest])
    hangApply = true
    p2p.recover()
    serve(honest)
    now += 60000
    assert.strictEqual(p2p.isCatchingUp(), true, 'slow apply')
    reset([])
    p2p._rollbackPending = true
    assert.strictEqual(p2p.isCatchingUp(), true, 'rollback')
    p2p._rollbackPending = false
    assert.strictEqual(p2p.isCatchingUp(), false)
})

test('a badly signed vote is never counted while a recovery is open', () => {
    const liar = peer(1003)
    reset([liar])
    p2p.recover()
    p2p.isCatchingUp()
    now += 6000
    assert.ok(p2p.recovering)
    assert.strictEqual(p2p.isCatchingUp(), false)
    signatureOk = false
    sendVote(liar)
    assert.strictEqual(votes, 0)
})

console.log('\n' + (failed === 0 ? 'ALL PASS' : failed + ' FAILED') + ' (' + passed + ' passed, ' + failed + ' failed)')
process.exit(failed === 0 ? 0 : 1)
