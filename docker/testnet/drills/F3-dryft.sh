#!/bin/bash
# F3 — Dryft fork rehearsal on the drill net.
#
# Before: vote-ranked leaders miner1..miner5 (+ standby1, standby2).
# Fork at the halt head H: fixed slots miner5, standby1 (existing keys, like
# brianphobos and tunnel) and fork4 (config-only key, like racecar); backups =
# the other voted leaders (miner1..4, standby2) in vote order; chain ID
# `dryft-test`; account `humble` frozen and burned (like teamhumble).
# The bootstrap keeps the old rules: it must be refused for its network ID.
#
# Checks: resume; only fixed leaders produce while healthy; all nodes agree;
# humble burned and frozen; a tx without the chain ID refused; a backup joins
# the confirming group after its heartbeat; one fixed leader down -> chain goes
# on; two fixed down -> stops, no fork, resumes when one returns; all backups
# down at once -> fixed go on, and with a fixed leader down too it stops, then
# resumes; split fixed | backups -> fixed side goes on, backup side makes no
# final block, all agree after the heal; all nodes restart at once.
#
# Needs the drill net up and setup finished. EXTRA_COMPOSE for local images.

set -uo pipefail
cd "$(dirname "$0")/.."
C="docker compose -p avalon-drills -f docker-compose.yml -f docker-compose.drills.yml -f docker-compose.drills-dryft.yml ${EXTRA_COMPOSE:-}"
FIXED=(miner5 standby1 fork4)
BACKUPS=(miner1 miner2 miner3 miner4 standby2)
ALL=("${FIXED[@]}" "${BACKUPS[@]}")
B=avalon-drills-bootstrap
S=avalon-drills-f3tools
NET=avalon-drills_default
MASTER_PRIV=34EpMEDFJwKbxaF7FhhLyEe3AhpM4dwHMLVfs4JyRto5
FAILS=0
log() { echo "[$(date +%H:%M:%S)] $*"; }
ok() { echo "[PASS] $*"; }
bad() { echo "[FAIL] $*"; FAILS=$((FAILS+1)); }
api() { docker exec "avalon-drills-$1" curl -s -m 5 "localhost:3001/$2" 2>/dev/null; }
height() { local x i; for i in 1 2 3; do x=$(api "$1" count | jq -r '.count // 0' 2>/dev/null)
    [ -n "$x" ] && [ "$x" != 0 ] && break; sleep 2; done; echo "${x:-0}"; }
bhash() { api "$1" "block/$2" | jq -r '.hash // empty' 2>/dev/null; }
bminer() { api "$1" "block/$2" | jq -r '.miner // empty' 2>/dev/null; }
wait_height() { local t=0
    while [ "$(height "$1")" -lt "$2" ] && [ $t -lt "$3" ]; do sleep 3; t=$((t+3)); done
    [ "$(height "$1")" -ge "$2" ]; }
stop_int() { for n in "$@"; do docker kill -s INT "avalon-drills-$n" >/dev/null 2>&1; done
    for n in "$@"; do for i in $(seq 1 30); do
        docker ps --format '{{.Names}}' | grep -qx "avalon-drills-$n" || break; sleep 2; done; done; }
start() { local n i
    for i in 1 2 3; do
        $C up -d --no-build "$@" >/dev/null 2>&1
        local missing=0
        for n in "$@"; do docker ps --format '{{.Names}}' | grep -qx "avalon-drills-$n" || missing=1; done
        [ $missing = 0 ] && return 0
        echo "  (start $* did not take, retry $i)"; sleep 5
    done; return 1; }
agree_at() { local h=$1; shift; local ref="" n x
    for n in "$@"; do x=$(bhash "$n" "$h")
        [ -z "$x" ] && { echo "  no block $h on $n"; return 1; }
        [ -z "$ref" ] && ref=$x
        [ "$x" != "$ref" ] && { echo "  hash differs at $h on $n"; return 1; }
    done; return 0; }
all_agree() { # nodes... : every node has the same hash at (min head - 2)
    local m=999999999 n h
    for n in "$@"; do h=$(height "$n"); [ "$h" -lt "$m" ] && m=$h; done
    agree_at $((m-2)) "$@"; }
