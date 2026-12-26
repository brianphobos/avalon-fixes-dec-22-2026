// == R54: a stalled chain must reach a leader that was offline for the votes ==
// node test/r54-repeat-votes.js
//
// Votes were sent once. A leader that returned to a stalled chain never learned
// of them, and the chain stayed stopped with every leader online.

const assert = require('assert')
const crypto = require('crypto')
const secp256k1 = require('secp256k1')
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
const bs58 = require('base-x')(B58)

let now = 1800000000000
const RealDate = Date
global.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [now])) }
    static now() { return now }
}
let priv
do priv = crypto.randomBytes(32)
while (!secp256k1.privateKeyVerify(priv))
process.env.NODE_OWNER = 'l1'
process.env.NODE_OWNER_PRIV = bs58.encode(priv)
process.env.NODE_OWNER_PUB = bs58.encode(secp256k1.publicKeyCreate(priv))

global.config = {
    b58Alphabet: B58, leaders: 5, consensusRounds: 2, consensusSigVersion: 2,
    blockTime: 3000, quorumMin: 3, forceFinalize: false, read: () => global.config
}
let head = { _id: 0, hash: 'genesis', timestamp: 0 }
global.chain = { getLatestBlock: () => head, schedule: { shuffle: [] }, recentBlocks: [], roundFor: () => 0 }
global.logr = { debug() {}, cons() {}, warn() {}, error() {}, info() {}, fatal() {}, trace() {} }
let sent = []
global.p2p = { broadcast: (m) => sent.push(JSON.parse(JSON.stringify(m))), sockets: [] }

const consensus = require('../src/consensus')
consensus.activeLeaders = () => ['l1', 'l2', 'l3', 'l4', 'l5']
consensus.eligibleLeaders = consensus.activeLeaders
consensus.getActiveLeaderKey = () => process.env.NODE_OWNER_PUB
consensus.observer = false
consensus.tryNextStep = () => {}

const X = { _id: 1, hash: 'x', miner: 'l2', timestamp: 1000, txs: [], signature: 's' }
const Y = { _id: 1, hash: 'y', miner: 'l3', timestamp: 1001, txs: [], signature: 's' }
consensus.possBlocks = [{ block: X, 0: [], 1: [] }, { block: Y, 0: [], 1: [] }]

// Vote for X in both rounds, and never for Y.
consensus.endRound(0, X)
consensus.endRound(1, X)
assert.strictEqual(sent.length, 2)
sent = []

now += 60000
consensus.resendStalled()
assert.deepStrictEqual(sent.map(m => [m.d.r, m.d.b.hash]), [[0, 'x'], [1, 'x']], 'only votes already cast are repeated')
assert.deepStrictEqual(sent[0].d.b, X, 'the first one carries the block')
assert.deepStrictEqual(sent[1].d.b, { hash: 'x' })
assert.ok(sent.every(m => m.d.ts === now && m.d.h === 1), 'with a fresh time, or peers drop them')
for (const m of sent) {
    let valid = false
    consensus.verifySignature(m, ok => { valid = ok })
    assert.strictEqual(valid, true, 'and a valid signature')
}

sent = []
now += 1000
consensus.resendStalled()
assert.strictEqual(sent.length, 0, 'not more often than every two block times')

now += 60000
head = { _id: 1, hash: 'x', timestamp: now }
consensus.resendStalled()
assert.strictEqual(sent.length, 0, 'nothing is repeated for a decided height')

now += 60000
head = { _id: 0, hash: 'genesis', timestamp: 0 }
consensus.observer = true
consensus.resendStalled()
assert.strictEqual(sent.length, 0, 'an observer has no votes')

console.log('ALL PASS')
process.exit(0)
