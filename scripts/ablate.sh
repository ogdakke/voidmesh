#!/bin/bash
# Throwaway: scripts/ablate.sh <scenario> <rounds>. Needs BENCH_CHROME and BENCH_CHROME_ARGS.
set -e
for r in $(seq "$2"); do for v in base noproof onedraw noencode noproof,onedraw,noencode; do
  VITE_ABLATE=$v bun run bench:render:record -- --scenario "$1" --decoded-sources --out-dir "bench/results/ablate/$1/$v/$r" >/tmp/ablate.log 2>&1 || { tail -20 /tmp/ablate.log; exit 1; }
done; done
python3 - "$1" <<'P'
import glob,json,statistics as s,sys
for v in ['base','noproof','onedraw','noencode','noproof,onedraw,noencode']:
    m={k:[] for k in('msPerFrame','cpuEncodeMsPerFrame','queueDrainMs')}
    def walk(o):
        if isinstance(o,dict):
            if isinstance(o.get('sampleDetails'),list):
                for d in o['sampleDetails']:
                    for k in m: m[k].append(d[k])
                return
            for x in o.values(): walk(x)
        elif isinstance(o,list):
            for x in o: walk(x)
    for f in glob.glob(f'bench/results/ablate/{sys.argv[1]}/{v}/*/**/*.json',recursive=True): walk(json.load(open(f)))
    print(f'{v:26}',*(f'{k} med {s.median(x):.2f} [{min(x):.2f}..{max(x):.2f}] n={len(x)}' for k,x in m.items()))
P
