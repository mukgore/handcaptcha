"""Strongest attack so far. Input: only the segment the server has just unlocked; no stored clip, no answer, no per-clip rule.
  1. adv2.py (dots) or a colour test (plain video) gives the visible part of the hand and the occluders;
  2. a generic 5-finger hand (place, size, tilt, finger angle and length) is fitted to the visible part, never trusting the circle's position;
  3. each finger's fold is traced through time (Viterbi); hidden or black moments follow their neighbours.
Pose replies are used as an oracle: refused final poses are varied and retried.
python3 geo4.py BASE SESSIONS OUT.jsonl [PARALLEL] [MODE]
MODE lag | natural (tilting palm + shared tremor)
     trick  (shared drift + only joint 1 wobbles; joint 1 counts in hand_check.cjs but not in motion_gate.cjs -- closed by the 2027-01-02 fix)
     trickp (adapts to that fix: wobble palm-frame points PJ with amplitude PAMP; caught by the spread guard or, if spread out, by the motion gate)
env WARM: solutions precomputed by solve_paths.py (same solver, saves waiting); PJ, PAMP for trickp; TREM for natural"""
import sys,json,time,base64,hashlib,threading,tempfile,os,random
import numpy as np,cv2,requests
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
BASE,N,OUT=sys.argv[1],int(sys.argv[2]),sys.argv[3];PAR=int(sys.argv[4]) if len(sys.argv)>4 else 8;MODE=sys.argv[5] if len(sys.argv)>5 else 'geo'
cv2.setNumThreads(1);lock=threading.Lock();cpu=threading.Semaphore(3);cache={}
wrap=lambda a:(a+np.pi)%(2*np.pi)-np.pi
# Generic open hand, thumb on the left, wrist at 0, mean finger base at (0,1), y up.
MCP=np.array([[-.36,.42],[-.27,1.06],[-.02,1.12],[.2,1.04],[.4,.9]]);CMC=np.array([-.2,.2])
DIR=np.radians([38,8,1,-7,-19]);LEN=np.array([.72,.92,1.02,.95,.76])   # direction from +y (thumb side positive), length
SPLIT=np.array([[.55,.45,0],[.5,.28,.22],[.5,.29,.21],[.5,.29,.21],[.5,.27,.23]])
FLEX=np.radians([[float(os.environ.get('TH1',50)),float(os.environ.get('TH2',75)),0],[55,100,60],[55,100,60],[55,100,60],[55,100,60]])
def finger(i,f,scale):           # joints of finger i at flexion f (0 open, 1 closed), folding toward the camera
    d=np.array([-np.sin(DIR[i]),np.cos(DIR[i])]);a=np.cumsum(FLEX[i]*f);l=SPLIT[i]*LEN[i]*scale
    side=np.array([d[1],-d[0]])*(1 if i==0 else 0)
    return MCP[i]+np.cumsum(l*np.cos(a))[:,None]*d+np.cumsum(l*np.sin(a))[:,None]*side*.8
FG=np.linspace(0,1,61);EXT=np.array([[np.dot(finger(i,f,1)[-1]-MCP[i],[-np.sin(DIR[i]),np.cos(DIR[i])]) for f in FG] for i in range(5)])
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from decode import frames_of,paint
import adv
TREM=float(os.environ.get('TREM',1));PJ=[int(x) for x in os.environ.get('PJ','0').split(',')];PAMP=float(os.environ.get('PAMP',.16))
class Seg(list):pass
GY,GX=np.mgrid[4:480:8,4:480:8]
def features(mp4):               # blind decoder output on a 6 px grid: x, y, hand?, occluded?, (circle centre, radius, forearm direction)
    key=hashlib.sha256(mp4).hexdigest()
    with lock:
        if key in cache:return cache[key]
    z=np.load(os.path.dirname(os.path.abspath(__file__))+'/dc/'+key+'.npz');S=480;M=np.unpackbits(z['M'],axis=-1);Xo=np.unpackbits(z['X'],axis=-1);Y,X=np.mgrid[0:S,0:S];res=Seg();res.key=key
    for m,xo,(cx,cy,R),bl in zip(M,Xo,z['O'],z['B']):
        if bl:res.append(None);continue
        r=np.hypot(X-cx,Y-cy)/R;a=np.arctan2(cy-Y,X-cx);k=(m>0)&(r>1)&(a<-.6)&(a>-2.5)&(r<1.5);wa=np.arctan2(np.sin(a[k]).sum(),np.cos(a[k]).sum()) if k.sum()>20 else -np.pi/2
        mm=cv2.blur((m>0).astype(np.float32),(5,5))[4::8,4::8]>.5;res.append((GX,GY,mm,xo[4::8,4::8]>0,(cx,cy,R,wa)))
    res.still=len(M)==30 and np.ptp(z['O'][:,0])<1e9 and STILL.get(key,False)
    with lock:cache[key]=res
    return res
