// Dryft HEARTBEAT (type 40). A backup leader's node sends it every ~90 s to
// prove on-chain that it is online; leaderHealth records the block that holds
// it as the backup's `lastSeen`. It changes no account state, is signed with
// the leader key, and only exists from the Dryft fork on. It does NOT end a
// jail (ENABLE_NODE does, as before).
module.exports = {
    fields: [],
    validate: (tx, ts, legitUser, cb) => {
        const head = chain.getLatestBlock()._id
        if (!chain.fixedLeadersAt(head)) return cb(false, 'heartbeat is only valid on Dryft')
        if (!legitUser || !legitUser.pub_leader) return cb(false, 'heartbeat needs a leader key')
        cb(true)
    },
    execute: (tx, ts, cb) => cb(true)
}