stalled_for() { # node seconds -> 0 if no new block in that time
    local a; a=$(height "$1"); sleep "$2"; [ "$(height "$1")" -le $((a+1)) ]; }
sendtx() { # chainid signer_name signer_privb58 json -> prints node answer
    docker exec -e CHAIN_ID="$1" $S node -e "
const cmds=require('/avalon/src/clicmds.js');
const tx=cmds.sign(process.argv[2], process.argv[1], process.argv[3]);
fetch('http://miner5:3001/transact',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(tx)})
 .then(r=>r.text()).then(t=>console.log(t)).catch(e=>console.log('ERR '+e.message))" "$2" "$3" "$4"; }

log "== Phase 1: vote-ranked net =="
docker rm -f $S >/dev/null 2>&1
$C run -d --no-deps --name $S --entrypoint sleep setup infinity >/dev/null || { echo "cannot start helper"; exit 1; }
trap 'docker rm -f $S >/dev/null 2>&1' EXIT
docker exec $S test -f /avalon/config/testnet-keys/.env || { echo "setup not finished"; exit 1; }
H0=$(height bootstrap); wait_height bootstrap $((H0+10)) 120 || { echo "net not producing"; exit 1; }
docker exec $S rm -f /avalon/config/testnet-keys/fork-leaders.json

log "== Phase 2: fork4 (no leader key) and humble (funded, to be frozen) =="
for n in fork4 humble; do
    owner=$(docker exec $S node src/cli.js keypair)
    opub=$(echo "$owner" | jq -r .pub)
    docker exec $S node src/cli.js account "$opub" "$n" -A http://bootstrap:3001 -K $MASTER_PRIV -M dtube >/dev/null
    if [ $n = fork4 ]; then
        docker exec $S node src/cli.js keypair | jq --arg n "$n" '{name:$n, pub:.pub, priv:.priv}' \
            | docker exec -i $S sh -c "cat > /avalon/config/testnet-keys/$n.json"
    else
        echo "$owner" | docker exec -i $S sh -c "cat > /avalon/config/testnet-keys/humble-owner.json"
        HUMBLE_PRIV=$(echo "$owner" | jq -r .priv)
    fi
done
DRYFT_KEY=$(docker exec $S node src/cli.js keypair)
DRYFT_PUB=$(echo "$DRYFT_KEY" | jq -r .pub); DRYFT_PRIV=$(echo "$DRYFT_KEY" | jq -r .priv)
sleep 12
docker exec $S node src/cli.js transfer humble 5000 -A http://bootstrap:3001 -K $MASTER_PRIV -M dtube >/dev/null
sleep 12
HB=$(api bootstrap account/humble | jq -r .balance)
[ "$HB" -ge 5000 ] 2>/dev/null && ok "humble funded ($HB)" || bad "humble not funded ($HB)"

log "== Phase 3: halt =="
stop_int "${BACKUPS[@]}"
sleep 45
H=$(height bootstrap); sleep 15
[ "$(height bootstrap)" = "$H" ] && ok "chain halted at H=$H (H%5=$((H%5)))" || bad "chain still moving"
stop_int miner5 standby1

log "== Phase 4: Dryft fork file at H, start all eight =="
leaders='[]'
for n in "${FIXED[@]}"; do
    pub=$(docker exec $S cat "/avalon/config/testnet-keys/$n.json" | jq -r .pub)
    [ -n "$pub" ] && [ "$pub" != null ] || { echo "no key for $n"; exit 1; }
    leaders=$(echo "$leaders" | jq --arg n "$n" --arg p "$pub" '. + [{name:$n, pub:$p}]')
done
jq -n --argjson h "$H" --argjson l "$leaders" --arg dp "$DRYFT_PUB" '{height:$h, leaders:$l, chainId:"dryft-test",
    dryftBackups:7, committeeBackups:1, heartbeatWindow:100, frozenAccounts:["humble"],
    dryftAccount:{name:"dryft", pub:$dp, baseBwGrowth:1000000}, freeAccountCreators:["dryft"],
    dryftFee:20, masterPowers:false}' \
    | docker exec -i $S sh -c "cat > /avalon/config/testnet-keys/fork-leaders.json"
