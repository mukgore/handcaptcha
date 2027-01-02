"""Adaptive decoder: knows the published method (speed, that the hand has ONE direction and background does not), not the clip, direction or answers."""
import cv2,numpy as np
S=480;ANG=np.arange(24)*2*np.pi/24
def decode(fr,spd=2.2,half=3,disc=False,circles=False):
    f=[x.astype(np.float32)/255 for x in fr];T=len(f);q=spd*S/720;C=[]
    for a,b in zip(f,f[1:]):                      # matching error for each of 24 directions, half resolution
        e=np.stack([cv2.resize((cv2.warpAffine(a,np.float32([[1,0,q*np.cos(t)],[0,1,q*np.sin(t)]]),(S,S),borderMode=cv2.BORDER_REFLECT)-b)**2,(S//2,S//2),interpolation=cv2.INTER_AREA) for t in ANG]);C.append(e)
    C=[np.stack([cv2.GaussianBlur(x,(0,0),2.2) for x in e]) for e in C]
    C=np.stack([e.mean(0)-e for e in C]);H=S//2;out=[];Y,X=np.mgrid[:H,:H]
    # hand direction: Viterbi over direction of "evidence near the picture centre/bottom"
    O=[]
    if disc:
        Q=[c.max(0) for c in C]
        for t in range(len(C)):
            z=cv2.GaussianBlur(np.mean(Q[max(0,t-4):t+5],0).astype(np.float32),(0,0),4);z=-(z-np.median(z))/z.std();best=(-9,0,0,0)
            for R in range(28,58,3):
                k=np.zeros((2*R+13,)*2,np.float32);yy,xx=np.mgrid[-R-6:R+7,-R-6:R+7];d=np.hypot(xx,yy);a=d<R;b=(d>=R)&(d<R+6);k[a]=1/a.sum();k[b]=-1/b.sum()
                v=cv2.filter2D(z,-1,k);v[:R]=v[-R:]=-9;v[:,:R]=v[:,-R:]=-9;i=np.unravel_index(v.argmax(),v.shape)
                if v[i]>best[0]:best=(v[i],i[1],i[0],R)
            O.append(best[1:])
        sol=[]
        for x in fr[:-1]:
            z=cv2.morphologyEx((cv2.resize(x,(S//2,S//2),interpolation=cv2.INTER_AREA)<30).astype(np.uint8),cv2.MORPH_OPEN,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(25,25)))
            if z.sum()>1500:(cx,cy),R=cv2.minEnclosingCircle(np.argwhere(z)[:,::-1].astype(np.float32));sol.append((cx,cy,R))
        if len(sol)==len(O):O=sol
        O=np.array(O,float);O=np.array([np.median(O[max(0,t-7):t+8],0) for t in range(len(O))])
    w=np.exp(-((X-H/2)/(H*.17))**2-((Y-H*.68)/(H*.3))**2);w/=w.sum()
    def W(t):
        if not disc:return w
        x,y,R=O[t];d=np.hypot(X-x,Y-y)/R;v=((d>1.05)&(Y>y)&(X>x-R*.65)&(X<x+R*.45)).astype(float);f=(d>2.3).astype(float);return v/v.sum()-.7*f/f.sum()  # forearm below the disc, not the far background
    ev=np.array([[(np.clip(x,0,None)*W(t)).sum() for x in e] for t,e in enumerate(C)]);ev/=ev.std()+1e-9
    D=np.abs(np.angle(np.exp(1j*(ANG[:,None]-ANG[None]))));pen=(D/.26)**2*.25;V=ev[0].copy();B=[]
    for e in ev[1:]:
        m=V[None]-pen;B.append(m.argmax(1));V=m.max(1)+e
    p=[int(V.argmax())]
    for b in B[::-1]:p.append(int(b[p[-1]]))
    p=p[::-1];sc=[]
    for c,k in zip(C,p):                          # hand score = match with the hand direction minus best other direction (>=60 deg away)
        far=D[k]>.9;s=cv2.GaussianBlur(c[k],(0,0),.1+1)-np.max(c[far],0);sc.append(s)
    for t in range(T):
        i=[j for j in range(t-half,t+half) if 0<=j<len(sc)];g=np.exp(-.5*((np.array(i)+.5-t)/1.6)**2)
        s=cv2.GaussianBlur(np.tensordot(g/g.sum(),np.array([sc[j] for j in i]),1).astype(np.float32),(0,0),1.5);m=(s>0).astype(np.uint8)
        if disc:                                  # flicker region: no direction matches -> treat as palm
            x,y,R=O[min(t,len(O)-1)];d=np.hypot(X-x,Y-y);m=cv2.morphologyEx(m,cv2.MORPH_OPEN,np.ones((3,3),np.uint8));m[(d>R*2.5)&~((Y>y)&(abs(X-x)<R*1.2))]=0;m[d<R+3]=1
        m=cv2.morphologyEx(m,cv2.MORPH_OPEN,np.ones((3,3),np.uint8));n,l,st,_=cv2.connectedComponentsWithStats(m)
        if disc:                                  # keep every sizeable piece that lies close to the disc, not only what touches it
            dd=np.hypot(X-x,Y-y);keep=[q for q in range(1,n) if st[q,4]>=40 and dd[l==q].min()<R*1.5];m=np.isin(l,keep).astype(np.uint8)
        elif n>1:m=(l==1+st[1:,4].argmax()).astype(np.uint8)
        out.append((cv2.resize(m.astype(np.float32),(S,S))>.5).astype(np.uint8))
    return (out,O) if circles else out
