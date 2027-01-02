"""Attack on version 6 through a hand detector: decoded silhouette -> painted hand -> MediaPipe Hand Landmarker -> points.
env MODEL (hand_landmarker.task), SMOOTH, RIGID, SWAY.  python3 dot_attack.py BASE SESSIONS OUT.jsonl [PARALLEL] [MODE]"""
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
import mediapipe as mp
import adv
from decode import frames_of,silhouettes,paint
from mediapipe.tasks import python as MPP
from mediapipe.tasks.python import vision as MPV
def features(mp4):               # dots -> motion direction -> silhouette -> painted hand -> MediaPipe points
    key=hashlib.sha256(mp4).hexdigest()
    with lock:
        if key in cache:return cache[key]
    f=tempfile.NamedTemporaryFile(suffix='.mp4',delete=False);f.write(mp4);f.close();fr=frames_of(f.name);os.unlink(f.name)
    d=MPV.HandLandmarker.create_from_options(MPV.HandLandmarkerOptions(base_options=MPP.BaseOptions(model_asset_path=os.environ['MODEL']),running_mode=MPV.RunningMode.VIDEO,num_hands=1,min_hand_detection_confidence=.2,min_tracking_confidence=.2,min_hand_presence_confidence=.2))
    P=[]
    for t,m in enumerate(adv.decode(fr,disc=True) if os.environ.get('ADV') else silhouettes(fr)):
        r=d.detect_for_video(mp.Image(image_format=mp.ImageFormat.SRGB,data=cv2.cvtColor(paint(m),cv2.COLOR_BGR2RGB).copy()),t*33+1)
        P.append([[q.x,q.y] for q in r.hand_landmarks[0]] if r.hand_landmarks else None)
    d.close();I=[i for i,q in enumerate(P) if q];A=np.array([P[i] for i in I]) if I else None
    res=[] if A is None else [np.array([[np.interp(t,I,A[:,j,k]) for k in (0,1)] for j in range(21)]) for t in range(len(P))]
    with lock:cache[key]=res
    return res
class Hand:
    f=np.zeros(5)
    def run(s,frs):
        A=np.array(frs);n=len(A);sg=float(os.environ.get('SMOOTH',0))
        if sg>0 and n>3:
            k=np.exp(-.5*((np.arange(n)[:,None]-np.arange(n)[None])/sg)**2);A=np.einsum('ij,jkl->ikl',k/k.sum(1,keepdims=True),A)
        if os.environ.get('RIGID'):
            J=[0,1,5,9,13,17];Z=A[...,0]+1j*A[...,1]
            if getattr(s,'T',None) is None:s.T=np.median(Z[:8].real,0)+1j*np.median(Z[:8].imag,0)
            t0=s.T[J];t1=t0-t0.mean();zz=Z[:,J];c=zz.mean(1);h=((zz-c[:,None])*t1.conj()).sum(1)/(abs(t1)**2).sum()
            k=np.exp(-.5*((np.arange(n)[:,None]-np.arange(n)[None])/4)**2);k/=k.sum(1,keepdims=True);c=k@c;h=k@h
            Z[:,J]=c[:,None]+h[:,None]*t1[None];A=np.stack([Z.real,Z.imag],-1)
        return[(np.zeros(5),q) for q in A]
    def points(s,f,q):           # f: extra folding of each finger, only used when a pose is refused
        q=q.copy()
        for i in range(5):
            b=1+4*i;q[b+1:b+4]=q[b]+(q[b+1:b+4]-q[b])*(1-.8*f[i])
        return q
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
        return c+d+.012*w[:2]*float(os.environ.get('SWAY',1))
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
            r['attack']='dots_'+MODE
            with lock:res.append(r);open(OUT,'a').write(json.dumps(r)+'\n')
    T=[threading.Thread(target=work) for _ in range(PAR)];[(t.start(),time.sleep(.05)) for t in T];[t.join() for t in T]
    from collections import Counter
    print('n',len(res),'passed',sum(bool(r.get('passed')) for r in res),'scoreOnly',sum(bool(r.get('scoreOk')) for r in res),'errors',sum('error' in r for r in res),Counter((r.get('reason'),r.get('stage')) for r in res).most_common(12))
    e=[r['error'] for r in res if 'error' in r];print(e[:2])
