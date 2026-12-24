# 2라운드 후보의 가림 범위를 좌표로만 센다. 공격은 돌리지 않는다. python round2_coverage.py <큰 동작 폴더>
import sys;sys.path.insert(0,__file__.rsplit('/',1)[0]);sys.dont_write_bytecode=True
import numpy as np,masks as M;from pathlib import Path
C=np.array([M.CX,M.CY]);T=M.TIPS;D=[M.load_clip(d) for d in sorted(Path(sys.argv[1]).iterdir())]
def rot(rng,n,step=30):
    h=np.zeros((n,5),bool);last=()
    for a in range(0,n,step):
        free=[i for i in range(5) if i not in last];last=tuple(rng.choice(free,2,replace=False));h[a:a+step,list(last)]=True
    return h
O={}
for si in range(10):
  for ci,c in enumerate(D):
    rng=np.random.default_rng([si,ci]);xy=c['xy'][:,T];n=len(xy);ins=np.hypot(*(xy-C).transpose(2,0,1))<=M.R
    mv=np.flatnonzero(ins.any(0));H={'R0':np.zeros((n,5),bool)}
    b=np.zeros((n,5),bool);b[:,[T.index(x['tip']) for x in M.sectors(c)]]=1;H['B(실제)']=b
    b=np.zeros((n,5),bool);b[:,rng.choice(mv,2,replace=False)]=1;H['1 움직이는 2개']=b
    st=[i for i in range(5) if i not in mv];b=np.zeros((n,5),bool);b[:,[rng.choice(mv),rng.choice(st)]]=1;H['1b 움직임1+정지1']=b
    H['2 번갈아 1초']=rot(rng,n)
    for k,h in H.items():
        cr=ins[1:]!=ins[:-1];seen=~h[1:]&~h[:-1]
        f=(cr&seen)[:,mv].sum()/max(cr[:,mv].sum(),1);never=(h|ins)[:,mv].all(0)
        O.setdefault(k,[]).append((f,(~h&~ins).sum(1).mean(),never.all(),never.any(),not h[:,mv].any()))
print('드나듦 보임 | 보이는 손끝 | 움직이는 손끝 전부 한번도 안보임 | 하나라도 안보임 | 움직이는 손끝을 전혀 안 덮음')
for k,v in O.items():print(k,np.mean(v,0).round(3))
