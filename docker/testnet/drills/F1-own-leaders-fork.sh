#!/bin/bash
# F1 — own-leaders fork (fixedLeaders), the 13,320,067 relaunch rehearsed on the
# drill net.
#
# 1. The drill net runs with vote-ranked leaders miner1..miner5.
# 2. Two accounts with no balance and no leader key are created (fork4, fork5),
#    like racecar/pranks/hotties on mainnet.
# 3. miner1..miner4 stop: the chain halts at head H (like 13,320,067).
# 4. A fork file sets fixedLeaders at H = miner5, standby1, standby2 (existing
#    leader keys, like brianphobos/tunnel) + fork4, fork5 (fresh keys only in
#    the fork config). The five start with the fork, a full PEERS mesh, and
#    fork4/fork5 sync from block 0 (so they replay the fork too).
# 5. The bootstrap keeps the old rules (never upgraded) and is peered by fork5.
#
# Checks: the chain resumes, only fixed leaders produce, fork4/fork5 produce,
# all five agree on the hashes, the old node stays at H; then two fixed leaders
# drop together, come back, and finally all five restart at once.
#
# Needs the drill net running (docker compose ... -f docker-compose.drills.yml up -d)
# and setup finished. Extra compose files (e.g. a local image) via EXTRA_COMPOSE.

set -uo pipefail
cd "$(dirname "$0")/.."
C="docker compose -p avalon-drills -f docker-compose.yml -f docker-compose.drills.yml -f docker-compose.drills-own-leaders.yml ${EXTRA_COMPOSE:-}"
FIXED=(miner5 standby1 standby2 fork4 fork5)
OLD=(miner1 miner2 miner3 miner4)
B=avalon-drills-bootstrap
# helper with the shared key volume and the CLI (the bootstrap has no such volume)
S=avalon-drills-f1tools
MASTER_PRIV=34EpMEDFJwKbxaF7FhhLyEe3AhpM4dwHMLVfs4JyRto5
FAILS=0
log() { echo "[$(date +%H:%M:%S)] $*"; }
ok() { echo "[PASS] $*"; }
bad() { echo "[FAIL] $*"; FAILS=$((FAILS+1)); }
api() { docker exec "avalon-drills-$1" curl -s -m 5 "localhost:3001/$2" 2>/dev/null; }
height() { api "$1" count | jq -r '.count // 0' 2>/dev/null || echo 0; }
bhash() { api "$1" "block/$2" | jq -r '.hash // empty' 2>/dev/null; }
bminer() { api "$1" "block/$2" | jq -r '.miner // empty' 2>/dev/null; }
wait_height() { # node target timeout_s
    local t=0
    while [ "$(height "$1")" -lt "$2" ] && [ $t -lt "$3" ]; do sleep 3; t=$((t+3)); done
    [ "$(height "$1")" -ge "$2" ]
}
stop_int() { for n in "$@"; do docker kill -s INT "avalon-drills-$n" >/dev/null 2>&1; done
    for n in "$@"; do for i in $(seq 1 30); do
        docker ps --format '{{.Names}}' | grep -qx "avalon-drills-$n" || break; sleep 2; done; done; }
old_consistent() { # the old-rules node may follow blocks that are valid under both
    # rule sets (made by a leader in both lists), but must never hold a different one
    local oh; oh=$(height bootstrap); local h
    for h in $(seq "$H" "$oh"); do
        [ "$(bhash bootstrap "$h")" = "$(bhash "${FIXED[0]}" "$h")" ] || { echo "old node differs at $h"; return 1; }
    done
    echo "old node at $oh (H=$H), every block identical to the fork chain"
    return 0
}
agree_at() { # height nodes...
    local h=$1; shift; local ref=""; local n
    for n in "$@"; do
        local x; x=$(bhash "$n" "$h")
        [ -z "$x" ] && { echo "no block $h on $n"; return 1; }
        [ -z "$ref" ] && ref=$x
        [ "$x" != "$ref" ] && { echo "hash differs at $h on $n"; return 1; }
    done
    return 0
}

log "== Phase 1: vote-ranked net =="
docker rm -f $S >/dev/null 2>&1
$C run -d --no-deps --name $S --entrypoint sleep setup infinity >/dev/null || { echo "cannot start helper"; exit 1; }
trap 'docker rm -f $S >/dev/null 2>&1' EXIT
docker exec $S test -f /avalon/config/testnet-keys/.env || { echo "setup not finished"; exit 1; }
H0=$(height bootstrap); wait_height bootstrap $((H0+10)) 120 || { echo "net not producing"; exit 1; }
api bootstrap schedule | jq -c '[.shuffle[].name]' 2>/dev/null

log "== Phase 2: create fork4/fork5 (no balance, no leader key) =="
docker exec $S rm -f /avalon/config/testnet-keys/fork-leaders.json 2>/dev/null
for n in fork4 fork5; do
    owner=$(docker exec $S node src/cli.js keypair)
    leader=$(docker exec $S node src/cli.js keypair)
    opub=$(echo "$owner" | jq -r .pub)
    docker exec $S node src/cli.js account "$opub" "$n" -A http://bootstrap:3001 -K $MASTER_PRIV -M dtube >/dev/null
    # the node runs with the LEADER key; testnet-miner.sh reads <name>.json
    echo "$leader" | jq --arg n "$n" '{name:$n, pub:.pub, priv:.priv}' \
        | docker exec -i $S sh -c "cat > /avalon/config/testnet-keys/$n.json"
