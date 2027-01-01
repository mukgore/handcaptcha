"""Photo -> virtual-camera video -> real MediaPipe landmarks.
python3 photo_attack.py MODEL PHOTO OUT_DIR SECONDS SEEDS [FIRST_SEED=0]   (needs: pip install mediapipe opencv-python-headless numpy)
Kinds: static | repeat (looped move/turn/zoom/tilt) | random (random move/turn/zoom/tilt) |
warp (random + elastic distortion) | foldwarp (random + each finger squashed at random times).
Writes one JSON landmark stream per kind/seed (played by run_stream.cjs) and two sample frames.
With FRAMES=12 it only saves 12 evenly spaced frames per video (for hands_check.cjs), without running MediaPipe on them."""
import cv2,sys,json,os,numpy as np,mediapipe as mp
from mediapipe.tasks import python as P
from mediapipe.tasks.python import vision as V
model,photo,out,secs,seeds=sys.argv[1:6];secs=float(secs);first=int(sys.argv[6]) if len(sys.argv)>6 else 0;FPS=30;S=480;FRAMES=int(os.environ.get('FRAMES',0))
name=os.path.splitext(os.path.basename(photo))[0]
im=cv2.imread(photo)
if name in('left_hands','right_hands'): im=im[:,:im.shape[1]//2]
h,w=im.shape[:2];k=S*.8/max(h,w);im=cv2.resize(im,(int(w*k),int(h*k)));h,w=im.shape[:2]
bg=np.median(im[:8].reshape(-1,3),0);base=np.full((S,S,3),bg,np.uint8);y0,x0=(S-h)//2,(S-w)//2;base[y0:y0+h,x0:x0+w]=im
YY,XX=np.mgrid[0:S,0:S].astype(np.float32)
def det():return V.HandLandmarker.create_from_options(V.HandLandmarkerOptions(base_options=P.BaseOptions(model_asset_path=model),running_mode=V.RunningMode.VIDEO,num_hands=1,min_hand_detection_confidence=.35,min_tracking_confidence=.4))
d0=det();r=d0.detect_for_video(mp.Image(image_format=mp.ImageFormat.SRGB,data=cv2.cvtColor(base,cv2.COLOR_BGR2RGB)),0)
L0=np.array([[p.x*S,p.y*S] for p in r.hand_landmarks[0]])
def smooth(rng,n,tau,dim):  # band-limited random signal, unit variance
    x=rng.standard_normal((n+200,dim));g=np.exp(-.5*(np.arange(-60,61)/(tau*FPS/2))**2)
    y=np.stack([np.convolve(x[:,i],g,'same') for i in range(dim)],1)[100:100+n];return y/y.std(0)
def simM(tx,ty,rot,sc,px=0,py=0):
    c,s=np.cos(rot)*sc,np.sin(rot)*sc;C=S/2
    A=np.array([[c,-s,C-c*C+s*C+tx],[s,c,C-s*C-c*C+ty],[0,0,1]]);T=np.array([[1,0,C],[0,1,C],[0,0,1]]);Pm=np.array([[1,0,0],[0,1,0],[px/S,py/S,1]])
    return A@T@Pm@np.linalg.inv(T)
def run(kind,seed):
    rng=np.random.default_rng(seed*7+{'static':1,'repeat':2,'random':3,'warp':4,'foldwarp':5}[kind]*1000);n=int(secs*FPS);d=det();res=[]
    f=rng.uniform(.3,1.2);ph=rng.uniform(0,6.28,6);amp=rng.uniform(.3,1,6);sig=smooth(rng,n,rng.uniform(.4,1.5),6)
    G=5;ws=smooth(rng,n,rng.uniform(.4,1.2),2*G*G);wa=rng.uniform(12,38)
    fs=smooth(rng,n,rng.uniform(.6,2),5)  # per-finger squash signal
    for i in range(n):
        t=i/FPS;M=np.eye(3)
        if kind=='repeat':
            q=np.sin(2*np.pi*f*t+ph)*amp;M=simM(45*q[0],45*q[1],.35*q[2],1+.15*q[3],.25*q[4],.25*q[5])
        elif kind!='static':
            q=np.clip(sig[i],-2,2)*amp*.7;M=simM(40*q[0],40*q[1],.3*q[2],1+.13*q[3],.25*q[4],.25*q[5])
        img=base
        if kind=='warp':
            g=np.clip(ws[i],-2.2,2.2).reshape(2,G,G).astype(np.float32)*wa
            fx=cv2.resize(g[0],(S,S),interpolation=cv2.INTER_CUBIC);fy=cv2.resize(g[1],(S,S),interpolation=cv2.INTER_CUBIC)
            img=cv2.remap(base,XX+fx,YY+fy,cv2.INTER_LINEAR,borderMode=cv2.BORDER_REPLICATE)
        elif kind=='foldwarp': # shorten each finger toward its knuckle, random timing: photo imitation of folding
            mx,my=XX.copy(),YY.copy()
            for fi,(a,b) in enumerate([(2,4),(5,8),(9,12),(13,16),(17,20)]):
                fold=1/(1+np.exp(-4*fs[i,fi]));A,B=L0[a],L0[b];v=B-A;Ln=np.hypot(*v);v=v/Ln
                s=(XX-A[0])*v[0]+(YY-A[1])*v[1];o=np.abs((XX-A[0])*v[1]-(YY-A[1])*v[0]);W=np.exp(-(o/(.16*S*.5))**4);c=1-.75*fold
                sn=np.where(s>0,s/c,s);sn=np.minimum(sn,s+Ln*2);D=(sn-s)*W;mx+=D*v[0];my+=D*v[1]
            img=cv2.remap(base,mx.astype(np.float32),my.astype(np.float32),cv2.INTER_LINEAR,borderMode=cv2.BORDER_REPLICATE)
        img=cv2.warpPerspective(img,M,(S,S),borderMode=cv2.BORDER_REPLICATE)
        img=np.clip(img.astype(np.int16)+rng.integers(-4,5,img.shape),0,255).astype(np.uint8)
        if FRAMES:
            if i%(n//FRAMES)==15:cv2.imwrite(f'{out}/{kind}_{name}_{seed}_{i//(n//FRAMES)}.jpg',img)
            continue
        if i==60 or i==90:cv2.imwrite(f'{out}/{kind}_{name}_{seed}_{i}.jpg',img)
        r=d.detect_for_video(mp.Image(image_format=mp.ImageFormat.SRGB,data=cv2.cvtColor(img,cv2.COLOR_BGR2RGB)),i*33+1)
        res.append([[round(p.x,4),round(p.y,4),round(p.z,4)] for p in r.hand_landmarks[0]] if r.hand_landmarks else None)
    if FRAMES:return
    json.dump({'kind':kind,'photo':name,'seed':seed,'fps':FPS,'frames':res},open(f'{out}/{kind}_{name}_{seed}.json','w'));print(kind,name,seed,sum(x is not None for x in res),n,flush=True)
for seed in range(first,first+int(seeds)):
    for kind in ['static','repeat','random','warp','foldwarp']:
        if kind=='static' and seed>first:continue
        run(kind,seed)
