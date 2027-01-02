// == Dryft fork (13,320,067): backups, confirming group, chain ID, freeze ==
// node test/dryft-fork.js

const assert = require('assert')
const secp256k1 = require('secp256k1')
const { randomBytes, createHash } = require('crypto')
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
const bs58 = require('base-x')(B58)
global.logr = { warn() {}, debug() {}, error() {}, info() {}, cons() {}, trace() {}, fatal() {}, perf() {} }
require.cache[require.resolve('../src/logger')] = { exports: global.logr }

const K = 13320067
function keyPair() {
    let priv
    do priv = randomBytes(32); while (!secp256k1.privateKeyVerify(priv))
    return { priv, pub: bs58.encode(Buffer.from(secp256k1.publicKeyCreate(priv))) }
}
const FIXED = ['brianphobos', 'tunnel', 'racecar']
const keys = {}
for (const n of FIXED) keys[n] = keyPair()

global.cache = { accounts: {}, leaders: {}, state: {} }
const realConfig = require('../src/config')
realConfig.history[K] = Object.assign({}, realConfig.history[K], {
    fixedLeaders: FIXED.map(n => ({ name: n, pub: keys[n].pub }))
})
global.config = realConfig.read(K)
global.p2p = { recovering: false }
global.consensus = { observer: false }
const chain = require('../src/chain')
global.chain = chain
const leaderHealth = require('../src/leaderHealth')
global.leaderHealth = leaderHealth

let passed = 0
let failed = 0
function test(name, fn) {
    try { fn(); console.log('  PASS: ' + name); passed++ } catch (e) { console.log('  FAIL: ' + name + ' — ' + e.message); failed++ }
}

// the real vote ranking at the halted head, plus teamhumble as a candidate
const RANK = {
    '2wagyu4ever': 20733438, fasolo97: 17648867, brianphobos: 16256500, wiljman76: 15810019,
    crypt0inf0: 11342585, tekraze786: 9786985, alloyxuast: 1703369, chisdealhd: 915187,
    tunnel: 23050, teamhumble: 99999999, extra1: 500, extra2: 400
}
const backupKeys = {}
function setup(over) {
    cache.accounts = {}
    cache.leaders = {}
    const r = Object.assign({}, RANK, over || {})
    for (const n of Object.keys(r)) {
        backupKeys[n] = backupKeys[n] || keyPair()
        cache.accounts[n] = { name: n, pub: 'p-' + n, pub_leader: backupKeys[n].pub, balance: 1, approves: [], node_appr: r[n] }
        cache.leaders[n] = 1
    }
    cache.accounts.racecar = { name: 'racecar', pub: 'p-racecar', balance: 0, approves: [], node_appr: 0 }
    leaderHealth.leaders = {}
    chain.getLatestBlock = () => ({ _id: K + 10 })
    chain.schedule = chain.minerSchedule({ _id: K + 5, hash: 'ab12cd34ef56' })
}

console.log('=== Dryft fork ===')

test('real config: Dryft rules are in the fork entry at 13,320,067', () => {
    delete require.cache[require.resolve('../src/config')]
    const fresh = require('../src/config')
    const e = fresh.history[K]
    assert.deepStrictEqual(e.fixedLeaders.map(l => l.name), FIXED)
    assert.strictEqual(e.chainId, 'dryft-1')
    assert.strictEqual(e.dryftBackups, 7)
    assert.strictEqual(e.committeeBackups, 1)
    assert.deepStrictEqual(e.frozenAccounts, ['teamhumble'])
    assert.strictEqual(fresh.activationHeight('jailEnabled'), K)
    delete require.cache[require.resolve('../src/config')]
})

test('schedule: only fixed leaders in the 5 slots, backups = top 7 other voted leaders', () => {
    setup()
    assert.deepStrictEqual([...new Set(chain.schedule.shuffle.map(l => l.name))].sort(), [...FIXED].sort())
    assert.deepStrictEqual(chain.schedule.backups.map(b => b.name),
        ['2wagyu4ever', 'fasolo97', 'wiljman76', 'crypt0inf0', 'tekraze786', 'alloyxuast', 'chisdealhd'])
})