STILL={}

HID=float(os.environ.get('HID',.85));BIAS=float(os.environ.get('BIAS',.5));fits={};NF=11;FV=np.linspace(0,1,NF);WID=np.array([.14,.125,.125,.12,.105])
def pal(i,f,ang,sc):             # finger joints in palm units with its own angle and length
    a=DIR[i]+ang;d=np.array([-np.sin(a),np.cos(a)]);q=np.cumsum(FLEX[i]*f);l=SPLIT[i]*LEN[i]*sc;sd=np.array([d[1],-d[0]])*(1 if i==0 else 0)
    return np.r_[MCP[i][None],MCP[i]+np.cumsum(l*np.cos(q))[:,None]*d+np.cumsum(l*np.sin(q))[:,None]*sd*.8]
def joints(side,th,ang,sc,f):
    L=np.zeros((21,2));L[1]=CMC
    for i in range(5):
        j=pal(i,f[i],ang[i],sc[i])
        if i==0:L[2],L[3],L[4]=j[0],j[1],j[2]
        else:L[1+4*i:5+4*i]=j
    cx,cy,S,ro=th;x=L[:,0]*side;y=L[:,1]-1;return np.stack([cx+S*(x*np.cos(ro)+y*np.sin(ro)),cy-S*(-x*np.sin(ro)+y*np.cos(ro))],1)
def d2(P,A,B):                   # squared distance from points to segments
    v=B-A;w=P[:,None]-A[None];t=np.clip((w*v).sum(2)/((v*v).sum(1)+1e-9),0,1);return((w-t[...,None]*v)**2).sum(2)
PA=np.array([[0,0],[0,0],[0,0],[0,0],[0,0],[0,-.1]]);PB=np.array([MCP[0],MCP[1],MCP[2],MCP[3],MCP[4],[0,-1.2]]);PW=np.array([.14,.2,.2,.2,.18,.27])
def evidence(fr,th0):            # visible pixels on a 6 px grid around the hand, with label hand / background
    X,Y,M,xo=fr;cx,cy,S=th0[:3];k=~xo&(np.hypot(X-cx,Y-cy)<S*1.9)&(Y<cy+S*1.35);return np.stack([X[k],Y[k]],1).astype(float),M[k]
def masks(P,side,th,ang,sc):
    cx,cy,S,ro=th;u=(P[:,0]-cx)/S;v=-(P[:,1]-cy)/S;x=(u*np.cos(ro)-v*np.sin(ro))*side;y=u*np.sin(ro)+v*np.cos(ro)+1;Q=np.stack([x,y],1)
    base=(d2(Q,PA,PB)<PW**2).any(1);J=np.array([[pal(i,f,ang[i],sc[i]) for f in FV] for i in range(5)])
    D=d2(Q,J[:,:,:-1].reshape(-1,2),J[:,:,1:].reshape(-1,2)).reshape(len(Q),5,NF,-1).min(3);return base,D<(WID**2)[None,:,None]
def unary(E,side,th,ang,sc):     # cost of each fold of each finger: background pixels covered minus hand pixels explained
    P,M=E;base,F=masks(P,side,th,ang,sc);F=F&~base[:,None,None];w=np.where(M,-1.,1.);return np.tensordot(w,F.astype(float),(0,0)),base,F
def cost_slow(Es,side,v,pr,full=False):
    th=v[:4];ang=v[4:9];sc=v[9:14];tot=0
    for E in Es:
        U,base,F=unary(E,side,th,ang,sc);f=(U+np.abs(FV-HID)*.05).argmin(1)
        for _ in range(1):       # one round of coordinate descent on the true union
            for i in range(5):
                o=base.copy()
                for j in range(5):
                    if j!=i:o|=F[:,j,f[j]]
                G=F[:,i]&~o[:,None];c=np.where(E[1],-1.,1.)@G;f[i]=(c+np.abs(FV-FV[f[i]])*.01).argmin()
        o=base.copy()
        for j in range(5):o|=F[:,j,f[j]]
        tot+=(o!=E[1]).sum()/(E[1].sum()+34)
    return tot/len(Es)+PRI*(((v-pr[0])/pr[1])**2).sum()

