"""Old combination (branch claude/occlusion-captcha): dots + 2 circles that ignore the current pose + full blackout near the fastest movement.
24 = dots, 0.8 s | 25 = dots, 0.5 s | 26 = plain painted hand, 0.8 s | 27 = plain painted hand, 0.5 s   (26/27: same occluders without dots)"""
import json,zlib,cv2,numpy as np
from gen import make,K
from decode import paint
V={'24':(1,24),'25':(1,15),'26':(0,24),'27':(0,15)};LM=json.load(open('lm.json'));U=9
def lmk(c):return np.array([[p[:2] for p in f] for f in LM[c]['f']])*720
def circles(c):                                   # same formulas and constants as twoCircles(.55, 1.12), 80 px grid -> 720 px
    F=lmk(c);T=len(F);g=np.random.default_rng(zlib.crc32(c.encode()));M=F[:,[1,5,9,13,17]].mean(1);W=F[:,0];b=W+.975*(M-W);rr=.975*np.linalg.norm(M-W,axis=1)
    big=rr.max()*1.12;cc=b.mean(0);r=rr.mean();w=W.mean(0);m=F[:,9].mean(0);t=np.arange(T)/(T-1);wv=lambda lo:np.sin(2*np.pi*(t*(lo+1.2*g.random())+g.random()))
    a,b2,s,x,y=[wv(l) for l in(.4,.4,.6,.5,.5)]
    return np.stack([cc[0]+3.5*U*a,cc[1]+3.5*U*b2,big*(1+.06*s)],1),np.stack([w[0]+(m[0]-w[0])*1.75+x*.9*r,w[1]+(m[1]-w[1])*1.75+y*.32*r,np.full(T,r*.55)],1)
def blackout(c,n,keys):                           # fastest window; a pose the person has to match is never inside it
    F=lmk(c);P=(F-F[:,:1])/np.linalg.norm(F[:,9]-F[:,0],axis=1)[:,None,None];v=np.r_[np.linalg.norm(np.diff(P[:,[4,8,12,16,20]],axis=0),axis=2).sum(1),0]
    ok=[s for s in range(4,len(F)-n-3) if all(k<s-2 or k>s+n+1 for k in keys)];s=max(ok,key=lambda s:v[s:s+n].sum());return s,s+n,round(v[s:s+n].sum()/v.sum(),2)
def video(c,idx,k,bl,g,at=None):
    dots,_=V[k];m=np.load(f'm_{c}.npy',mmap_mode='r');ms=[np.array(m[i]) for i in idx];A,B=circles(c);at=at or idx
    fr=[cv2.cvtColor(f,cv2.COLOR_GRAY2BGR) for f in make(ms,{},g)] if dots else [paint(cv2.morphologyEx(x.astype(np.uint8),cv2.MORPH_OPEN,K)) for x in ms]
    for f,i,j in zip(fr,idx,at):
        for C in(A,B):
            x,y,r=C[min(j,len(C)-1)];cv2.circle(f,(int(x*16),int(y*16)),int(r*16),(0,0,0),-1,cv2.LINE_AA,4)
        if bl and bl[0]<=i<bl[1]:f[:]=0
    return fr
def keyframes():                                  # frames where a segment of the real server starts or ends
    K={}
    for l in open('segs.txt'):
        c,a,b=l.strip().split('/')[-1][:-4].split('_');K.setdefault(c,{}).setdefault('e',set()).update([int(b)]);K[c].setdefault('s',set()).add(int(a))
    return K
