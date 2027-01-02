#!/bin/bash
# run.sh REPO ANSWERS_DIR WORK VARIANT [SESSIONS] [MODE]
#   VARIANT 24 dots, 2 circles, 0.8 s black | 25 same, 0.5 s | 26 as 24 without dots | 27 as 25 without dots | 28 the site's current videos
#   MODE    trick (strongest) | natural | lag
# WORK must be outside the repository: it receives hand regions and landmarks, which are private.
set -e
REPO=$(realpath "$1"); ANS=$(realpath "$2"); mkdir -p "$3"; WORK=$(realpath "$3"); K=$4; N=${5:-60}; MODE=${6:-trick}
case "$WORK/" in "$REPO"/*) echo "WORK must be outside the repository"; exit 1;; esac
cp "$(dirname "$(realpath "$0")")"/*.py "$WORK/"; cd "$WORK"; mkdir -p dc; export OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1
ls "$REPO"/server/private_media/*.mp4 > segs.txt           # the server renders these at its first start
if [ ! -f m_custom08.npy ]; then
  ANSWERS_DIR=$ANS node -e "const {loadClips}=require('$REPO/server/clips.cjs');const o={};for(const c of loadClips().values()){const m=c.byMirror.false;o[c.clipId]={f:m.frames,i:m.origIdx}}require('fs').writeFileSync('lm.json',JSON.stringify(o))"
  seq 1 8 | xargs -P4 -I{} python3 mask.py . custom0{} "$REPO"
fi
if [ "$K" = 28 ]; then mkdir -p segs28; cp "$REPO"/server/private_media/*.mp4 segs28/; python3 orig_prep.py; export Z=1
else for w in 0 1 2 3; do python3 occ_prep.py $K $w 4 & done; wait; fi
for w in 0 1 2 3; do python3 solve_paths.py $K $w 4 & done; wait
python3 -c "
import glob,pickle;d={}
for f in glob.glob('w4_${K}_a_?.pkl'):d.update(pickle.load(open(f,'rb')))
pickle.dump(d,open('W4_$K.pkl','wb'),4)"
mkdir -p srv$K; cp -r "$REPO"/. srv$K/; cp segs$K/*.mp4 srv$K/server/private_media/      # never touches the repository or the live site
PORT=$((9100+RANDOM%800)); (cd srv$K; ANSWERS_DIR=$ANS EXPOSE_SCORES=1 CHALLENGES_PER_WINDOW=100000 exec node server/index.cjs $PORT) > srv$K.log 2>&1 & P=$!; trap 'kill $P' EXIT; sleep 3
OUT=${K}_$MODE.jsonl; rm -f $OUT; WARM=W4_$K.pkl python3 geo4.py http://127.0.0.1:$PORT $N $OUT 20 $MODE > /dev/null
python3 summary.py $OUT
