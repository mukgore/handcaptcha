"""Dot-video generator. cfg: ren/noi = renewed/random dots per frame, patch = background flows in many directions (never within 60 deg of the hand),
disc = drifting patch of pure flicker over the palm, sp/r/spd at 720 px."""
import cv2,numpy as np
N=720;K=cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(17,17))
def smooth_noise(g,T,sg=75,tau=14):
    s=N//8;h=int(3*tau);x=g.standard_normal((T+2*h,2,s//4,s//4)).astype(np.float32);k=np.exp(-.5*(np.arange(-h,h+1)/tau)**2)
    x=np.apply_along_axis(lambda v:np.convolve(v,k,'valid'),0,x)
    return [np.stack([cv2.resize(cv2.GaussianBlur(c,(0,0),sg/32),(N,N),interpolation=cv2.INTER_CUBIC) for c in f]) for f in x]
def make(masks,cfg,g,size=720,ref=None,at=None,ph=None):
    r,sp,spd=cfg.get('r',2.6),cfg.get('sp',7.9),cfg.get('spd',2.2);ren,noi=cfg.get('ren',0),cfg.get('noi',0);T=len(masks);n=int((N/sp)**2)
    A=[g.uniform(0,N,(n,2)) for _ in range(3)];th=g.uniform(0,6.28);w=np.cumsum(np.convolve(g.standard_normal(T+30),np.ones(15)/15,'same'))[15:15+T]*.22
    F=smooth_noise(g,T) if cfg.get('patch') else None;out=[];q=size/N
    M=[cv2.morphologyEx(m.astype(np.uint8),cv2.MORPH_OPEN,K) for m in masks]
    if cfg.get('disc'):   # centre/size come from the whole clip, then drift on their own (never tell the current pose)
        d=[cv2.minMaxLoc(cv2.distanceTransform(m,cv2.DIST_L2,5)) for m in (M if ref is None else ref)];c=np.mean([x[3] for x in d],0)+[0,-10];R=np.mean([x[1] for x in d])*cfg['disc'];u=g.uniform(0,1,6) if ph is None else ph;ph=u[:3]*6.28;fq=.5+.6*u[3:];TT=len(M if ref is None else ref);at=at or list(range(T))
    for t in range(T):
        im=np.full((size*2,size*2),244,np.uint8);a=th+w[t];lab=np.where(M[t]>0,0,1)
        if cfg.get('disc'):
            s=np.sin(2*np.pi*fq*at[t]/TT+ph);cc=c+R*.14*s[:2];yy,xx=np.ogrid[:N,:N];lab[(xx-cc[0])**2+(yy-cc[1])**2<(R*(1+.07*s[2]))**2]=2
        for k in (0,1,2 if cfg.get('disc') else 0)[:3 if cfg.get('disc') else 2]:
            p=A[k];ix=np.minimum(p.astype(int),N-1)
            if k==0:b=np.full(n,a)
            elif k==2:b=None
            elif F is None:b=np.full(n,a+np.pi)
            else:
                z=F[t][:,ix[:,1],ix[:,0]];e=np.angle(np.exp(1j*(np.arctan2(z[1],z[0])-a)));sep=cfg.get('sep',np.pi/3);b=a+np.sign(e)*(sep+abs(e)*(1-sep/np.pi))
            if k==2:p=g.uniform(0,N,(n,2))
            else:
                z=g.random(n)<noi;b[z]=g.uniform(0,6.28,z.sum());p=(p+spd*np.stack([np.cos(b),np.sin(b)],1))%N
                z=g.random(n)<max(ren,.05 if F is not None else 0);p[z]=g.uniform(0,N,(z.sum(),2))
            A[k]=p;ix=np.minimum(p.astype(int),N-1)
            for x,y in p[lab[ix[:,1],ix[:,0]]==k]*q:cv2.circle(im,(int(x*32),int(y*32)),int(r*q*32),25,-1,cv2.LINE_AA,4)
        if cfg.get('solid'):cv2.circle(im,(int(cc[0]*q*32),int(cc[1]*q*32)),int(R*(1+.07*s[2])*q*32),cfg['solid'],-1,cv2.LINE_AA,4)
        out.append(cv2.resize(im,(size,size),interpolation=cv2.INTER_AREA))
    return out
CFG={'6':{},'10':dict(ren=.30,noi=.16,r=2.1,sp=6.2),'12':dict(ren=.30,noi=.16),'11':dict(patch=1),'13':dict(patch=1,ren=.15,noi=.08),'14':dict(disc=1.5),'15':dict(patch=1,ren=.10,noi=.05,disc=1.5),'21':dict(disc=1.5,solid=1),'22':dict(disc=1.5,solid=1,ren=.05),'23':dict(patch=1,disc=1.5,sep=1.92,ren=.12,solid=1),'18':dict(disc=1.5),'19':dict(patch=1,disc=1.5,sep=1.92,ren=.05),'20':dict(patch=1,disc=1.5,ren=.05,r=2.1,sp=6.2),'17':dict(patch=1,ren=.30,noi=.16,disc=1.5),'16':dict(patch=1,ren=.30,noi=.16)}