test('teamhumble is frozen: never a backup even with the most votes', () => {
    setup()
    assert.ok(chain.isFrozen('teamhumble', K))
    assert.ok(!chain.isFrozen('teamhumble', K - 1))
    assert.strictEqual(chain.schedule.backups.findIndex(b => b.name === 'teamhumble'), -1)
})

test('votes move backups within slots 4-10; rank 11+ is not in line', () => {
    setup({ extra1: 30000000 })
    assert.strictEqual(chain.schedule.backups[0].name, 'extra1')
    assert.strictEqual(chain.schedule.backups.length, 7)
    assert.strictEqual(chain.schedule.backups.findIndex(b => b.name === 'chisdealhd'), -1)
    const ladder = chain.leaderLadder(K + 6)
    assert.strictEqual(ladder.length, 10)
    assert.deepStrictEqual(ladder.slice(0, 3).sort(), [...FIXED].sort())
    assert.deepStrictEqual(ladder.slice(3), chain.schedule.backups.map(b => b.name))
    assert.strictEqual(ladder.indexOf('chisdealhd'), -1)
})

test('a jailed leader leaves the backup slots and the next one moves up', () => {
    setup()
    leaderHealth.get('fasolo97').jail = { active: true, untilBlock: K + 1000, level: 1 }
    chain.schedule = chain.minerSchedule({ _id: K + 5, hash: 'ab12cd34ef56' })
    assert.strictEqual(chain.schedule.backups.findIndex(b => b.name === 'fasolo97'), -1)
    // rank 11 (extra1) moves into slot 10
    assert.strictEqual(chain.schedule.backups[6].name, 'extra1')
    assert.strictEqual(chain.schedule.backups.length, 7)
})

test('confirming group: fixed only until a backup is seen on chain', () => {
    setup()
    assert.deepStrictEqual(chain.dryftCommittee(K + 11), [...FIXED].sort())
})

test('confirming group: fixed + the highest-ranked backup seen in the last 100 blocks', () => {
    setup()
    leaderHealth.get('wiljman76').lastSeen = K + 5
    leaderHealth.get('crypt0inf0').lastSeen = K + 6
    assert.deepStrictEqual(chain.dryftCommittee(K + 11), [...FIXED, 'wiljman76'].sort())
    leaderHealth.get('2wagyu4ever').lastSeen = K + 8
    assert.deepStrictEqual(chain.dryftCommittee(K + 11), [...FIXED, '2wagyu4ever'].sort())
})

test('confirming group: a backup drops out after the window, or when skipped since', () => {
    setup()
    leaderHealth.get('wiljman76').lastSeen = K + 5
    leaderHealth.get('crypt0inf0').lastSeen = K + 50
    assert.deepStrictEqual(chain.dryftCommittee(K + 106), [...FIXED, 'crypt0inf0'].sort())
    // skipped since its last sign of life: out; the next online backup takes its place
    leaderHealth.get('crypt0inf0').lastBackupSkip = K + 60
    assert.deepStrictEqual(chain.dryftCommittee(K + 61), [...FIXED, 'wiljman76'].sort())
    assert.deepStrictEqual(chain.dryftCommittee(K + 106), [...FIXED].sort())
    leaderHealth.get('crypt0inf0').lastSeen = K + 70
    assert.deepStrictEqual(chain.dryftCommittee(K + 106), [...FIXED, 'crypt0inf0'].sort())
})

test('quorum: 3 of 4 with one backup, 3 of 3 with none', () => {
    const q = require('../src/consensusQuorum')
    assert.strictEqual(q.blockQuorum(4, 3), 3)
    assert.strictEqual(q.blockQuorum(3, 3), 3)
})

