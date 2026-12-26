// Read-only: lists every stop in the chain and who was missing before it.
const fs = require('fs'), BSON = require('bson')
const dir = process.argv[2], GAP = 120, L = 5
const fd = fs.openSync(dir + '/blocks.bson', 'r'), size = fs.fstatSync(fd).size
const buf = Buffer.alloc(1 << 26); let have = 0, pos = 0
let ring = [], stops = [], cur = {}, total = 0, first = 0, last = null
const day = t => new Date(t).toISOString().slice(0, 16).replace('T', ' ')
function onBlock(b) {
    if (last && b._id > 1) {
        const gap = (b.timestamp - last.timestamp) / 1000
        if (gap > GAP) stops.push({ h: last._id, t: last.timestamp, gap, ring: ring.slice(), next: [] })
    }
    const s = stops[stops.length - 1]
    if (s && s.next.length < 10) s.next.push(b.miner)
    // consecutive own turns missed, reset when the leader makes a block
    if (b.missedBy) { const m = cur[b.missedBy] = cur[b.missedBy] || { n: 0, from: b._id }; m.n++ }
    delete cur[b.miner]
    ring.push({ m: b.miner, x: b.missedBy, out: Object.entries(cur).filter(e => b._id - e[1].from < 28800).map(e => [e[0], e[1].n]) })
    if (ring.length > 10) ring.shift()
    if (!first && b._id === 1) first = b.timestamp
    last = b; total++
}
while (pos < size || have) {
    const n = fs.readSync(fd, buf, have, buf.length - have, pos); pos += n; have += n
    let o = 0
    while (have - o >= 4) {
        const len = buf.readInt32LE(o)
        if (len < 5 || len > buf.length) throw new Error('bad block size at ' + (pos - have + o))
        if (have - o < len) break
        const d = BSON.deserialize(buf.subarray(o, o + len), { promoteBuffers: true })
        onBlock({ _id: d._id, timestamp: d.timestamp, miner: d.miner, missedBy: d.missedBy }); o += len
    }
    buf.copy(buf, 0, o, have); have -= o
    process.stderr.write('\r' + Math.round(100 * pos / size) + '%')
    if (!n) break
}
const down = r => r.length ? r[r.length - 1].out : []
const line = s => [s.h, day(s.t), s.gap === null ? 'still stopped' : (s.gap / 3600).toFixed(1) + 'h',
    'miners before: ' + [...new Set(s.ring.map(r => r.m))].join(','),
    'already missing: ' + (down(s.ring).map(e => e[0] + ' x' + e[1]).join(',') || 'nobody'),
    'back after: ' + [...new Set(s.next)].join(',')].join(' | ')
console.log('\nblocks ' + total + ', last #' + last._id + ' at ' + day(last.timestamp) + ' UTC')
stops.push({ h: last._id, t: last.timestamp, gap: null, ring, next: [] })
const by = {}
for (const s of stops) { const y = day(s.t).slice(0, 4); by[y] = by[y] || { n: 0, h: 0, jail: 0, big: 0 }; by[y].n++; by[y].h += (s.gap || 0) / 3600
    if (s.gap === null || s.gap > 3600) by[y].big++
    if (down(s.ring).some(e => e[1] >= 30)) by[y].jail++ }
console.log('year: stops over 2 min / over 1 hour / hours stopped / stops where someone had already missed 30+ turns')
for (const y in by) console.log(y + ': ' + by[y].n + ' / ' + by[y].big + ' / ' + by[y].h.toFixed(0) + ' / ' + by[y].jail)
console.log('\nLONGEST 25'); stops.slice(0, -1).sort((a, b) => b.gap - a.gap).slice(0, 25).forEach(s => console.log(line(s)))
console.log('\nLATEST 25'); stops.slice(-25).forEach(s => console.log(line(s)))
console.log('\nLAST 10 BLOCKS: ' + ring.map(r => r.m + (r.x ? '(missed ' + r.x + ')' : '')).join(' '))
