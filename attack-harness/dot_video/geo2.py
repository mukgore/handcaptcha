"""Attack on dot-only variants (6-23): decoded silhouette + the circle-based reader of blind_visual/visible_attack.py.
python3 geo2.py BASE SESSIONS OUT.jsonl [PARALLEL] [MODE]   env FIX (palm/disc size), LOW (palm shift)"""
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
FLEX=np.radians([[25,55,0],[55,100,60],[55,100,60],[55,100,60],[55,100,60]])
def finger(i,f,scale):           # joints of finger i at flexion f (0 open, 1 closed), folding toward the camera
    d=np.array([-np.sin(DIR[i]),np.cos(DIR[i])]);a=np.cumsum(FLEX[i]*f);l=SPLIT[i]*LEN[i]*scale
    side=np.array([d[1],-d[0]])*(1 if i==0 else 0)
    return MCP[i]+np.cumsum(l*np.cos(a))[:,None]*d+np.cumsum(l*np.sin(a))[:,None]*side*.8
FG=np.linspace(0,1,61);EXT=np.array([[np.dot(finger(i,f,1)[-1]-MCP[i],[-np.sin(DIR[i]),np.cos(DIR[i])]) for f in FG] for i in range(5)])
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from decode import frames_of,paint
import adv
class Rep:
    def __init__(s,mp4):
        z=np.load(os.path.dirname(os.path.abspath(__file__))+'/dc/'+hashlib.sha256(mp4).hexdigest()+'.npz');M=np.unpackbits(z['M'],axis=-1);O=z['O'];s.q=[]
        for t,m in enumerate(M):
            x,y,R=O[min(t,len(O)-1)]*2;im=paint(m);cv2.circle(im,(int(x),int(y)),int(R)+9,(0,0,0),-1);s.q.append(im)
    def read(s):return (True,s.q.pop(0)) if s.q else (False,None)
    def release(s):pass
def features(mp4):               # per frame: circle, forearm angle, skin reach per 3-degree direction
    key=hashlib.sha256(mp4).hexdigest()
    with lock:
        if key in cache:return cache[key]
    with cpu:
        f=tempfile.NamedTemporaryFile(suffix='.mp4',delete=False);f.write(mp4);f.close();c=Rep(mp4);res=[]
        S=360;Y,X=np.mgrid[0:S,0:S]
        while True:
            ok,im=c.read()
            if not ok:break
            im=cv2.resize(im,(S,S),interpolation=cv2.INTER_AREA).astype(int);dark=(im.sum(2)<45).astype(np.uint8)
            n,lab,st,_=cv2.connectedComponentsWithStats(dark)
            k=1+int(np.argmax(st[1:,4]));cx,cy=st[k,0]+st[k,2]/2,st[k,1]+st[k,3]/2;R=(st[k,2]+st[k,3])/4
            r=np.hypot(X-cx,Y-cy)/R;a=np.arctan2(cy-Y,X-cx)
            skin=(im[...,2]>im[...,0]+22)&(im[...,2]>50)&(r>1.03)
            ring=np.bincount(((a[skin&(r<1.12)]+np.pi)/(2*np.pi)*120).astype(int)%120,minlength=120);low=np.arange(120)<60
            w=ring*low;ang=(np.arange(120)+.5)/120*2*np.pi-np.pi
            wa=np.arctan2((w*np.sin(ang)).sum(),(w*np.cos(ang)).sum()) if w.sum()>5 else -np.pi/2
            res.append((cx/S,cy/S,R/S,wa,a[skin],r[skin]))
        c.release();os.unlink(f.name)
        # forearm: refine as the widest skin arc near the first estimate, smoothed over time
    with lock:cache[key]=res
    return res
def reach(fr,side):              # farthest skin along each finger axis, palm units (wrist at 0); 0 = not visible
    cx,cy,R,wa,a,r=fr;up=wa+np.pi;u=1/.975
    x=r*np.sin(wrap(up-a))*side*u;y=r*np.cos(wrap(up-a))*u+1          # +x away from the thumb
    P=np.stack([x,y],1);out=np.zeros(5);D=np.stack([-np.sin(DIR),np.cos(DIR)],1)
    V=P[:,None]-MCP[None];s=(V*D).sum(2);o=np.abs(V[...,0]*D[:,1]-V[...,1]*D[:,0]);o[s<.1]=9
    own=o.argmin(1);good=(o.min(1)<.17)&(y>.5)
    for i in range(5):
        q=s[good&(own==i),i]
        if len(q)>12:out[i]=np.percentile(q,97)
    return out