test('confirming group is a pure function of chain data (same on two nodes)', () => {
    setup()
    leaderHealth.get('tekraze786').lastSeen = K + 9
    const a = JSON.stringify(chain.dryftCommittee(K + 11))
    const snap = JSON.parse(JSON.stringify(leaderHealth.leaders))
    const sched = JSON.parse(JSON.stringify(chain.schedule))
    leaderHealth.leaders = snap
    chain.schedule = sched
    assert.strictEqual(JSON.stringify(chain.dryftCommittee(K + 11)), a)
})

test('leaderHealth: HEARTBEAT tx sets lastSeen, does not end a jail', () => {
    setup()
    leaderHealth.get('wiljman76').jail = { active: true, untilBlock: K + 500, level: 1 }
    leaderHealth.processBlock({ _id: K + 12, miner: 'brianphobos', txs: [{ type: 40, sender: 'wiljman76' }] }, chain.schedule)
    assert.strictEqual(leaderHealth.get('wiljman76').lastSeen, K + 12)
    assert.ok(leaderHealth.isJailed('wiljman76', K + 13))
})

test('leaderHealth: a backup skipped in line gets a miss; a fixed one at position > 0 does not', () => {
    setup()
    const b = { _id: K + 12, miner: 'fasolo97', skips: ['tunnel', 'brianphobos', 'racecar', '2wagyu4ever'], txs: [] }
    leaderHealth.processBlock(b, chain.schedule)
    assert.strictEqual(leaderHealth.get('2wagyu4ever').lastBackupSkip, K + 12)
    assert.strictEqual(leaderHealth.get('2wagyu4ever').streak, 1)
    assert.strictEqual(leaderHealth.get('brianphobos').streak, 0)
    assert.strictEqual(leaderHealth.get('fasolo97').lastSeen, K + 12)
})

test('leaderHealth: 30 backup misses in a row jail the backup', () => {
    setup()
    for (let i = 0; i < 30; i++)
        leaderHealth.processBlock({ _id: K + 20 + i, miner: 'fasolo97', skips: ['tunnel', 'brianphobos', 'racecar', '2wagyu4ever'], txs: [] }, chain.schedule)
    assert.ok(leaderHealth.isJailed('2wagyu4ever', K + 50))
})

test('chain ID: prefix only after the fork', () => {
    assert.strictEqual(chain.hashPrefixForHeight(K), '')
    assert.strictEqual(chain.hashPrefixForHeight(K + 1), 'dryft-1')
    assert.strictEqual(chain.networkId(), 'dryft-1')
})

test('chain ID: a block after the fork hashes differently from the same block on Avalon', () => {
    const blk = { _id: K + 1, phash: 'aa', timestamp: 1, txs: [], miner: 'brianphobos', dist: 1, burn: 0 }
    const dryft = chain.calculateHashForBlock(blk, true)
    const plain = createHash('sha256').update(JSON.stringify(blk)).digest('hex')
    assert.notStrictEqual(dryft, plain)
    const old = { _id: K, phash: 'aa', timestamp: 1, txs: [], miner: 'brianphobos', dist: 1, burn: 0 }
    assert.strictEqual(chain.calculateHashForBlock(old, true), createHash('sha256').update(JSON.stringify(old)).digest('hex'))
})

test('chain ID: the CLI signs with the Dryft prefix', () => {
    delete process.env.CHAIN_ID
    const cmds = require('../src/clicmds')
    const kp = keyPair()
    const tx = cmds.sign(bs58.encode(kp.priv), 'alice', JSON.stringify({ type: 3, data: { receiver: 'bob', amount: 1, memo: '' } }))
    const body = Object.assign({}, tx); delete body.hash; delete body.signature
    assert.strictEqual(tx.hash, createHash('sha256').update('dryft-1' + JSON.stringify(body)).digest('hex'))
    assert.notStrictEqual(tx.hash, createHash('sha256').update(JSON.stringify(body)).digest('hex'))
})

