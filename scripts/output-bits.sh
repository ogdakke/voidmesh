#!/bin/bash
# Trial: scripts/output-bits.sh <rounds> <scenario>... Compares 16-bit and 8-bit finished images.
# Needs BENCH_CHROME and BENCH_CHROME_ARGS. Extra recorder flags go in BENCH_ARGS.
set -e
rounds=$1; shift
for s in "$@"; do for r in $(seq "$rounds"); do for v in 16 8; do
  if [ $v = 16 ]; then export VITE_OUTPUT16=1; else unset VITE_OUTPUT16; fi
  bun run bench:render:record -- --scenario "$s" --decoded-sources $BENCH_ARGS --out-dir "bench/results/bits/$s/$v/$r" >/tmp/bits.log 2>&1 || { tail -20 /tmp/bits.log; exit 1; }
done; done
python3 - "$s" <<'P'
import glob,json,statistics as st,sys
print(sys.argv[1])
for v in ('16','8'):
    runs={}
    def walk(o,seen):
        if isinstance(o,dict):
            if isinstance(o.get('sampleDetails'),list):
                for d in o['sampleDetails']: seen[json.dumps([d['index'],d['totalMs']])]=d
                return
            for x in o.values(): walk(x,seen)
        elif isinstance(o,list):
            for x in o: walk(x,seen)
    for f in glob.glob(f'bench/results/bits/{sys.argv[1]}/{v}/*/**/*.json',recursive=True): walk(json.load(open(f)),runs)
    d=list(runs.values())
    row=[f"{k} med {st.median(x[k] for x in d):.2f} [{min(x[k] for x in d):.2f}..{max(x[k] for x in d):.2f}]" for k in ('msPerFrame','cpuEncodeMsPerFrame','queueDrainMs')]
    mb=lambda f:f"{max(f(x) for x in d)/1e6:.1f}"
    print(f"{v:>2} bit n={len(d)}",*row,'peak MB',mb(lambda x:x['peakResidentBytes']),'end processed MB',mb(lambda x:x['resources']['entityTextures']['processedBytes']))
P
done
