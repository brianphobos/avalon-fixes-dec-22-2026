// == R53: checking a block must not strip its hash and signature ==
// node test/r53-own-block-hash.js
//
// A block mined by this node is an instance of a class, which clone-deep does
// not copy. Recomputing its hash deleted `hash` and `signature` from the block
// itself: the producer then could not apply its own block.

const assert = require('assert')
const crypto = require('crypto')
const secp256k1 = require('secp256k1')
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
const bs58 = require('base-x')(B58)

global.config = { b58Alphabet: B58, blockHashSerialization: 2, leaders: 5, blockTime: 3000, read: () => global.config }
global.logr = { debug() {}, cons() {}, warn() {}, error() {}, info() {}, fatal() {}, trace() {} }
require.cache[require.resolve('../src/logger')] = { exports: global.logr }
let priv
do priv = crypto.randomBytes(32)
while (!secp256k1.privateKeyVerify(priv))
process.env.NODE_OWNER_PRIV = bs58.encode(priv)

const chain = require('../src/chain')
const unsigned = { _id: 7, phash: 'parent', timestamp: 1000, txs: [{ type: 0, hash: 't' }], miner: 'me', skips: ['other'], dist: 1 }
const own = chain.hashAndSignBlock(unsigned)
const received = JSON.parse(JSON.stringify(own))
const before = JSON.stringify(own)

assert.notStrictEqual(own.constructor, Object, 'a self-mined block is a class instance')
assert.strictEqual(chain.calculateHashForBlock(own, true), received.hash)
assert.strictEqual(JSON.stringify(own), before, 'the own block is unchanged')
assert.strictEqual(chain.calculateHashForBlock(own, true), received.hash, 'and can be checked again')
assert.strictEqual(chain.calculateHashForBlock(received, true), received.hash, 'peers compute the same hash')

console.log('ALL PASS')
process.exit(0)