test('backup block: signed with its on-chain leader key is valid, other key refused', async () => {
    setup()
    chain.calculateHashForBlock = (b) => b.hash
    const mk = (miner, kp) => {
        const hash = createHash('sha256').update(miner).digest('hex')
        const sig = secp256k1.ecdsaSign(Buffer.from(hash, 'hex'), kp.priv).signature
        return { _id: K + 6, miner, hash, signature: bs58.encode(Buffer.from(sig)) }
    }
    const ok = await new Promise(rs => chain.isValidHashAndSignature(mk('wiljman76', backupKeys.wiljman76), rs))
    const bad = await new Promise(rs => chain.isValidHashAndSignature(mk('wiljman76', keyPair()), rs))
    const rank11 = await new Promise(rs => chain.isValidHashAndSignature(mk('extra2', backupKeys.extra2), rs))
    assert.strictEqual(ok, true); assert.strictEqual(bad, false); assert.strictEqual(rank11, false)
})

test('governance cannot change any Dryft rule', () => {
    cache.state = { 1: { committeeBackups: { effectiveBlock: K + 100, value: 0 }, chainId: { effectiveBlock: K + 100, value: 'x' } } }
    const c = realConfig.read(K + 200)
    assert.strictEqual(c.committeeBackups, 1)
    assert.strictEqual(c.chainId, 'dryft-1')
    cache.state = {}
})

test('teamhumble burn: balance to 0, and the leader votes his balance gave are taken back', () => {
    global.transaction = require('../src/transaction')
    const accts = {
        teamhumble: { name: 'teamhumble', balance: 3000, approves: ['wiljman76', 'fasolo97', 'x3'], bw: {v:5,t:0}, vt: {v:5,t:0} },
        wiljman76: { name: 'wiljman76', node_appr: 5000 },
        fasolo97: { name: 'fasolo97', node_appr: 1000 },
        x3: { name: 'x3', node_appr: 1000 }
    }
    const saved = { findOne: cache.findOne, updateOne: cache.updateOne, updateMany: cache.updateMany, insertOne: cache.insertOne }
    cache.findOne = (c, q, cb) => cb(null, accts[q.name] ? JSON.parse(JSON.stringify(accts[q.name])) : null)
    cache.insertOne = (c, doc, cb) => { accts[doc.name] = doc; cb() }
    cache.updateOne = (c, q, u, cb) => { Object.assign(accts[q.name], u.$set); cb() }
    cache.updateMany = (c, q, u, cb) => { for (const n of q.name.$in) accts[n].node_appr += u.$inc.node_appr; cb() }
    let res = null
    try { chain.applyHardfork({ _id: K + 1, timestamp: 77 }, (e, r) => { res = r }) }
    finally { Object.assign(cache, saved) }
    assert.ok(res, 'callback ran')
    assert.strictEqual(res.burned, 3000)
    assert.strictEqual(accts.teamhumble.balance, 0)
    assert.deepStrictEqual(accts.teamhumble.approves, [])
    assert.strictEqual(accts.wiljman76.node_appr, 4000)
    assert.strictEqual(accts.fasolo97.node_appr, 0)
    assert.strictEqual(accts.x3.node_appr, 0)
    assert.ok(accts.dryft, 'the same fork block creates the dryft account')
    assert.strictEqual(accts.dryft.balance, 0)
})

test('votes: only confirming-group members count toward a block (3 of 4, not 3 of 10)', () => {
    setup()
    leaderHealth.get('2wagyu4ever').lastSeen = K + 8
    const realConsensus = require('../src/consensus')
    const group = chain.dryftCommittee(K + 11)
    assert.deepStrictEqual(group, [...FIXED, '2wagyu4ever'].sort())
    // 1 fixed + 2 backups outside the group: only 1 counts, the block is not final
    assert.strictEqual(realConsensus.countedVotes(['brianphobos', 'fasolo97', 'wiljman76'], K + 11), 1)
    assert.strictEqual(realConsensus.countedVotes(['brianphobos', '2wagyu4ever', 'wiljman76'], K + 11), 2)
    assert.strictEqual(realConsensus.countedVotes(['brianphobos', 'tunnel', '2wagyu4ever'], K + 11), 3)
    // before the fork every vote counts as before
    assert.strictEqual(realConsensus.countedVotes(['a', 'b', 'c'], K - 5), 3)
})