class Hand:                      # state carried from segment to segment of one clip
    def __init__(s):s.side=None;s.f=np.full(5,.0);s.scale=None;s.gone=np.zeros(5)
    def run(s,frs):
        # the flicker disc drifts on its own: use its running mean over this clip as the (still) palm
        z=float(os.environ.get('FIX',0))
        if z and frs:
            s.h=getattr(s,'h',[])+[fr[:3] for fr in frs];s.wa=getattr(s,'wa',[])+[fr[3] for fr in frs];n=[]
            cx,cy,R=np.median(np.array(s.h),0);R0=R;R=R*z;cy=cy+(R0-R)*float(os.environ.get('LOW',0));w=float(np.median(s.wa))
            for x0,y0,r0,_,a,r in frs:
                X=x0+r*r0*np.cos(a)-cx;Y=y0-r*r0*np.sin(a)-cy;n.append((cx,cy,R,w,np.arctan2(-Y,X),np.hypot(X,Y)/R))
            frs=n
        if s.side is None:       # the thumb is the skin far out to one side
            e=[np.sin(wrap(fr[3]+np.pi-fr[4]))[(np.abs(wrap(fr[3]+np.pi-fr[4]))>.75)&(np.abs(wrap(fr[3]+np.pi-fr[4]))<1.9)] for fr in frs[:5]]
            v=np.concatenate(e) if e else np.array([]);s.side=1 if v.size==0 or v.sum()<0 else -1
        Q=np.array([reach(fr,s.side) for fr in frs])
        if s.scale is None:
            m=Q[:3].max(0);seen=m>.3;s.scale=np.where(seen,np.clip(m/EXT[:,0],.6,1.5),np.median((m/EXT[:,0])[seen]) if seen.any() else 1.)
        s.scale=np.maximum(s.scale,np.clip(Q.max(0)/EXT[:,0],0,1.5));out=[]
        for q,fr in zip(Q,frs):
            for i in range(5):
                if q[i]>0:
                    j=np.interp(q[i]/s.scale[i],EXT[i][::-1],FG[::-1]) if (np.diff(EXT[i])<=1e-9).all() else FG[np.abs(EXT[i]-q[i]/s.scale[i])[:40].argmin()]
                    s.f[i]+=.6*(j-s.f[i])
                else:s.f[i]+=.22*(1-s.f[i])
            out.append((s.f.copy(),fr))
        return out
    def points(s,f,fr):
        L=np.zeros((21,2));L[1]=CMC
        for i in range(5):
            j=finger(i,f[i],s.scale[i])
            if i==0:L[2],L[3],L[4]=MCP[0],j[0],j[1]
            else:L[1+4*i]=MCP[i];L[2+4*i:5+4*i]=j
        cx,cy,R,wa=fr[:4];up=wa+np.pi;x,y=L[:,0]*s.side*.975*R,L[:,1]*.975*R
        wx,wy=cx+R*np.cos(wa),cy-R*np.sin(wa)
        return np.stack([wx+x*np.sin(up)+y*np.cos(up),wy-(y*np.sin(up)-x*np.cos(up))],1)
def session(no):
    rng=np.random.default_rng();h=requests.Session();post=lambda p,b:h.post(BASE+p,json=b,timeout=30)
    c=post('/api/challenge',{'hand':'left' if rng.random()<.5 else 'right','source':'attack_visible'}).json()
    if 'current' not in c:return{'error':c}
    sid,cur,k,hand=c['sessionId'],c['current'],0,Hand();lag=rng.uniform(.2,.5) if MODE!='geo' else 0
    kept=[];ph=rng.uniform(0,6.3,(4,3));sp=rng.uniform(.5,5,(4,3))*np.array([.3,.7,2.2]);born=time.time()
    def alive(q,t):              # q: 21 points at wall time t
        q=q+rng.normal(0,noise*(.35 if MODE=='natural' else 1),(21,2))
        if MODE!='natural':return q
        w=(np.sin(sp*(t-born)+ph)*np.array([.6,.3,.1])).sum(1);c=q[[0,5,9,13,17]].mean(0);d=q-c;z=np.abs(d).max()
        d=d*(1+.10*w[0]*np.array([1,0])+.10*w[1]*np.array([0,1]))+.09*w[2]*d[:,::-1];d=d/(1+.22*(w[3]*d[:,:1]+w[0]*d[:,1:])/z)
        return c+d+.024*w[:2]
    noise=.0008
    while True:
        T0=time.time();b=h.get(f'{BASE}/api/media/{sid}/{k}',timeout=30).content
        p=AESGCM(base64.b64decode(cur['key'])).decrypt(b[:12],b[12:],None);p=p[4:4+int.from_bytes(p[:4],'big')]
        if cur['kind']=='still':hand=Hand()
        frs=features(p);track=hand.run(frs);P=np.array([hand.points(f,fr) for f,fr in track]);n=len(P);dur=(n-1)/30+lag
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
    if os.environ.get('WARM'):cache.update(pickle.load(open(os.environ['WARM'],'rb')))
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
    e=[r['error'] for r in res if 'error' in r];print(e[:2])
