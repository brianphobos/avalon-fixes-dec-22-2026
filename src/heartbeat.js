// Dryft: automatic HEARTBEAT sender for backup leaders (slots 4..10).
//
// A backup only joins the confirming group while a block in the last
// `heartbeatWindow` blocks holds its HEARTBEAT (or it made a block). The node
// sends one every HEARTBEAT_MS (default 90 s = 30 blocks) while it is listed
// as a backup in the current schedule. Signed with the leader key; changes no
// account state. Set HEARTBEAT=0 to turn it off on a node.
const crypto = require('crypto')
const secp256k1 = require('secp256k1')

const heartbeat = {
    timer: null,
    lastSentAt: 0,
    intervalMs: () => {
        const v = parseInt(process.env.HEARTBEAT_MS, 10)
        return Number.isFinite(v) && v >= 3000 ? v : 90000
    },
    shouldSend: () => {
        if (process.env.HEARTBEAT === '0') return false
        const owner = process.env.NODE_OWNER
        if (!owner || !process.env.NODE_OWNER_PRIV) return false
        const head = chain.getLatestBlock()
        if (!head || !chain.fixedLeadersAt(head._id)) return false
        const backups = chain.schedule && chain.schedule.backups
        return Array.isArray(backups) && backups.some(b => b && b.name === owner)
    },
    build: (now) => {
        const bs58 = require('base-x')(config.b58Alphabet)
        const tx = { type: 40, data: {}, sender: process.env.NODE_OWNER, ts: now }
        const prefix = chain.hashPrefixForHeight(chain.getLatestBlock()._id + 1)
        tx.hash = crypto.createHash('sha256').update(prefix + JSON.stringify(tx)).digest('hex')
        const sig = secp256k1.ecdsaSign(Buffer.from(tx.hash, 'hex'), bs58.decode(process.env.NODE_OWNER_PRIV))
        tx.signature = bs58.encode(sig.signature)
        return tx
    },
    tick: () => {
        try {
            if (!heartbeat.shouldSend()) return
            if (typeof p2p !== 'undefined' && p2p.recovering) return
            if (transaction.isPoolFull && transaction.isPoolFull()) return
            const tx = heartbeat.build(Date.now())
            transaction.isValid(tx, Date.now(), (ok, err) => {
                if (!ok) return logr.debug('heartbeat not sent: ' + err)
                p2p.broadcast({ t: 5, d: tx })
                transaction.addToPool([tx])
                heartbeat.lastSentAt = Date.now()
                logr.debug('heartbeat sent for ' + tx.sender)
            })
        } catch (e) {
            logr.warn('heartbeat failed', e && e.message)
        }
    },
    start: () => {
        if (heartbeat.timer) return
        // first one soon after start, then on the interval
        setTimeout(heartbeat.tick, 15000)
        heartbeat.timer = setInterval(heartbeat.tick, heartbeat.intervalMs())
    }
}

module.exports = heartbeat
