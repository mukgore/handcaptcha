# solve_paths.py CFG W N : solve every path a session can take (same solver the live attack calls), so the 60 sessions need not wait for it
import sys,os,collections,pickle,time
k,w,W=sys.argv[1],int(sys.argv[2]),int(sys.argv[3]);sys.argv=['x','x','0','x','1','natural']
import geo4 as A,hashlib
S=[l.split('/')[-1].strip()[:-4].split('_') for l in open('segs.txt')];d=collections.defaultdict(list)
for c,a,b in S:d[c].append((int(a),int(b)))
def feat(c,s):
    b=open(f'segs{k}/{c}_{s[0]}_{s[1]}.mp4','rb').read();A.STILL[hashlib.sha256(b).hexdigest()]=s[0]==s[1];return A.features(b)
P=[]
for c,v in sorted(d.items()):
    def go(p,t):
        P.append((c,p))
        for s in v:
            if s[0]==t and s[1]>t:go(p+[s],s[1])
    for s in v:
        if s[0]==s[1]:go([s],s[0])
groups=sorted({(c,p[0]) for c,p in P});T0=time.time()
for c,s0 in groups[w::W]:
    for cc,p in [q for q in P if q[0]==c and q[1][0]==s0]:
        h=A.Hand();[h.run(feat(c,s)) for s in p]
pickle.dump(A.fits,open(f'w4_{k}_{os.environ.get("TAG","a")}_{w}.pkl','wb'),4);print(k,w,len(A.fits),round(time.time()-T0),'s')
