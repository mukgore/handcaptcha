"""summary.py FILES: passes, and which motion limit (r, gain, margin, best) stopped the rest."""
import json,sys,collections
for p in sys.argv[1:]:
    R=[json.loads(l) for l in open(p)];F=[r['motion'] for r in R if r.get('motion') and not r['motion']['ok']];c=collections.Counter()
    for x in F:c.update([n for n,b in(('r',x['r']<.4),('gain',x['gain']<.25),('margin',x['margin']<-.05),('best',x['best']<.7)) if b])
    o=[n for x in F for n in [[n for n,b in(('r',x['r']<.4),('gain',x['gain']<.25),('margin',x['margin']<-.05),('best',x['best']<.7)) if b]] if len(n)==1]
    print(p,'n',len(R),'pass',sum(bool(r.get('passed')) for r in R),'fails by limit',dict(c),'only one limit missed',dict(collections.Counter(x[0] for x in o)),'reasons',dict(collections.Counter(r.get('reason') or r.get('error','')[:60] for r in R)))
