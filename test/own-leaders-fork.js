// == Own-leaders fork (fixedLeaders at 13,320,067) ==
// node test/own-leaders-fork.js
//
// From the schedule generated right after block K = 13,320,067 the leader
// rotation is a fixed list from config.history instead of the vote ranking.
// These tests check the rule in isolation: lookup by height, the mid-epoch
// schedule anchor, the schedule and ladder contents, block signatures against
// the fork keys, and that governance cannot change the list.

const assert = require('assert')
const secp256k1 = require('secp256k1')
const { randomBytes, createHash } = require('crypto')

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
const bs58 = require('base-x')(B58)
global.logr = { warn() {}, debug() {}, error() {}, info() {}, cons() {}, trace() {}, fatal() {} }
require.cache[require.resolve('../src/logger')] = { exports: global.logr }

const K = 13320067
function keyPair() {
    let priv
    do priv = randomBytes(32); while (!secp256k1.privateKeyVerify(priv))
    return { priv, pub: bs58.encode(Buffer.from(secp256k1.publicKeyCreate(priv))) }
}
const names = ['brianphobos', 'tunnel', 'racecar', 'pranks', 'hotties']
const keys = {}
for (const n of names) keys[n] = keyPair()
const fixedList = names.map(n => ({ name: n, pub: keys[n].pub }))

global.cache = { accounts: {}, leaders: {}, state: {} }
const realConfig = require('../src/config')
// Use the real history, with test keys in place of the launch placeholders,
// plus a later fork that switches back to vote ranking.
realConfig.history[K] = { fixedLeaders: fixedList }
const BACK = 13500000
realConfig.history[BACK] = Object.assign({}, realConfig.history[BACK] || {}, { fixedLeaders: null })
global.config = realConfig.read(K)
global.p2p = { recovering: false }
global.consensus = { observer: false }

const chain = require('../src/chain')
global.chain = chain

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
async function testAsync(name, fn) {
    try {
        await fn()
        console.log('  PASS: ' + name)
        passed++
    } catch (e) {
        console.log('  FAIL: ' + name + ' — ' + e.message)
        failed++
    }
}

// Old vote-ranked leaders hold far more approval than the fixed list.
function setupAccounts() {
    cache.accounts = {}
    cache.leaders = {}
    const old = { '2wagyu4ever': 20.7e6, fasolo97: 17.6e6, brianphobos: 16.3e6, wiljman76: 15.8e6, crypt0inf0: 11.3e6, tunnel: 23050 }
    for (const n of Object.keys(old)) {
        cache.accounts[n] = { name: n, pub: 'p-' + n, pub_leader: 'l-' + n, balance: 1, approves: [], node_appr: old[n] }
        cache.leaders[n] = 1
    }
    for (const n of ['racecar', 'pranks', 'hotties'])
        cache.accounts[n] = { name: n, pub: 'p-' + n, balance: 0, approves: [], node_appr: 0 }
}

console.log('=== Own-leaders fork ===')

test('real config: the fork entry exists at 13,320,067 and holds the 3 accounts', () => {
    // read the file again without the test overrides
    delete require.cache[require.resolve('../src/config')]
    const fresh = require('../src/config')
    const list = fresh.history[K].fixedLeaders
    assert.deepStrictEqual(list.map(l => l.name), ['brianphobos', 'tunnel', 'racecar'])
    // brianphobos and tunnel keep their on-chain leader keys
    assert.strictEqual(list[0].pub, 'npBxNF3DQGGiJmKwpegpJhisQVwWj8DEBhbxmzwENX8j')
    assert.strictEqual(list[1].pub, 'sRbPMBQk1GW1QFoy2m9PDjK89Vna5GMfvKzbY3tuZ2v8')
    // placeholders are refused, so a node cannot launch with them
    assert.ok(/racecar/.test(chain.checkFixedLeaders(list)))
    delete require.cache[require.resolve('../src/config')]
})

test('fixedLeadersAt: null before K, the list from K, null after a fork clears it', () => {
    assert.strictEqual(chain.fixedLeadersAt(K - 1), null)
    assert.deepStrictEqual(chain.fixedLeadersAt(K).map(l => l.name), names)
    assert.deepStrictEqual(chain.fixedLeadersAt(13400000).map(l => l.name), names)
    assert.strictEqual(chain.fixedLeadersAt(BACK), null)
})

