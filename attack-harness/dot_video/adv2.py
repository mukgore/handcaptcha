"""Blind dot decoder for known black occluders. X: occluder mask, O: big circle (480 px) per frame."""
import cv2,numpy as np
S=480;H=240;ANG=np.arange(24)*2*np.pi/24;Y,X_=np.mgrid[:H,:H]
def decode(fr,X,O,spd=2.2,half=3):
    f=[x.astype(np.float32)/255 for x in fr];T=len(f);q=spd*S/720;C=[];xs=[cv2.resize(x,(H,H),interpolation=cv2.INTER_NEAREST)>0 for x in X];O=np.array(O)/2
    for t,(a,b) in enumerate(zip(f,f[1:])):
        e=np.stack([cv2.resize((cv2.warpAffine(a,np.float32([[1,0,q*np.cos(k)],[0,1,q*np.sin(k)]]),(S,S),borderMode=cv2.BORDER_REFLECT)-b)**2,(H,H),interpolation=cv2.INTER_AREA) for k in ANG])
        h=cv2.dilate((xs[t]|xs[t+1]).astype(np.uint8),np.ones((5,5),np.uint8))>0;e=e.mean(0)-e;e[:,h]=0;n=cv2.GaussianBlur((~h).astype(np.float32),(0,0),2.2)+.05
        C.append(np.stack([cv2.GaussianBlur(x,(0,0),2.2)/n for x in e]))
    ev=[]
    for t,e in enumerate(C):
        x,y,R=O[t];free=~xs[t];d=np.hypot(X_-x,Y-y)/R;arm=(free&(Y>y+R*.75)&(abs(X_-x)<R*.55)).astype(float);far=(free&((Y<y-R*1.9)|(d>1.9)|((Y<y+R*.5)&(abs(X_-x)>R*1.45)))).astype(float)
        ev.append([(z*arm).sum()/max(arm.sum(),1)*(arm.sum()>40)-.8*(z*far).sum()/max(far.sum(),1) for z in e])
    ev=np.array(ev);ev/=ev.std()+1e-9;D=np.abs(np.angle(np.exp(1j*(ANG[:,None]-ANG[None]))));pen=(D/.26)**2*.25;V=ev[0].copy();B=[]
    for e in ev[1:]:m=V[None]-pen;B.append(m.argmax(1));V=m.max(1)+e
    p=[int(V.argmax())]
    for b in B[::-1]:p.append(int(b[p[-1]]))
    sc=[cv2.GaussianBlur(c[k],(0,0),1.1)-np.max(c[D[k]>.9],0) for c,k in zip(C,p[::-1])];out=[]
    for t in range(T):
        i=[j for j in range(t-half,t+half) if 0<=j<len(sc)];g=np.exp(-.5*((np.array(i)+.5-t)/1.6)**2);s=cv2.GaussianBlur(np.tensordot(g/g.sum(),np.array([sc[j] for j in i]),1).astype(np.float32),(0,0),1.5)
        m=cv2.morphologyEx(((s>0)&~xs[t]).astype(np.uint8),cv2.MORPH_OPEN,np.ones((3,3),np.uint8));n,l,st,_=cv2.connectedComponentsWithStats(m);x,y,R=O[t];near=cv2.distanceTransform((~xs[t]).astype(np.uint8),cv2.DIST_L2,5)
        keep=[z for z in range(1,n) if st[z,4]>=35 and near[l==z].min()<8];out.append((cv2.resize(np.isin(l,keep).astype(np.float32),(S,S))>.5).astype(np.uint8))
    return out