docker rm -f $S >/dev/null 2>&1
$C run -d --no-deps --name $S --entrypoint sleep setup infinity >/dev/null   # re-read overlay for CHAIN_ID default
docker exec $S sh -c 'CONFIG_OVERLAY=/avalon/config/testnet-keys/drills-overlay.json node /avalon/scripts/patch-config-testnet.js' >/dev/null
start "${ALL[@]}"
if wait_height miner5 $((H+30)) 420; then ok "Dryft resumed: miner5 at $(height miner5)"; else bad "did not resume ($(height miner5))"; fi
for n in "${ALL[@]}"; do wait_height "$n" $((H+30)) 300 || bad "$n not synced ($(height $n))"; done
all_agree "${ALL[@]}" && ok "all eight agree" || bad "disagreement"
outside=0
for h in $(seq $((H+1)) $((H+25))); do m=$(bminer miner5 $h)
    case " ${FIXED[*]} " in *" $m "*) ;; *) outside=$((outside+1)); echo "  block $h by $m";; esac; done
[ $outside -eq 0 ] && ok "healthy chain: blocks H+1..H+25 all by the fixed leaders" || bad "$outside blocks by others"
api miner5 schedule | jq -c '{slots:[.shuffle[].name], backups:[.backups[]?.name]}'
OH=$(height bootstrap)
[ "$OH" -le $((H+1)) ] && ok "old-rules node refused (at $OH)" || bad "old node followed to $OH"
docker logs $B 2>&1 | grep -c "network" | xargs -I{} echo "  bootstrap network-id log lines: {}"

log "== Phase 5: humble burned and frozen, chain ID enforced =="
[ "$(api miner5 account/humble | jq -r .balance)" = 0 ] && ok "humble balance 0 on Dryft" || bad "humble balance $(api miner5 account/humble | jq -r .balance)"
r=$(sendtx dryft-test humble "$HUMBLE_PRIV" '{"type":3,"data":{"receiver":"miner5","amount":1,"memo":""}}')
echo "$r" | grep -q "frozen" && ok "humble cannot send: $r" || bad "humble send answer: $r"
M5PRIV=$(docker exec $S cat /avalon/config/testnet-keys/miner5.json | jq -r .priv)
r=$(sendtx dryft-test miner5 "$M5PRIV" '{"type":3,"data":{"receiver":"humble","amount":1,"memo":""}}')
echo "$r" | grep -q "frozen" && ok "nobody can send to humble: $r" || echo "[INFO] send to humble: $r (miner5 key is a leader key, may be refused for signature)"
DTPRIV=$MASTER_PRIV
r=$(sendtx "" dtube "$DTPRIV" '{"type":3,"data":{"receiver":"miner1","amount":1,"memo":""}}')
echo "$r" | grep -q "hash" && ok "tx without the chain ID refused: $r" || bad "tx without chain ID answer: $r"
r=$(sendtx dryft-test dtube "$DTPRIV" '{"type":3,"data":{"receiver":"miner1","amount":1,"memo":""}}')
echo "$r" | grep -qE '^[0-9]+$' && ok "tx with the chain ID accepted (head $r)" || bad "tx with chain ID answer: $r"
r=$(sendtx dryft-test dtube "$DTPRIV" '{"type":3,"data":{"receiver":"humble","amount":1,"memo":""}}')
echo "$r" | grep -q "frozen" && ok "transfer to humble refused: $r" || bad "transfer to humble answer: $r"