test('checkFixedLeaders accepts real keys, rejects duplicates and bad keys', () => {
    assert.strictEqual(chain.checkFixedLeaders(fixedList), null)
    assert.strictEqual(chain.checkFixedLeaders(null), null)
    assert.ok(chain.checkFixedLeaders([fixedList[0], fixedList[0]]))
    assert.ok(chain.checkFixedLeaders([{ name: 'x', pub: 'abc' }]))
    assert.ok(chain.checkFixedLeaders([]))
})

test('K is a schedule anchor even though it is mid-epoch', () => {
    assert.strictEqual(K % 5, 2)
    assert.ok(chain.isScheduleAnchor(K))
    assert.ok(!chain.isScheduleAnchor(K + 1))
    assert.ok(chain.isScheduleAnchor(13320070))
    assert.ok(chain.isScheduleAnchor(BACK))
})

test('scheduleAnchorFor: K for heads K..K+2, epoch start again from 13,320,070', () => {
    assert.strictEqual(chain.scheduleAnchorFor(K - 1), 13320065)
    assert.strictEqual(chain.scheduleAnchorFor(K), K)
    assert.strictEqual(chain.scheduleAnchorFor(K + 2), K)
    assert.strictEqual(chain.scheduleAnchorFor(13320070), 13320070)
    assert.strictEqual(chain.scheduleAnchorFor(13320074), 13320070)
})

test('persisted schedule anchored at K is restorable at head K', () => {
    const shuffle = [{ name: 'a' }]
    assert.ok(chain.persistedScheduleMatches(K, { anchor: K, schedule: { shuffle } }))
    assert.ok(!chain.persistedScheduleMatches(K, { anchor: 13320065, schedule: { shuffle } }))
})

test('minerSchedule(block K) uses only the fixed list with the fork keys', () => {
    setupAccounts()
    chain.getLatestBlock = () => ({ _id: K - 1 })
    const s = chain.minerSchedule({ _id: K, hash: 'ab12cd34ef56' })
    assert.strictEqual(s.shuffle.length, 5)
    assert.deepStrictEqual(s.shuffle.map(l => l.name).sort(), [...names].sort())
    for (const l of s.shuffle) assert.strictEqual(l.pub_leader, keys[l.name].pub)
})

test('minerSchedule(block K-1) is still vote-ranked (the fork is not retroactive)', () => {
    setupAccounts()
    chain.getLatestBlock = () => ({ _id: K - 2 })
    const s = chain.minerSchedule({ _id: K - 1, hash: 'ab12cd34ef56' })
    assert.deepStrictEqual(s.shuffle.map(l => l.name).sort(),
        ['2wagyu4ever', 'brianphobos', 'crypt0inf0', 'fasolo97', 'wiljman76'])
})

test('activeLeaderSet after K is the fixed list; standbys are empty', () => {
    setupAccounts()
    chain.getLatestBlock = () => ({ _id: K + 10 })
    assert.deepStrictEqual(chain.activeLeaderSet(K + 1).map(l => l.name), names)
    assert.deepStrictEqual(chain.standbyLeaderSet(), [])
})

test('ladder at K+1: old leaders are not backups, every fixed leader is', () => {
    setupAccounts()
    chain.getLatestBlock = () => ({ _id: K - 1 })
    chain.schedule = chain.minerSchedule({ _id: K, hash: 'ab12cd34ef56' })
    // the last blocks before the halt
    chain.recentBlocks = ['2wagyu4ever', 'fasolo97', 'crypt0inf0', 'fasolo97', 'brianphobos']
        .map((m, i) => ({ _id: K - 4 + i, miner: m }))
    const ladder = chain.leaderLadder(K + 1)
    assert.strictEqual(ladder[0], chain.schedule.shuffle[K % 5].name)
    assert.deepStrictEqual([...ladder].sort(), [...names].sort())
    for (const old of ['2wagyu4ever', 'fasolo97', 'crypt0inf0', 'wiljman76'])
        assert.strictEqual(ladder.indexOf(old), -1)
    // brianphobos mined the last block, so it is the first backup (unless scheduled)
    if (ladder[0] !== 'brianphobos') assert.strictEqual(ladder[1], 'brianphobos')
})

test('ladder before the fork is unchanged (recent miners only)', () => {
    chain.recentBlocks = ['2wagyu4ever', 'fasolo97', 'crypt0inf0']
        .map((m, i) => ({ _id: K - 3 + i, miner: m }))
    chain.schedule = { block: { _id: 13320065 }, shuffle: ['fasolo97', 'brianphobos', 'wiljman76', '2wagyu4ever', 'crypt0inf0'].map(n => ({ name: n })) }
    const ladder = chain.leaderLadder(K)
    assert.deepStrictEqual(ladder, ['brianphobos', 'crypt0inf0', 'fasolo97', '2wagyu4ever'])
})

