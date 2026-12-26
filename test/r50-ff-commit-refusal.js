// == R50: a conflicting COMMIT must not stop force-finalize for good ==
// node test/r50-ff-commit-refusal.js
//
// _applyForceFinalize() refuses a winner that contradicts COMMIT evidence.
//   1. That evidence must be real: a vote signed for one block but labelled with
//      another height must not be filed under that other height.
//   2. A refusal must re-arm the round, or the height stays stuck with no timer.

const assert = require('assert')

global.config = {
    b58Alphabet: '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz',
    leaders: 5, consensusRounds: 2, blockTime: 3000, quorumMin: 3, forceFinalize: false,
    read: () => global.config
}
global.chain = {
    getLatestBlock: () => ({ _id: 0, hash: 'genesis', timestamp: 0 }),
    schedule: { shuffle: [] }, recentBlocks: [], roundFor: () => 0
}
global.logr = { debug() {}, cons() {}, warn() {}, error() {}, info() {}, fatal() {}, trace() {} }
global.p2p = { broadcast() {}, broadcastNotSent() {}, sockets: [] }
global.dao = {}

const consensus = require('../src/consensus')
const { COMMIT } = require('../src/consensusQuorum')
const LEADERS = ['l1', 'l2', 'l3', 'l4', 'l5']
consensus.activeLeaders = () => LEADERS
consensus.eligibleLeaders = () => LEADERS
consensus.tryNextStep = () => {}

let applied = 0
global.chain.validateAndAddBlock = () => { applied++ }

const X = { _id: 1, hash: 'x', miner: 'l2', timestamp: 1000 }
const Y = { _id: 1, hash: 'y', miner: 'l3', timestamp: 1001 }
const PREVIOUS = { _id: 0, hash: 'prev', miner: 'l1', timestamp: 500 }
const candidate = (block, commits) => ({ block, 0: [], [COMMIT]: commits || [] })
const commitFor = (block, height) => consensus.remoteRoundConfirm({
    d: { r: COMMIT, h: height, ts: Date.now(), b: { hash: block.hash, _id: block._id } }, s: { n: 'l3', s: 'sig' }
})

// Run fn with setTimeout captured, so that armed timers can be inspected and fired.
function withTimers(fn) {
    const real = global.setTimeout
    const timers = []
    global.setTimeout = (cb, ms) => { const t = { cb, ms, unref() {} }; timers.push(t); return t }
    try { fn(timers) } finally { global.setTimeout = real }
}
function reset(candidates) {
    consensus.possBlocks = candidates
    consensus.ffProposals = null
    consensus.finalizing = true
    consensus.resetVoteProofs()
    consensus._localFinalizedHeight = null
    consensus._localFinalizedHash = null
    applied = 0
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

test('a vote labelled with another height is not evidence at that height', () => {
    reset([candidate(PREVIOUS)])
    commitFor(PREVIOUS, 1)
    assert.strictEqual(consensus.possBlocks[0][COMMIT].length, 0, 'and it is not counted either')
    consensus.possBlocks = [candidate(X)]
    consensus._applyForceFinalize(1, candidate(X), 0)
    assert.strictEqual(applied, 1)
})

test('a vote labelled with its own height, or with none, still counts', () => {
    for (const height of [1, undefined]) {
        reset([candidate(X)])
        commitFor(X, height)
        assert.strictEqual(consensus.possBlocks[0][COMMIT].length, 1, 'height ' + height)
    }
})

test('a refusal for real conflicting evidence re-arms the round', () => {
    reset([candidate(X), candidate(Y, ['l3'])])
    const realSchedule = consensus.scheduleForceFinalize
    let scheduled = 0
    consensus.scheduleForceFinalize = () => { scheduled++ }
    try {
        withTimers(timers => {
            consensus._applyForceFinalize(1, consensus.possBlocks[0], 0)
            assert.strictEqual(applied, 0, 'the safety check still refuses')
            assert.strictEqual(consensus.finalizing, false)
            assert.strictEqual(timers.length, 1)
            timers[0].cb()
            assert.strictEqual(scheduled, 1)
        })
    } finally { consensus.scheduleForceFinalize = realSchedule }
})

test('a returning leader that COMMITted its own block does not block the quorum', () => {
    reset([candidate(X, ['l3', 'l4', 'l5']), candidate(Y, ['l2'])])
    consensus._applyForceFinalize(1, consensus.possBlocks[0], 0, ['l2', 'l3', 'l4', 'l5'])
    assert.strictEqual(applied, 1)
})

test('a competing block that may already be final is still refused', () => {
    // Two leaders COMMITted Y and two more have not been heard: 4 of 5 possible.
    reset([candidate(X), candidate(Y, ['l1', 'l2'])])
    withTimers(() => consensus._applyForceFinalize(1, consensus.possBlocks[0], 0, ['l3']))
    assert.strictEqual(applied, 0, 'commit signers plus unheard leaders')
    // Every supporter also COMMITted Y before it asked for X.
    reset([candidate(X), candidate(Y, ['l1', 'l2', 'l3', 'l4'])])
    withTimers(() => consensus._applyForceFinalize(1, consensus.possBlocks[0], 0, ['l1', 'l2', 'l3', 'l4']))
    assert.strictEqual(applied, 0, 'commit quorum')
})

test('R46: a vote is counted for the block the sender put first, not the best one we hold', () => {
    reset([candidate(Y)])
    consensus.getActiveLeaderKey = () => 'pub'
    consensus.ffProposals = { height: 1, proposals: { y: candidate(Y) }, respondents: {}, respondentTs: {} }
    const message = { t: 7, d: { height: 1, hashes: ['x', 'y'] }, s: { n: 'l4', s: 'sig' } }
    consensus.handleForceFinalizeProposal(message)
    assert.deepStrictEqual(consensus.ffProposals.respondents, {}, 'X is not known yet')
    consensus.possBlocks.push(candidate(X))
    consensus.handleForceFinalizeProposal(message)
    assert.deepStrictEqual(consensus.ffProposals.respondents, { l4: 'x' })
})

console.log('\n' + (failed === 0 ? 'ALL PASS' : failed + ' FAILED') + ' (' + passed + ' passed, ' + failed + ' failed)')
process.exit(failed === 0 ? 0 : 1)
