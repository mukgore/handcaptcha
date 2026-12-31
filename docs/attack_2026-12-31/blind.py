# Openness per frame from the MASKED video pixels ONLY. No unmasked landmarks,
# no clip-identity answer table. Mimics an agent that watches the on-screen
# masked reference and judges how far the fingers stick out past the circle.
import cv2,sys,json,numpy as np
for c in sys.argv[1:]:
    cap=cv2.VideoCapture(f'video/{c}.mp4');raw=[]
    while True:
        ok,f=cap.read()
        if not ok:break
        f=cv2.resize(f,(640,int(640*f.shape[0]/f.shape[1])))
        b,g,r=f[:,:,0].astype(int),f[:,:,1].astype(int),f[:,:,2].astype(int)
        dark=(r+g+b<60).astype(np.uint8)
        ys,xs=np.nonzero(dark)
        if len(xs)<800:raw.append(None);continue
        cx,cy,R=xs.mean(),ys.mean(),(len(xs)/np.pi)**.5
        skin=((r>80)&(r>g)&(g>b)&(r-b>15)).astype(np.uint8)
        # skin pixels outside the circle and ABOVE its centre = extended fingers
        Y,X=np.mgrid[0:f.shape[0],0:f.shape[1]]
        out=(((X-cx)**2+(Y-cy)**2)>(R*1.02)**2)&(Y<cy)&(skin>0)
        raw.append(float(out.sum())/(R*R))
    v=[x for x in raw if x is not None];lo,hi=np.percentile(v,5),np.percentile(v,95)
    op=[None if x is None else float(np.clip((x-lo)/(hi-lo+1e-6),0,1)) for x in raw]
    json.dump(op,open(f'blind_{c}.json','w'));print(c,len(op),'det',sum(x is not None for x in op),'range',round(min(v),2),round(max(v),2))
