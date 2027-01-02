"""leak.py REPO: what does a visible occluder give away by itself? (run in the work folder)"""
import cv2,json,numpy as np,sys
from gen import *
L=json.load(open('lm.json'));k=np.ones((9,9),np.uint8);rng=np.random.default_rng(1);o=[];nw=[];chance=[];old=[];refs=[]
def r(a,b):return abs(np.corrcoef(a,b)[0,1])
for c in sorted(L):
    F=np.array([[p[:2] for p in f] for f in L[c]['f']])*720;palm=F[:,[0,5,9,13,17]].mean(1);u=np.linalg.norm(F[:,9]-F[:,0],axis=1)
    opn=np.linalg.norm(F[:,[8,12,16,20]].mean(1)-F[:,0],axis=1);T=len(F);v=cv2.VideoCapture(f'{sys.argv[1]}/{c}.mp4');C=[]
    for t in range(T):
        im=cv2.resize(v.read()[1],(360,360));z=cv2.morphologyEx((im.max(2)<14).astype(np.uint8),cv2.MORPH_OPEN,k);(x,y),R=cv2.minEnclosingCircle(np.argwhere(z)[:,::-1].astype(np.float32));C.append((2*x,2*y,2*R))
    C=np.array(C);o.append([r(C[:,0],palm[:,0]),r(C[:,1],palm[:,1]),r(C[:,2],opn)])
    M=[cv2.morphologyEx(m.astype(np.uint8),cv2.MORPH_OPEN,K) for m in np.load(f'm_{c}.npy')[::4]];d=[cv2.minMaxLoc(cv2.distanceTransform(m,cv2.DIST_L2,5)) for m in M];cm=np.mean([x[3] for x in d],0)+[0,-10];R=np.mean([x[1] for x in d])*1.5;refs.append([*cm,R])
    q=[]
    for _ in range(300):
        s=rng.uniform(0,1,6);ph=s[:3]*6.28;fq=.5+.6*s[3:];S=np.sin(2*np.pi*fq*np.arange(T)[:,None]/T+ph);q.append([r(S[:,0],palm[:,0]),r(S[:,1],palm[:,1]),r(S[:,2],opn)])
        # same wobble against a different clip's hand = chance level
    nw.append(np.median(q,0));old.append([C[:,0].mean(),C[:,1].mean(),C[:,2].mean()])
print('|r| with the true hand: palm x, palm y, hand openness vs circle size');print('current circle',np.round(np.median(o,0),2));print('new circle (median over random wobbles)',np.round(np.median(nw,0),2))
# can the circle alone tell which of the 8 clips is playing?
refs=np.array(refs);hit=0;N=0
for i,(x,y,R) in enumerate(refs):
    T=100
    for _ in range(500):
        s=rng.uniform(0,1,6);S=np.sin(2*np.pi*(.5+.6*s[3:])*np.arange(T)[:,None]/T+s[:3]*6.28);e=np.array([(x+R*.14*S[:,0]).mean(),(y+R*.14*S[:,1]).mean(),(R*(1+.07*S[:,2])).mean()]);hit+=((refs-e)**2).sum(1).argmin()==i;N+=1
print('clip named from the new circle alone',round(hit/N,2),'chance 0.125');print(np.round(refs))
