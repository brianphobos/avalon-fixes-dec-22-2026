#!/bin/bash
# F2 — own-leaders fork with THREE fixed leaders (the chosen mainnet setup:
# brianphobos, tunnel, racecar). Same flow as F1, with the drill's Layer S/H
# rules moved to F2_RULES_HEIGHT (default 300) so the fork starts under the old
# rules, like 13,320,068 < 13,325,000 on mainnet, and later crosses into them.
#
# Fixed leaders: miner5, standby1 (existing leader keys, like brianphobos and
# tunnel) and fork4 (no on-chain leader key, like racecar).
#
# Checks: resume, only fixed leaders produce, agreement, old node stays at H;
# one leader offline and back under the old rules and under the new rules
# (expected: the chain stops while it is away and resumes by itself when it is
# back); a longer outage; all three restart at once.
#
# Run with the drill net started WITH docker-compose.drills-old-rules.yml.

set -uo pipefail
cd "$(dirname "$0")/.."
C="docker compose -p avalon-drills -f docker-compose.yml -f docker-compose.drills.yml -f docker-compose.drills-old-rules.yml -f docker-compose.drills-own-leaders.yml ${EXTRA_COMPOSE:-}"
FIXED=(miner5 standby1 fork4)
RULES=${F2_RULES_HEIGHT:-300}
OLD=(miner1 miner2 miner3 miner4)
SPARE=(standby2)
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

log "== Phase 2: create fork4 (no balance, no leader key) =="
docker exec $S rm -f /avalon/config/testnet-keys/fork-leaders.json 2>/dev/null
for n in fork4; do
    owner=$(docker exec $S node src/cli.js keypair)
    leader=$(docker exec $S node src/cli.js keypair)
    opub=$(echo "$owner" | jq -r .pub)
    docker exec $S node src/cli.js account "$opub" "$n" -A http://bootstrap:3001 -K $MASTER_PRIV -M dtube >/dev/null
    echo "$leader" | jq --arg n "$n" '{name:$n, pub:.pub, priv:.priv}' \
        | docker exec -i $S sh -c "cat > /avalon/config/testnet-keys/$n.json"
done
sleep 12
acc=$(api bootstrap "account/fork4")
[ "$(echo "$acc" | jq -r .name)" = fork4 ] && [ "$(echo "$acc" | jq -r '.pub_leader // "none"')" = none ] \
    && ok "fork4 exists with no leader key" || bad "fork4 not created: $acc"

log "== Phase 3: old leaders stop, chain halts =="
stop_int "${OLD[@]}" "${SPARE[@]}"
sleep 45
H=$(height bootstrap); sleep 15
[ "$(height bootstrap)" = "$H" ] && ok "chain halted at H=$H (H%5=$((H%5)))" || bad "chain still moving after old leaders stopped"
[ "$H" -lt $((RULES-100)) ] || { echo "H=$H too close to RULES=$RULES; raise F2_RULES_HEIGHT"; exit 1; }
stop_int miner5 standby1

log "== Phase 4: fork file at H, start the three fixed leaders =="
leaders='[]'
for n in "${FIXED[@]}"; do
    pub=$(docker exec $S cat "/avalon/config/testnet-keys/$n.json" | jq -r .pub)
    [ -n "$pub" ] && [ "$pub" != null ] || { echo "no key for $n"; exit 1; }
    leaders=$(echo "$leaders" | jq --arg n "$n" --arg p "$pub" '. + [{name:$n, pub:$p}]')
done
jq -n --argjson h "$H" --argjson l "$leaders" '{height:$h, leaders:$l}' \
    | docker exec -i $S sh -c "cat > /avalon/config/testnet-keys/fork-leaders.json"
docker exec $S cat /avalon/config/testnet-keys/fork-leaders.json | jq -c '[.height, [.leaders[].name]]'
$C up -d --no-build "${FIXED[@]}" >/dev/null 2>&1
if wait_height miner5 $((H+40)) 420; then ok "chain resumed: miner5 at $(height miner5)"; else bad "chain did not resume (miner5 at $(height miner5), H=$H)"; fi
wait_height fork4 $((H+40)) 240 || bad "fork4 not synced ($(height fork4))"
T=$((H+35))
agree_at $T "${FIXED[@]}" && ok "all three agree at block $T" || bad "disagreement at $T"
outside=0; f4=0
for h in $(seq $((H+1)) $((H+35))); do
    m=$(bminer miner5 $h)
    case " ${FIXED[*]} " in *" $m "*) ;; *) outside=$((outside+1)); echo "  block $h by $m";; esac
    [ "$m" = fork4 ] && f4=$((f4+1))
done
[ $outside -eq 0 ] && ok "blocks H+1..H+35 all by the three fixed leaders" || bad "$outside blocks by others"
[ $f4 -gt 0 ] && ok "fork4 made $f4 blocks with a config-only key" || bad "fork4 made no blocks"
api miner5 schedule | jq -c '[.shuffle[].name]' 2>/dev/null
old_consistent && ok "old-rules node did not fork" || bad "old-rules node forked"

outage() { # label node seconds
    # measure on a leader that stays up
    local w=miner5; [ "$2" = miner5 ] && w=standby1
    local d0 d1; d0=$(height $w)
    stop_int "$2"; sleep "$3"; d1=$(height $w)
    log "$1: $2 away ${3}s, height $d0 -> $d1"
    [ "$d1" -le $((d0+2)) ] && ok "$1: chain stopped while $2 was away" || echo "[INFO] $1: chain kept going without $2 ($((d1-d0)) blocks)"
    $C up -d --no-build "$2" >/dev/null 2>&1
    if wait_height $w $((d1+20)) 240 && wait_height "$2" $((d1+20)) 240; then ok "$1: chain resumed by itself after $2 came back ($(height $w))"
    else bad "$1: chain stuck after $2 came back ($(height $w))"; fi
    sleep 8; local t=$(( $(height $w) - 3 ))
    agree_at $t "${FIXED[@]}" && ok "$1: all three agree at $t" || bad "$1: disagreement at $t"
}

log "== Phase 5: old rules (height $(height miner5) < $RULES) =="
outage "old rules" fork4 60

log "== Phase 6: wait for the new rules at $RULES =="
wait_height miner5 $((RULES+20)) 900 && ok "crossed into the new rules ($(height miner5))" || bad "did not reach $RULES ($(height miner5))"
outage "new rules" fork4 90
outage "new rules, long" miner5 240

log "== Phase 7: all three restart at once =="
R0=$(height miner5)
stop_int "${FIXED[@]}"
$C up -d --no-build "${FIXED[@]}" >/dev/null 2>&1
if wait_height miner5 $((R0+20)) 300; then ok "chain resumed after full restart ($(height miner5))"; else bad "chain stuck after full restart ($(height miner5))"; fi
sleep 8; T=$(( $(height miner5) - 3 ))
agree_at $T "${FIXED[@]}" && ok "all three agree at $T after the restart" || bad "disagreement at $T after the restart"
old_consistent && ok "old-rules node still has no different block" || bad "old-rules node forked"

echo
[ $FAILS -eq 0 ] && echo "F2 PASSED" || echo "F2 FAILED ($FAILS)"
exit $FAILS
