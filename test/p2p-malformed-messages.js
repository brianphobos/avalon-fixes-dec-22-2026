// == R42: a malformed P2P message must never throw out of the socket handler ==
// node test/p2p-malformed-messages.js
//
// `ws` emits 'message' synchronously from the socket's data event and the node
// installs no uncaughtException handler, so anything thrown while handling a
// frame ends the process. None of the frames below needs a key, a stake or an
// account. The real consensus, transaction and secp256k1 modules are used, so a
// throw here is the throw a live node would hit.

const assert = require('assert')
const crypto = require('crypto')
const secp256k1 = require('secp256k1')

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
const bs58 = require('base-x')(B58)
global.config = Object.assign(require('../src/config').read(0), { originHash: 'origin-hash' })

function keyPair() {
    let priv
    do priv = crypto.randomBytes(32)
    while (!secp256k1.privateKeyVerify(priv))
    return { priv: bs58.encode(priv), pub: bs58.encode(secp256k1.publicKeyCreate(priv)) }
}
const leader = keyPair()

global.logr = { info() {}, warn() {}, debug() {}, error() {}, cons() {}, trace() {}, fatal() {}, perf() {} }
require.cache[require.resolve('../src/logger')] = { exports: global.logr }
global.db = { collection: () => ({ findOne: () => Promise.resolve(null) }) }
global.cache = {
    accounts: {}, leaders: {}, state: {},
    rollback() {},
    findOne: (c, q, cb) => cb(null, null)
}
global.chain = {
    schedule: { shuffle: [{ name: 'leader1', pub_leader: leader.pub }] },
    recentBlocks: [], recentTxs: {}, restoredBlocks: 0,
    getLatestBlock: () => ({ _id: 100, hash: 'head', phash: 'prev', timestamp: Date.now() }),
    leaderLadder: () => ['leader1'],
    calculateHashForBlock: () => 'x',
    markCatchUp() {},
    getNewKeyPair: keyPair,
    isValidSignature: (u, t, h, s, cb) => cb(false)
}
process.env.NODE_OWNER = 'me'
process.env.NODE_OWNER_PUB = 'pub'
global.validate = require('../src/validate')
global.eco = {}
global.transaction = require('../src/transaction')
global.consensus = require('../src/consensus')
const p2p = global.p2p = require('../src/p2p.js')
p2p.generateNodeId()

function connect() {
    let onMessage
    const ws = {
        sent: [], closed: false, challengeHash: crypto.randomBytes(32).toString('hex'),
        send(m) { ws.sent.push(JSON.parse(m)) },
        close() { ws.closed = true },
        _socket: { remoteAddress: '127.0.0.1', remotePort: 1 },
        on(e, fn) { if (e === 'message') onMessage = fn },
        raw: (s) => onMessage(s),
        deliver: (m) => onMessage(JSON.stringify(m))
    }
    p2p.sockets = [ws]
    p2p.recovering = false
    consensus.processed = []
    p2p.messageHandler(ws)
    return ws
}

function hashed(tx) {
    return Object.assign({}, tx, {
        hash: crypto.createHash('sha256').update(JSON.stringify(tx)).digest('hex'), signature: 'abc'
    })
}
const rawTx = (type) => ({ type: type, data: {}, sender: 'someuser', ts: Date.now() })
const vote = (s) => ({ t: 6, s: s, d: { r: 0, ts: Date.now(), b: { hash: 'h' } } })
const ff = (s, d) => ({ t: 7, s: s, d: d || { height: 101, hashes: ['a'] } })