test('network ID: a later entry that clears the chain ID does not make the build Avalon', () => {
    const hist = config.history
    const savedK = hist[K], had100 = Object.prototype.hasOwnProperty.call(hist, 100), saved100 = hist[100]
    hist[100] = { chainId: 'dryft-test' }
    hist[K] = Object.assign({}, savedK, { chainId: null })
    try { assert.strictEqual(chain.networkId(), 'dryft-test') } finally {
        hist[K] = savedK
        if (had100) hist[100] = saved100; else delete hist[100]
    }
    assert.strictEqual(chain.networkId(), 'dryft-1')
})

test('force-finalize relay: each signed proposal is relayed once (no mesh storm)', () => {
    const p2pReal = require('../src/p2p')
    assert.strictEqual(p2pReal.ffRelayOnce('sigA'), true)
    assert.strictEqual(p2pReal.ffRelayOnce('sigA'), false)
    assert.strictEqual(p2pReal.ffRelayOnce('sigB'), true)
    assert.strictEqual(p2pReal.ffRelayOnce(undefined), false)
})

test('force-finalize: a backup outside the group does not propose', () => {
    setup()
    leaderHealth.get('2wagyu4ever').lastSeen = K + 8
    const c = require('../src/consensus')
    assert.strictEqual(c.inDryftGroupOrNotDryft('2wagyu4ever', K + 11), true)
    assert.strictEqual(c.inDryftGroupOrNotDryft('fasolo97', K + 11), false)
    assert.strictEqual(c.inDryftGroupOrNotDryft('tunnel', K + 11), true)
    assert.strictEqual(c.inDryftGroupOrNotDryft('anyone', K - 5), true)
})

test('dryft account: in the fork entry, placeholder key refused at startup', () => {
    const e = realConfig.history[K]
    assert.strictEqual(e.dryftAccount.name, 'dryft')
    assert.deepStrictEqual(e.freeAccountCreators, ['dryft'])
    assert.strictEqual(e.dryftFee, 20)
    assert.ok(/invalid pub key/.test(chain.checkDryftAccounts()))
    const saved = e.dryftAccount
    e.dryftAccount = Object.assign({}, saved, { pub: keyPair().pub })
    try { assert.strictEqual(chain.checkDryftAccounts(), null) } finally { e.dryftAccount = saved }
})

test('dryft account: created at the first Dryft block with 0 balance, never overwritten', () => {
    const accts = {}
    const saved = { findOne: cache.findOne, insertOne: cache.insertOne }
    cache.findOne = (c, q, cb) => cb(null, accts[q.name] ? JSON.parse(JSON.stringify(accts[q.name])) : null)
    cache.insertOne = (c, doc, cb) => { accts[doc.name] = doc; cb() }
    try {
        const entry = { dryftAccount: { name: 'dryft', pub: 'PUBX', baseBwGrowth: 1000000 } }
        chain.createDryftAccount({ _id: K + 1, timestamp: 5 }, entry, () => {})
        assert.strictEqual(accts.dryft.balance, 0)
        assert.strictEqual(accts.dryft.pub, 'PUBX')
        assert.strictEqual(accts.dryft.baseBwGrowth, 1000000)
        accts.dryft.balance = 77
        chain.createDryftAccount({ _id: K + 1, timestamp: 6 }, { dryftAccount: { name: 'dryft', pub: 'OTHER' } }, () => {})
        assert.strictEqual(accts.dryft.balance, 77)
        assert.strictEqual(accts.dryft.pub, 'PUBX')
    } finally { Object.assign(cache, saved) }
})