test('3-name list: 5 slots filled by repeating, ladder holds the 3, quorum needs all 3', () => {
    const three = fixedList.slice(0, 3)
    const saved = realConfig.history[K]
    realConfig.history[K] = { fixedLeaders: three }
    try {
        setupAccounts()
        chain.getLatestBlock = () => ({ _id: K - 1 })
        chain.schedule = chain.minerSchedule({ _id: K, hash: 'ab12cd34ef56' })
        const slots = chain.schedule.shuffle.map(l => l.name)
        assert.strictEqual(slots.length, 5)
        assert.deepStrictEqual([...new Set(slots)].sort(), three.map(l => l.name).sort())
        chain.recentBlocks = ['2wagyu4ever', 'fasolo97', 'brianphobos'].map((m, i) => ({ _id: K - 2 + i, miner: m }))
        for (let h = K + 1; h <= K + 10; h++) {
            const ladder = chain.leaderLadder(h)
            assert.deepStrictEqual([...ladder].sort(), three.map(l => l.name).sort(), 'ladder at ' + h)
        }
        const q = require('../src/consensusQuorum')
        assert.strictEqual(q.blockQuorum(3, 3), 3)
        assert.strictEqual(q.blockQuorum(4, 3), 3)
        assert.strictEqual(q.blockQuorum(5, 3), 4)
    } finally {
        realConfig.history[K] = saved
    }
})

test('a later fork with a 4-name list takes over at its own height (adding a leader)', () => {
    const H4 = 13450002
    realConfig.history[H4] = { fixedLeaders: fixedList.slice(0, 4) }
    try {
        assert.strictEqual(chain.fixedLeadersAt(H4 - 1).length, 5)
        assert.strictEqual(chain.fixedLeadersAt(H4).length, 4)
        assert.ok(chain.isScheduleAnchor(H4))
        assert.strictEqual(chain.scheduleAnchorFor(H4 + 1), H4)
    } finally {
        delete realConfig.history[H4]
    }
})

function signedBlock(miner, signer, id) {
    const hash = createHash('sha256').update(miner + ':' + id).digest('hex')
    const sig = secp256k1.ecdsaSign(Buffer.from(hash, 'hex'), signer.priv).signature
    return { _id: id, miner, hash, signature: bs58.encode(Buffer.from(sig)) }
}
function checkSig(block) {
    chain.calculateHashForBlock = (b) => b.hash
    return new Promise(rs => chain.isValidHashAndSignature(block, rs))
}

(async () => {
    await testAsync('block signed by a fixed leader with its fork key is valid', async () => {
        assert.strictEqual(await checkSig(signedBlock('racecar', keys.racecar, K + 1)), true)
        assert.strictEqual(await checkSig(signedBlock('brianphobos', keys.brianphobos, K + 3)), true)
    })
    await testAsync('fixed leader signing with another key is refused', async () => {
        assert.strictEqual(await checkSig(signedBlock('racecar', keys.pranks, K + 1)), false)
    })
    await testAsync('an old leader cannot sign a block after the fork', async () => {
        const other = keyPair()
        assert.strictEqual(await checkSig(signedBlock('fasolo97', other, K + 1)), false)
    })
    await testAsync('before the fork the account leader key is used as before', async () => {
        let asked = null
        const orig = chain.isValidSignature
        chain.isValidSignature = (user, type, hash, sig, cb) => { asked = [user, type]; cb({ name: user }) }
        assert.strictEqual(await checkSig(signedBlock('fasolo97', keyPair(), K)), true)
        assert.deepStrictEqual(asked, ['fasolo97', null])
        chain.isValidSignature = orig
    })

    test('governance cannot override fixedLeaders', () => {
        cache.state = { 1: { fixedLeaders: { effectiveBlock: K + 100, value: [] } } }
        const c = realConfig.read(K + 200)
        assert.deepStrictEqual(c.fixedLeaders.map(l => l.name), names)
        cache.state = {}
    })

    console.log('\n' + (failed ? failed + ' FAILED' : 'ALL PASS') + ' (' + passed + ' passed, ' + failed + ' failed)')
    process.exit(failed ? 1 : 0)
})()