from numba import njit
@njit(cache=True,fastmath=True)
def _cost(P,M,cx,cy,S,ro,J,W2,PA,PB,PW,bias,allU):
    n=len(P);co=np.cos(ro);si=np.sin(ro);NFf=J.shape[1];bits=np.zeros((n,5),np.int64);base=np.zeros(n,np.bool_);U=np.zeros((5,NFf))
    for p in range(n):
        u=(P[p,0]-cx)/S;v=-(P[p,1]-cy)/S;x=u*co-v*si;y=u*si+v*co+1
        for k in range(len(PA)):
            ax,ay=PA[k,0],PA[k,1];vx,vy=PB[k,0]-ax,PB[k,1]-ay;wx,wy=x-ax,y-ay;t=min(1.,max(0.,(wx*vx+wy*vy)/(vx*vx+vy*vy+1e-9)))
            if (wx-t*vx)**2+(wy-t*vy)**2<PW[k]**2:base[p]=True;break
        if base[p]:continue
        w=-1. if M[p] else 1.
        for i in range(5):
            for f in range(NFf):
                for s in range(3):
                    ax,ay=J[i,f,s,0],J[i,f,s,1];vx,vy=J[i,f,s+1,0]-ax,J[i,f,s+1,1]-ay;wx,wy=x-ax,y-ay;t=min(1.,max(0.,(wx*vx+wy*vy)/(vx*vx+vy*vy+1e-9)))
                    if (wx-t*vx)**2+(wy-t*vy)**2<W2[i]:bits[p,i]|=(1<<f);U[i,f]+=w;break
    f=np.zeros(5,np.int64)
    for i in range(5):f[i]=np.argmin(U[i]+bias)
    for i in range(5):
        c=bias.copy()
        for p in range(n):
            if base[p] or bits[p,i]==0:continue
            o=False
            for j in range(5):
                if j!=i and (bits[p,j]>>f[j])&1:o=True;break
            if o:continue
            w=-1. if M[p] else 1.
            for q in range(NFf):
                if (bits[p,i]>>q)&1:c[q]+=w
        f[i]=np.argmin(c)
    e=0
    for p in range(n):
        o=base[p]
        for j in range(5):
            if (bits[p,j]>>f[j])&1:o=True
        e+=o!=M[p]
    return e
W2=WID**2
def cost(Es,side,v,pr):
    J=np.array([[pal(i,f,v[4+i],v[9+i]) for f in FV] for i in range(5)]);b=np.abs(FV-HID)*.05;tot=0
    for P,M in Es:tot+=_cost(P,M,v[0],v[1],v[2],v[3],J,W2,PA,PB,PW,b,False)/(M.sum()+34)
    return tot/len(Es)+PRI*(((v-pr[0])/pr[1])**2).sum()
