"""Blind decoder for dot video: uses only the frames. No direction, speed, clip or answer knowledge."""
import cv2,numpy as np
def frames_of(path):
    c=cv2.VideoCapture(path);o=[]
    while True:
        ok,f=c.read()
        if not ok:return o
        o.append(cv2.resize(cv2.cvtColor(f,cv2.COLOR_BGR2GRAY),(480,480),interpolation=cv2.INTER_AREA))
def silhouettes(fr,half=2):
    S=480;b=np.zeros((S,S),bool);b[:40]=1;b[:330,:25]=1;b[:330,-25:]=1   # picture edge = background
    sc=[]
    for a,c in zip(fr,fr[1:]):
        fl=cv2.calcOpticalFlowFarneback(a,c,None,.5,2,13,3,5,1.1,0)
        ref=np.median(fl[b],0);n=np.linalg.norm(ref)+1e-6
        sc.append(-(fl@ref)/n/n)                      # background -> -1, opposite motion -> +1
    sc=[np.clip(x,-1.5,1.5) for x in sc];T=len(fr);out=[]
    for t in range(T):
        w=range(max(0,t-half),min(len(sc),t+half));w=list(w) or [len(sc)-1]
        m=(cv2.GaussianBlur(np.mean([sc[i] for i in w],0).astype(np.float32),(0,0),2.5)>0).astype(np.uint8)
        n,l,s,_=cv2.connectedComponentsWithStats(m)
        if n>1:m=(l==1+s[1:,4].argmax()).astype(np.uint8)
        out.append(m)
    return out
def paint(m):
    d=cv2.distanceTransform(m,cv2.DIST_L2,5);sh=np.clip(d/14,0,1)**.5   # rounded shading so fingers look solid
    im=np.full(m.shape+(3,),(165,170,170),np.float32);skin=np.array([105,140,200],np.float32)*(.55+.45*sh[...,None])
    a=cv2.GaussianBlur(m.astype(np.float32),(0,0),1.2)[...,None]
    return np.uint8(im*(1-a)+skin*a)