test('free account creation: dtube before the fork, only dryft after it', () => {
    const savedF = config.freeAccountCreators, savedP = config.masterPowers
    try {
        delete config.freeAccountCreators
        delete config.masterPowers
        assert.strictEqual(chain.isFreeAccountCreator('dtube'), true)
        assert.strictEqual(chain.isFreeAccountCreator('dryft'), false)
        config.freeAccountCreators = ['dryft']
        config.masterPowers = false
        assert.strictEqual(chain.isFreeAccountCreator('dryft'), true)
        assert.strictEqual(chain.isFreeAccountCreator('dtube'), false)
        assert.strictEqual(chain.isFreeAccountCreator('brianphobos'), false)
        assert.strictEqual(realConfig.history[K].masterPowers, false)
    } finally { config.freeAccountCreators = savedF; config.masterPowers = savedP }
})

test('5% share: comes out of the master fee, total printed unchanged', () => {
    const eco = require('../src/economics')
    const before = { masterFee: 9 }
    const after = { masterFee: 9, dryftFee: 20, dryftAccount: { name: 'dryft' } }
    let totBefore = 0, totAfter = 0, dry = 0, gross = 0
    for (let i = 0; i < 500; i++) {
        const coins = 37 + (i * 53) % 400
        const a = eco.splitMasterFee(gross, coins, before)
        const b = eco.splitMasterFee(gross, coins, after)
        assert.strictEqual(a.dryft, 0)
        assert.strictEqual(a.total, b.total, 'same total printed')
        assert.ok(b.dryft <= b.total)
        totBefore += a.total; totAfter += b.total; dry += b.dryft; gross += coins
    }
    assert.strictEqual(totBefore, totAfter)
    assert.strictEqual(dry, Math.floor(gross / 20))
    // about 5% of rewards to dryft, about 6.1% left for dtube
    assert.ok(Math.abs(dry / gross - 0.05) < 0.001)
    assert.ok(Math.abs((totAfter - dry) / gross - (1 / 9 - 1 / 20)) < 0.002)
})

// async: a real signed transfer must pass the hash AND the bson round-trip
// check on Dryft (the bson check once hashed without the chain ID, which
// refused every transfer as "unserializable")
{
    global.transaction = require('../src/transaction')
    global.validate = require('../src/validate')
    chain.recentTxs = chain.recentTxs || {}
    const now = Date.now()
    const savedGLB = chain.getLatestBlock, savedSig = chain.isValidSignature, savedRB = chain.restoredBlocks
    chain.getLatestBlock = () => ({ _id: K + 10, timestamp: now })
    chain.restoredBlocks = 0
    p2p.recovering = false
    chain.isValidSignature = (u, t, h, sig, cb) => cb(false, 'STUB-SIG-REACHED')
    const cmds = require('../src/clicmds')
    const kp = keyPair()
    const mk = (chainId) => {
        const prev = process.env.CHAIN_ID
        process.env.CHAIN_ID = chainId
        try { return cmds.sign(bs58.encode(kp.priv), 'wiljman76', JSON.stringify({ type: 3, data: { receiver: 'fasolo97', amount: 1, memo: 'hi' } })) }
        finally { if (prev === undefined) delete process.env.CHAIN_ID; else process.env.CHAIN_ID = prev }
    }
    transaction.isValid(mk('dryft-1'), now, (ok, err) => {
        test('chain ID: a Dryft-signed transfer passes the hash and bson checks', () =>
            assert.strictEqual(err, 'STUB-SIG-REACHED'))
        transaction.isValid(mk(''), now, (ok2, err2) => {
            test('chain ID: the same transfer signed for Avalon is refused on Dryft', () =>
                assert.strictEqual(err2, 'invalid tx hash does not match'))
            chain.getLatestBlock = savedGLB; chain.isValidSignature = savedSig; chain.restoredBlocks = savedRB
        })
    })
}

setTimeout(() => {
    console.log('\n' + (failed ? failed + ' FAILED' : 'ALL PASS') + ' (' + passed + ' passed, ' + failed + ' failed)')
    process.exit(failed ? 1 : 0)
}, 300)