done
sleep 12
for n in fork4 fork5; do
    acc=$(api bootstrap "account/$n")
    [ "$(echo "$acc" | jq -r .name)" = "$n" ] && [ "$(echo "$acc" | jq -r '.pub_leader // "none"')" = "none" ] \
        && ok "$n exists with no leader key" || bad "$n not created: $acc"
done

log "== Phase 3: old leaders stop, chain halts =="
stop_int "${OLD[@]}"
sleep 45
H=$(height bootstrap); sleep 15
[ "$(height bootstrap)" = "$H" ] && ok "chain halted at H=$H (H%5=$((H%5)))" || bad "chain still moving after old leaders stopped"
stop_int miner5 standby1 standby2
for n in miner5 standby1 standby2; do docker start "avalon-drills-$n" >/dev/null 2>&1; done
sleep 1; stop_int miner5 standby1 standby2   # ensure clean SIGINT exit happened once more

log "== Phase 4: fork file at H, start the five fixed leaders =="
leaders='[]'
for n in "${FIXED[@]}"; do
    pub=$(docker exec $S cat "/avalon/config/testnet-keys/$n.json" | jq -r .pub)
    [ -n "$pub" ] && [ "$pub" != null ] || { echo "no key for $n"; exit 1; }
    leaders=$(echo "$leaders" | jq --arg n "$n" --arg p "$pub" '. + [{name:$n, pub:$p}]')
done
jq -n --argjson h "$H" --argjson l "$leaders" '{height:$h, leaders:$l}' \
    | docker exec -i $S sh -c "cat > /avalon/config/testnet-keys/fork-leaders.json"
docker exec $S cat /avalon/config/testnet-keys/fork-leaders.json | jq -c '[.height, [.leaders[].name]]'
$C up -d --no-build "${FIXED[@]}" 2>&1 | grep -v "^ *Container.*Running" | tail -6
if wait_height miner5 $((H+60)) 420; then ok "chain resumed: miner5 at $(height miner5)"; else bad "chain did not resume (miner5 at $(height miner5), H=$H)"; fi
for n in fork4 fork5; do wait_height $n $((H+60)) 240 || bad "$n not synced ($(height $n))"; done
T=$((H+55))
agree_at $T "${FIXED[@]}" && ok "all five agree at block $T" || bad "disagreement at $T"
outside=0; f4=0; f5=0
for h in $(seq $((H+1)) $((H+55))); do
    m=$(bminer miner5 $h)
    case " ${FIXED[*]} " in *" $m "*) ;; *) outside=$((outside+1)); echo "  block $h by $m";; esac
    [ "$m" = fork4 ] && f4=$((f4+1)); [ "$m" = fork5 ] && f5=$((f5+1))
done
[ $outside -eq 0 ] && ok "blocks H+1..H+55 all by fixed leaders" || bad "$outside blocks by non-fixed leaders"
[ $f4 -gt 0 ] && [ $f5 -gt 0 ] && ok "fork4 made $f4, fork5 made $f5 blocks with config-only keys" || bad "fork4=$f4 fork5=$f5"
log "miners H-2..H+6: $(for h in $(seq $((H-2)) $((H+6))); do printf '%s ' "$(bminer miner5 $h)"; done)"
api miner5 schedule | jq -c '[.shuffle[].name]' 2>/dev/null
old_consistent && ok "old-rules node did not fork" || bad "old-rules node forked"
docker ps --format '{{.Names}}' | grep -qx $B && ok "old node still running" || bad "old node crashed"

log "== Phase 5: two fixed leaders drop together =="
D0=$(height miner5)
stop_int fork4 fork5
sleep 90
D1=$(height miner5)
log "with 3 of 5: $D0 -> $D1 in 90 s"
[ "$D1" -gt $((D0+5)) ] && ok "chain kept going with 3 of 5 ($((D1-D0)) blocks)" || echo "[INFO] chain stopped with 3 of 5 ($D0 -> $D1)"
$C up -d --no-build fork4 fork5 >/dev/null 2>&1
if wait_height miner5 $((D1+40)) 300; then ok "chain advancing after both returned ($(height miner5))"; else bad "chain stuck after both returned ($(height miner5))"; fi
sleep 20
T=$(( $(height miner5) - 3 ))
agree_at $T "${FIXED[@]}" && ok "all five agree at $T after the drop" || bad "disagreement at $T after the drop"

log "== Phase 6: all five restart at once =="
R0=$(height miner5)
stop_int "${FIXED[@]}"
$C up -d --no-build "${FIXED[@]}" >/dev/null 2>&1
if wait_height miner5 $((R0+30)) 300; then ok "chain resumed after full restart ($(height miner5))"; else bad "chain stuck after full restart ($(height miner5))"; fi
sleep 10
T=$(( $(height miner5) - 3 ))
agree_at $T "${FIXED[@]}" && ok "all five agree at $T after the restart" || bad "disagreement at $T after the restart"
old_consistent && ok "old-rules node still has no different block" || bad "old-rules node forked"

echo
[ $FAILS -eq 0 ] && echo "F1 PASSED" || echo "F1 FAILED ($FAILS)"
exit $FAILS