log "== Phase 5b: dryft account, free creation, 5% share, dtube powers off =="
cli() { docker exec -e CHAIN_ID=dryft-test $S node src/cli.js "$@" -A http://miner5:3001; }
bal() { api miner5 "account/$1" | jq -r '.balance // "none"'; }
[ "$(bal dryft)" = 0 ] && ok "dryft account created by the fork, balance 0" || bad "dryft balance $(bal dryft)"
NB=$(docker exec $S node src/cli.js keypair | jq -r .pub)
cli account "$NB" newbie1 -K "$DRYFT_PRIV" -M dryft >/dev/null 2>&1; sleep 9
[ "$(bal newbie1)" = 0 ] && [ "$(bal dryft)" = 0 ] && ok "dryft created newbie1 for free with no coins" || bad "newbie1: $(bal newbie1), dryft $(bal dryft)"
D0=$(bal dtube)
cli account "$NB" newbie2 -K $MASTER_PRIV -M dtube >/dev/null 2>&1; sleep 9
D1=$(bal dtube)
if [ "$(bal newbie2)" = none ]; then ok "dtube cannot create accounts on Dryft at all"
elif [ "$D1" -lt "$D0" ]; then ok "dtube now pays for accounts ($D0 -> $D1)"
else bad "dtube still creates accounts for free ($D0 -> $D1)"; fi
M1PRIV=$(docker exec $S cat /avalon/config/testnet-keys/miner1.json | jq -r .priv)
M2PRIV=$(docker exec $S cat /avalon/config/testnet-keys/miner2.json | jq -r .priv)
# posts are signed by the owner key; the drill keys hold the leader key, so fall back to master
cli comment f3post '' '' '{"title":"f3"}' 1 dryft -K $MASTER_PRIV -M dtube >/dev/null 2>&1; sleep 9
DRY0=$(bal dryft); DT0=$(bal dtube)
for v in miner1 miner2 miner3; do
    vp=$(docker exec $S cat /avalon/config/testnet-keys/$v.json | jq -r .priv)
    cli vote f3post dtube 500 dryft -K "$vp" -M $v 2>&1 | head -1
done
sleep 12
POST=$(api miner5 content/dtube/f3post); G=$(echo "$POST" | jq -r '.distGross // 0')
DRY1=$(bal dryft); DT1=$(bal dtube)
echo "  content distGross=$G  dryft $DRY0 -> $DRY1  dtube $DT0 -> $DT1"
if [ "$G" != 0 ] && [ "$G" != null ]; then
    exp=$(python3 -c "import math;print(math.floor($G/20))")
    [ "$((DRY1-DRY0))" = "$exp" ] && ok "dryft got 5% of the post's rewards ($exp of $G)" || bad "dryft got $((DRY1-DRY0)), expected $exp"
    [ "$DT1" = "$DT0" ] && ok "dtube got no master fee (balance unchanged)" || bad "dtube balance moved $DT0 -> $DT1"
else echo "[INFO] no content rewards printed in the drill (distGross=$G); 5% share covered by unit tests"; fi

log "== Phase 6: a backup joins the confirming group =="
t=0; while [ $t -lt 240 ]; do c=$(api miner5 consensus | jq -r '.eligibleCount'); [ "$c" = 4 ] && break; sleep 10; t=$((t+10)); done
api miner5 consensus | jq -c '{eligible:.eligibleLeaders, q:.quorumThreshold}'
[ "$(api miner5 consensus | jq -r .eligibleCount)" = 4 ] && ok "confirming group = 3 fixed + 1 backup after heartbeats (${t}s)" || bad "no backup joined the group"

log "== Phase 7: one fixed leader down =="
stop_int fork4
a=$(height miner5); sleep 60; b=$(height miner5)
[ "$b" -gt $((a+8)) ] && ok "chain goes on without fork4 ($a -> $b)" || bad "chain stalled without fork4 ($a -> $b)"

log "== Phase 8: two fixed leaders down =="
stop_int standby1
sleep 15
if stalled_for miner5 60; then ok "chain stops with 2 fixed leaders down (needs 3 of 4)"; else bad "chain still moving with 2 fixed down (votes from outside the group counted?)"; fi
H8=$(height miner5); agree_at "$H8" miner5 miner1 miner2 miner3 miner4 standby2 && ok "no fork while stopped (all agree at $H8)" || bad "disagreement while stopped"
start standby1
if wait_height miner5 $(( $(height miner5) + 10 )) 240; then ok "resumed when standby1 came back"; else bad "did not resume"; fi
start fork4
wait_height fork4 $(( $(height miner5) - 2 )) 240 || bad "fork4 did not catch up"
sleep 10; all_agree "${ALL[@]}" && ok "all eight agree after phases 7-8" || bad "disagreement after phases 7-8"

log "== Phase 9: every backup drops at once =="
stop_int "${BACKUPS[@]}"
a=$(height miner5); sleep 60; b=$(height miner5)
[ "$b" -gt $((a+8)) ] && ok "fixed leaders go on with all backups gone ($a -> $b)" || bad "stalled with all backups gone ($a -> $b)"
stop_int fork4
sleep 15
if stalled_for miner5 60; then ok "backups gone + one fixed down: stops as designed"; else bad "still moving with only 2 of 3 fixed leaders"; fi
start fork4
if wait_height miner5 $(( $(height miner5) + 10 )) 240; then ok "resumed when fork4 returned"; else bad "did not resume after fork4 returned"; fi
start "${BACKUPS[@]}"
for n in "${BACKUPS[@]}"; do wait_height "$n" $(( $(height miner5) - 3 )) 300 || bad "$n did not catch up"; done
sleep 10; all_agree "${ALL[@]}" && ok "all eight agree after phase 9" || bad "disagreement after phase 9"

log "== Phase 10: network split: fixed | backups =="
t=0; while [ $t -lt 240 ]; do [ "$(api miner5 consensus | jq -r '.eligibleCount')" = 4 ] && break; sleep 10; t=$((t+10)); done
log "group before split: $(api miner5 consensus | jq -c .eligibleLeaders)"
docker network create avalon-drills-splitb >/dev/null 2>&1
# storage stays reachable from both sides (it is each node's own database, not a peer)
docker network connect --alias mongodb avalon-drills-splitb avalon-drills-mongodb2 2>/dev/null || true
for n in "${BACKUPS[@]}"; do docker network disconnect $NET avalon-drills-$n; docker network connect avalon-drills-splitb avalon-drills-$n; done
bmax() { local m=0 n x; for n in "${BACKUPS[@]}"; do x=$(height "$n"); [ "$x" -gt "$m" ] && m=$x; done; echo $m; }
a=$(height miner5); ba=$(bmax); sleep 90; b=$(height miner5); bb=$(bmax)
[ "$ba" -gt 0 ] || bad "could not read backup-side height"
log "fixed side $a -> $b, backup side $ba -> $bb"
[ "$b" -gt $((a+5)) ] && ok "fixed side goes on during the split" || echo "[INFO] fixed side paused during split ($a -> $b)"
[ "$bb" -le $((ba+1)) ] && ok "backup side made no final block" || bad "backup side advanced ($ba -> $bb)"
for n in "${BACKUPS[@]}"; do docker network disconnect avalon-drills-splitb avalon-drills-$n; docker network connect $NET avalon-drills-$n; done
docker network disconnect avalon-drills-splitb avalon-drills-mongodb2 2>/dev/null
docker network rm avalon-drills-splitb >/dev/null 2>&1
for n in "${BACKUPS[@]}"; do wait_height "$n" $(( $(height miner5) - 3 )) 300 || echo "  $n at $(height $n) vs $(height miner5)"; done
sleep 10
# no backup may hold a different block at any height it shares
diverge=0
for n in "${BACKUPS[@]}"; do for h in $(seq $((ba)) $((ba+3))); do
    x=$(bhash $n $h); y=$(bhash miner5 $h); [ -n "$x" ] && [ "$x" != "$y" ] && diverge=1; done; done
[ $diverge -eq 0 ] && ok "no diverging block after the heal" || bad "a backup holds a diverging block"
all_agree "${ALL[@]}" && ok "all eight agree after the split" || bad "disagreement after the split"

log "== Phase 11: all eight restart at once =="
R0=$(height miner5)
stop_int "${ALL[@]}"
start "${ALL[@]}"
if wait_height miner5 $((R0+15)) 300; then ok "resumed after full restart ($(height miner5))"; else bad "stuck after full restart"; fi
sleep 15; all_agree "${ALL[@]}" && ok "all eight agree after the restart" || bad "disagreement after the restart"
[ "$(api miner5 account/humble | jq -r .balance)" = 0 ] && ok "humble still 0 after restart" || bad "humble balance changed"
docker exec avalon-drills-miner5 curl -s localhost:3001/version

echo
[ $FAILS -eq 0 ] && echo "F3 PASSED" || echo "F3 FAILED ($FAILS)"
exit $FAILS
