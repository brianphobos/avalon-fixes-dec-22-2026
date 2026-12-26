// == R49: a web request must never end in an unhandled rejection ==
// node test/http-hostile-data.js
//
// The routes answer from `.then(onOk, onError)`. An exception inside `onOk` is
// not caught by `onError`: it becomes an unhandled rejection, which ends the
// process on Node >= 15. Two routes could be driven there by an ordinary GET.
// Every registered GET route is exercised with missing and odd documents.

const assert = require('assert')
const fs = require('fs')
const path = require('path')

global.config = require('../src/config').read(0)
global.logr = { info() {}, warn() {}, debug() {}, error() {}, cons() {}, trace() {}, fatal() {}, perf() {} }
require.cache[require.resolve('../src/logger')] = { exports: global.logr }
require.cache[require.resolve('../src/blocks')] = { exports: { isOpen: false } }
global.validate = require('../src/validate')

let findOne = () => null
let find = () => []
const cursor = () => {
    const c = { sort: () => c, limit: () => c, skip: () => c, project: () => c, toArray: () => Promise.resolve(find()) }
    return c
}
global.db = { collection: (name) => ({
    findOne: () => Promise.resolve(findOne(name)),
    find: cursor, aggregate: cursor, countDocuments: () => Promise.resolve(0)
}) }
global.chain = {
    getLatestBlock: () => ({ _id: 1, timestamp: 1 }), schedule: { shuffle: [] }, recentBlocks: [],
    activeLeaderSet: () => [], standbyLeaderSet: () => [], leaderLadder: () => []
}
global.p2p = { sockets: [], recovering: false }
global.consensus = { possBlocks: [], eligibleLeaders: () => [], qc: {}, localFinalityStatus: () => ({}) }
global.transaction = { pool: [], eventConfirmation: { on() {} } }
global.cache = { state: {}, accounts: {}, contents: {}, writerQueue: { queue: [] } }
global.leaderStats = { leaders: {} }
global.eco = { accountPrice: () => 1, history: [] }
global.rankings = {
    contents: { hot: [], trending: [] }, expireFactor: 1,
    types: { hot: { halfLife: 1, score: () => 0 }, trending: { halfLife: 1, score: () => 0 } }
}

const rejections = []
process.on('unhandledRejection', e => rejections.push(e))

const realSetInterval = global.setInterval
global.setInterval = (fn, ms) => { const t = realSetInterval(fn, ms); t.unref(); return t }

const routes = {}
const app = { get: (p, ...h) => { routes[p] = h[h.length - 1] }, post() {}, use() {} }
const dir = path.join(__dirname, '../src/http')
// Routes that need the network or an admin token are out of scope here.
const skip = ['oembed', 'opengraph', 'youtube', 'debug', 'logs', 'mineBlock', 'recover', 'addPeer', 'auth']
for (const d of fs.readdirSync(dir, { withFileTypes: true }))
    if (d.isDirectory() && skip.indexOf(d.name) === -1)
        require(path.join(dir, d.name)).init(app)

function response() {
    const res = { code: 200, body: undefined, done: false }
    res.status = c => { res.code = c; return res }
    res.send = b => { res.body = b; res.done = true; return res }
    res.json = res.send
    res.sendStatus = c => { res.code = c; res.done = true; return res }
    for (const k of ['set', 'setHeader', 'type', 'write', 'writeHead', 'end', 'header', 'on']) res[k] = () => res
    return res
}
const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(r => setImmediate(r)) }

async function request(route, params) {
    const res = response()
    try {
        await routes[route]({ params: params, query: {}, headers: {}, on() {} }, res)
    } catch (e) {
        // Express turns a synchronous throw into a 500; an async handler's
        // rejection reaches the process.
        if (routes[route].constructor.name === 'AsyncFunction') rejections.push(e)
    }
    await settle()
    return res
}

let passed = 0
let failed = 0
async function test(name, fn) {
    rejections.length = 0
    findOne = () => null
    find = () => []
    try {
        await fn()
        assert.deepStrictEqual(rejections.map(e => String(e && e.stack).split('\n').slice(0, 2).join(' ')), [])
        console.log('  PASS: ' + name)
        passed++
    } catch (e) {
        console.log('  FAIL: ' + name + ' — ' + e.message)
        failed++
    }
}

async function main() {
    console.log('=== R49: hostile or missing data behind web routes ===\n')

    await test('/feed/:username/:author/:link with a post that does not exist', async () => {
        findOne = c => c === 'accounts' ? { name: 'a', follows: ['b'] } : null
        const res = await request('/feed/:username/:author/:link', { username: 'a', author: 'x', link: 'y' })
        assert.deepStrictEqual(res.body, [])
    })
    for (const value of [1, true, {}, ['http://x']]) {
        const label = JSON.stringify(value)
        await test('/image/avatar with a non-text avatar ' + label, async () => {
            findOne = () => ({ name: 'a', json: { profile: { avatar: value } } })
            // Do not reach the network for the default picture.
            require('dns/promises').lookup = () => Promise.reject(new Error('offline'))
            await request('/image/avatar/:name/:size?', { name: 'a' })
        })
        await test('/image/cover with a non-text cover ' + label, async () => {
            findOne = () => ({ name: 'a', json: { profile: { cover_image: value } } })
            const res = await request('/image/cover/:name', { name: 'a' })
            assert.strictEqual(res.code, 404)
        })
    }

    const shapes = {
        'no documents': [() => null, () => []],
        'a bare document': [() => ({ _id: 1 }), () => []],
        'an account with odd profile data': [() => ({ _id: 1, name: 'a', follows: ['b'], json: { profile: 1 } }), () => []]
    }
    for (const label of Object.keys(shapes))
        for (const route of Object.keys(routes))
            await test(route + ' with ' + label, async () => {
                [findOne, find] = shapes[label]
                const params = {}
                for (const m of route.matchAll(/:(\w+)/g)) params[m[1]] = m[1] === 'filter' ? 'filter:limit=5' : '1'
                await request(route, params)
            })

    console.log('\n' + (failed === 0 ? 'ALL PASS' : failed + ' FAILED') + ' (' + passed + ' passed, ' + failed + ' failed)')
    process.exit(failed === 0 ? 0 : 1)
}
main()