const single = {
    'NODE_STATUS before QUERY_NODE_STATUS': { t: 1, d: { sign: 'a' } },
    'handshake random that is not 32 bytes': { t: 0, d: { nodeId: 'x', random: 'zz' } },
    'handshake random that is empty': { t: 0, d: { nodeId: 'x', random: '' } },
    'vote with a short signature': vote({ n: 'leader1', s: 'abc' }),
    'vote with a non-base58 signature': vote({ n: 'leader1', s: '0OIl' }),
    'vote with an object signature': vote({ n: 'leader1', s: { a: 1 } }),
    'force-finalize with a short signature': ff({ n: 'leader1', s: 'abc' }),
    'force-finalize with a 64-byte garbage signature': ff({ n: 'leader1', s: bs58.encode(Buffer.alloc(64, 255)) }),
    'transaction with retired type 9': { t: 5, d: hashed(rawTx(9)) },
    'transaction with unknown type 9999': { t: 5, d: hashed(rawTx(9999)) }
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

console.log('=== R42: malformed P2P messages ===\n')

for (const name of Object.keys(single))
    test(name, () => {
        const before = p2p.handlerErrors
        connect().deliver(single[name])
        // Rejected by its own check, not just caught by the outer guard.
        assert.strictEqual(p2p.handlerErrors, before, 'reached the outer guard')
    })

test('every message type survives hostile payload shapes', () => {
    const values = [1, 'x', true, [], [null], {}, { _id: 101 }, { _id: 101, hash: 1 }, { _id: {}, hash: {} },
        { height: 101, hashes: [null, {}] }, { height: 'x' }, { nodeId: {}, random: {} }, { sign: {} },
        { sign: 'a', nodeId: 'x' }, { r: {}, ts: Date.now(), b: null }, { toString: 1 },
        { type: 3, data: null }, { type: 3, data: {}, sender: 'someuser', ts: 1, hash: 'a', signature: [[]] }]
    const signers = [undefined, null, {}, { n: 'leader1' }, { n: 'leader1', s: 'abc' }, { n: {}, s: {} }, { n: { toString: 1 }, s: 'a' }]
    for (let t = -1; t <= 11; t++)
        for (const d of values)
            for (const s of signers)
                try {
                    connect().deliver({ t: t, d: d, s: s })
                } catch (e) {
                    throw new Error(JSON.stringify({ t, d, s }) + ' threw ' + e.message)
                }
})

test('a deeply nested message does not overflow the stack', () => {
    const deep = '['.repeat(200000) + ']'.repeat(200000)
    connect().raw('{"t":7,"s":{"n":"leader1","s":"abc"},"d":{"height":101,"hashes":' + deep + '}}')
    connect().raw('{"t":5,"d":{"type":3,"sender":"someuser","ts":' + Date.now()
        + ',"hash":"a","signature":"b","data":{"a":' + deep + '}}}')
})

test('non-object frames are ignored', () => {
    for (const s of ['null', '1', '"x"', '[]', '{', '']) connect().raw(s)
})

test('a valid handshake still gets a signed status', () => {
    const ws = connect()
    const random = crypto.randomBytes(32).toString('hex')
    ws.deliver({ t: 0, d: { nodeId: 'other', random: random } })
    assert.strictEqual(ws.closed, false)
    assert.strictEqual(ws.sent.length, 1)
    assert.ok(secp256k1.ecdsaVerify(bs58.decode(ws.sent[0].d.sign), Buffer.from(random, 'hex'),
        bs58.decode(p2p.nodeId.pub)))
})

test('a correctly signed leader message still verifies, a tampered one does not', () => {
    process.env.NODE_OWNER = 'leader1'
    process.env.NODE_OWNER_PRIV = leader.priv
    const signed = consensus.signMessage({ t: 7, d: { height: 101, hashes: ['a'] } })
    process.env.NODE_OWNER = 'me'
    let ok = null
    consensus.verifySignature(JSON.parse(JSON.stringify(signed)), v => { ok = v })
    assert.strictEqual(ok, true)
    signed.d.height = 102
    consensus.verifySignature(signed, v => { ok = v })
    assert.strictEqual(ok, false)
})

test('an error raised after verification is not reported as a bad signature', () => {
    let calls = 0
    process.env.NODE_OWNER = 'leader1'
    const signed = consensus.signMessage({ t: 7, d: { height: 101 } })
    process.env.NODE_OWNER = 'me'
    assert.throws(() => consensus.verifySignature(signed, () => { calls++; throw new Error('downstream') }), /downstream/)
    assert.strictEqual(calls, 1, 'the callback must run exactly once')
})

console.log('\n' + (failed === 0 ? 'ALL PASS' : failed + ' FAILED') + ' (' + passed + ' passed, ' + failed + ' failed)')
process.exit(failed === 0 ? 0 : 1)