PRI=float(os.environ.get('PRI',.004));STEPS=int(os.environ.get('STEPS',170));SMO=float(os.environ.get('SMO',8))
def solve(s,frs):
    rng=np.random.default_rng(0);good=[(t,f) for t,f in enumerate(frs) if f is not None];old=getattr(s,'hist',[]);n=len(frs)
    new=[good[j][1] for j in np.unique(np.linspace(0,len(good)-1,1 if frs.still else min(4,len(good))).astype(int))] if good else []
    hist=(old+new);hist=hist if len(hist)<=6 else [hist[j] for j in np.unique(np.linspace(0,len(hist)-1,6).astype(int))]
    if not good and not getattr(s,'begun',0):raise RuntimeError('all black')
    c=np.median([f[4][:3] for f in hist],0);wa=np.median([f[4][3] for f in hist]);z=float(os.environ.get('Z',.89))
    pr=(np.r_[c[0],c[1],c[2]*z*.975,wa+np.pi/2,np.zeros(5),np.full(5,1.)],np.r_[c[2]*.16,c[2]*.16,c[2]*.10,.16,np.full(5,.12),np.full(5,.14)])
    pr[0][3]=-(wrap(wa+np.pi/2));best=None;cand=[]
    Es=[evidence(f[:4],pr[0]) for f in hist];side=1                       # the attacker chose the hand, so the thumb side is known
    pool=[pr[0].copy()]+([np.r_[s.th,s.ang,s.scale]] if getattr(s,'begun',0) else [])
    for _ in range(70):w=pr[0].copy();w[:4]+=rng.normal(0,1,4)*pr[1][:4];w[4:9]+=rng.normal()*.1;w[9:]*=1+rng.normal()*.1;pool.append(w)
    pool=sorted(((cost(Es,side,w,pr),i,w) for i,w in enumerate(pool)),key=lambda q:q[:2])[:3]
    for b,_,v in pool:
        for it in range(STEPS):
            sg=.9*(1-it/STEPS)+.12;w=v.copy();m=rng.random(14)<(.25 if it%3 else .1);m[rng.integers(14)]=1;w[m]+=rng.normal(0,1,m.sum())*pr[1][m]*sg
            q=cost(Es,side,w,pr)
            if q<b:b,v=q,w
        if best is None or b<best[0]:best=(b,side,v)
    _,side,v=best;th,ang,sc=v[:4],v[4:9],v[9:14]
    # folds over the whole segment: visible evidence + smoothness; hidden or black moments follow the neighbours
    C=np.zeros((n,5,NF))
    for t,f in good:
        E=evidence(f[:4],pr[0]);U,base,F=unary(E,side,th,ang,sc);fb=U.argmin(1)
        for i in range(5):
            o=base.copy()
            for j in range(5):
                if j!=i:o|=F[:,j,fb[j]]
            G=F[:,i]&~o[:,None];C[t,i]=.5*(np.where(E[1],-1.,1.)@G)+.5*U[i]
    tg=np.where(C[...,:1]<=C.min(2,keepdims=True)+1.5,0,HID);C+=BIAS*np.abs(FV-tg)      # nothing seen either way: open if an open finger could be there unseen, else folded behind the circle
    if frs.still:C[:]=C.mean(0)
    P=SMO*((FV[:,None]-FV[None])/.1)**2*.5;R=np.zeros((n,5))
    for i in range(5):
        V=C[0,i]+(8*((FV-s.f[i])/.15)**2 if getattr(s,'begun',0) else 0);B=[]
        for t in range(1,n):m=V[None]+P;B.append(m.argmin(1));V=m.min(1)+C[t,i]
        p=[int(V.argmin())]
        for b_ in B[::-1]:p.append(int(b_[p[-1]]))
        x=FV[p[::-1]];k=np.exp(-.5*(np.arange(-6,7)/2.2)**2);k/=k.sum();R[:,i]=np.convolve(np.pad(x,6,'edge'),k,'valid')
    return side,sc,ang,th,hist,R[-1],R
class Hand:                      # state carried from segment to segment of one clip
    def __init__(s):s.side=None;s.f=np.full(5,.0);s.scale=None;s.gone=np.zeros(5)
    def run(s,frs):
        key=(getattr(s,'key',()) + (frs.key,));s.key=key
        with lock:hit=fits.get(key)
        if hit is None:
            with cpu:hit=solve(s,frs)
            with lock:fits[key]=hit
        s.side,s.scale,s.ang,s.th,s.hist,s.f,F=hit[0],hit[1],hit[2],hit[3],hit[4],hit[5].copy(),hit[6]
        s.begun=1;s.last=s.th
        return[(f.copy(),s.th) for f in F]
    def points(s,f,th):
        L=joints(s.side,th,s.ang,s.scale,f);return L/480
def session(no):
    rng=np.random.default_rng();h=requests.Session();post=lambda p,b:h.post(BASE+p,json=b,timeout=30)
    c=post('/api/challenge',{'hand':'left' if rng.random()<.5 else 'right','source':'attack_visible'}).json()
    if 'current' not in c:return{'error':c}
    sid,cur,k,hand=c['sessionId'],c['current'],0,Hand();lag=rng.uniform(.2,.5) if MODE not in('geo','trick','trickp') else 0
    kept=[];ph=rng.uniform(0,6.3,(4,3));sp=rng.uniform(.5,5,(4,3))*np.array([.3,.7,2.2]);born=time.time()
    def alive(q,t):              # q: 21 points at wall time t
        q=q+rng.normal(0,noise*(.35 if MODE in('natural','trick','trickp') else 1),(21,2))
        if MODE=='trick':        # public code: joint 1 counts for the 'palm bends' check but not for the motion score; a common drift moves joints together
            w=(np.sin(sp*(t-born)+ph)*np.array([.6,.3,.1])).sum(1);q=q+.024*w[:2];u=np.hypot(*(q[9]-q[0]));q[1]+=u*.16*np.sin(1.7*(t-born)+ph[0,:2]);return q
        if MODE=='trickp':       # adapts to a palm-check on [0,5,9,13,17]: wobble one of those points, amplitude PAMP, plus a shared drift
            w=(np.sin(sp*(t-born)+ph)*np.array([.6,.3,.1])).sum(1);q=q+.024*w[:2];u=np.hypot(*(q[9]-q[0]))
            for j in PJ:q[j]+=u*PAMP*np.sin(1.7*(t-born)+ph[j%4,:2])
            return q
        if MODE!='natural':return q
        w=TREM*(np.sin(sp*(t-born)+ph)*np.array([.6,.3,.1])).sum(1);c=q[[0,5,9,13,17]].mean(0);d=q-c;z=np.abs(d).max()
        d=d*(1+.10*w[0]*np.array([1,0])+.10*w[1]*np.array([0,1]))+.09*w[2]*d[:,::-1];d=d/(1+.22*(w[3]*d[:,:1]+w[0]*d[:,1:])/z)
        return c+d+.024*w[:2]
    noise=.0008
    while True:
        T0=time.time();b=h.get(f'{BASE}/api/media/{sid}/{k}',timeout=30).content
        p=AESGCM(base64.b64decode(cur['key'])).decrypt(b[:12],b[12:],None);p=p[4:4+int.from_bytes(p[:4],'big')]
        if cur['kind']=='still':hand=Hand()
        STILL[hashlib.sha256(p).hexdigest()]=cur['kind']=='still';frs=features(p);track=hand.run(frs);P=np.array([hand.points(f,fr) for f,fr in track]);n=len(P);dur=(n-1)/30+lag
        rest=max(0,dur-(time.time()-T0)) if cur['kind']=='motion' else 0;time.sleep(rest+.05)
        frames=[];S0=T0
        if cur['kind']=='motion':
            for i in range(int(dur*30)+1):
                q=alive(P[min(n-1,max(0,i-int(lag*30)))],T0+i/30);frames.append({'t':i*1000/30,'lm':q.round(5).tolist()})
        if k and not frames:frames=[{'t':0,'lm':P[0].round(5).tolist()}]
        final=track[-1][0];ok=None;tries=0
        while time.time()-S0<25:
            f=final.copy()
            if tries>=2:            # oracle: vary the fingers it is least sure of
                g=rng.integers(5);f=np.clip(final+rng.normal(0,.12+.02*min(tries,20),5),0,1)
                if rng.random()<.5:f[g]=rng.random()
            q=hand.points(f,track[-1][1]);adv=False
            for _ in range(2):
                lm=alive(q,time.time()).round(5).tolist();t=(time.time()-T0)*1000
                if frames:frames.append({'t':max(frames[-1]['t'],t),'lm':lm})
                r=post('/api/match',{'sessionId':sid,'kfIdx':k,'lm':lm,'frames':frames or None}).json()
                if r.get('advanced'):adv=True;break
                if r.get('reason')=='attempt_cap':return{'passed':False,'reason':'pose_not_matched','stage':k}
                time.sleep(.13)
                if not r.get('matched'):break
            tries+=1
            if adv:ok=r;final=f;hand.f=f.copy();break
        if not ok:return{'passed':False,'reason':'pose_not_matched','stage':k,'tries':tries}
        kept.append(frames)
        if ok['done']:break
        cur=ok['next'];k+=1
    s=post('/api/submit',{'sessionId':sid,'camera':{'label':'Integrated Camera','pairs':400,'same':0}}).json()   # camera report is self-declared, so it is simply invented
    if os.environ.get('DUMP'):json.dump(kept[1:],open(f"{os.environ['DUMP']}/{sid}.json",'w'))
    return{'passed':bool(s.get('passed')),'reason':s.get('reason'),'scoreOk':s.get('scoreOk'),'score':(s.get('scores')or{}).get('captcha'),'motion':s.get('motion')}
if __name__=='__main__':
    import pickle
    if os.environ.get('WARM'):fits.update(pickle.load(open(os.environ['WARM'],'rb')))
    res=[];todo=list(range(N))
    def work():
        while todo:
            try:i=todo.pop();r=session(i)
            except Exception as e:r={'error':repr(e)[:200]}
            r['attack']='visible_'+MODE
            with lock:res.append(r);open(OUT,'a').write(json.dumps(r)+'\n')
    T=[threading.Thread(target=work) for _ in range(PAR)];[(t.start(),time.sleep(.05)) for t in T];[t.join() for t in T]
    from collections import Counter
    print('n',len(res),'passed',sum(bool(r.get('passed')) for r in res),'scoreOnly',sum(bool(r.get('scoreOk')) for r in res),'errors',sum('error' in r for r in res),Counter((r.get('reason'),r.get('stage')) for r in res).most_common(12))
    if os.environ.get('SAVE'):pickle.dump(fits,open(os.environ['SAVE'],'wb'),4)
    e=[r['error'] for r in res if 'error' in r];print(e[:2])
