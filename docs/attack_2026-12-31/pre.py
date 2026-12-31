import cv2,sys,json,numpy as np,mediapipe as mp
from mediapipe.tasks import python as P
from mediapipe.tasks.python import vision as V
def fill(f):
    m=(f.sum(2)<24).astype(np.uint8);ys,xs=np.nonzero(m)
    if len(xs)<800:return f
    cx,cy=xs.mean(),ys.mean();r=(len(xs)/np.pi)**.5;h,w=m.shape
    a=np.linspace(0,2*np.pi,128);X=np.clip(cx+np.cos(a)*(r+8),0,w-1).astype(int);Y=np.clip(cy+np.sin(a)*(r+8),0,h-1).astype(int)
    c=f[Y,X].astype(int);c=c[c[:,2]>c[:,0]+15]
    if len(c)<3:return f
    g=f.copy();cv2.circle(g,(int(cx),int(cy)),int(r+4),tuple(int(v) for v in np.median(c,0)),-1);return g
c=sys.argv[1];out={}
for var in('raw','fill'):
    d=V.HandLandmarker.create_from_options(V.HandLandmarkerOptions(base_options=P.BaseOptions(model_asset_path='model/h.task'),running_mode=V.RunningMode.VIDEO,num_hands=1,min_hand_detection_confidence=.35,min_tracking_confidence=.4))
    cap=cv2.VideoCapture(f'video/{c}.mp4');L=[];i=0
    while True:
        ok,f=cap.read()
        if not ok:break
        f=cv2.resize(f,(640,int(640*f.shape[0]/f.shape[1])))
        if var=='fill':f=fill(f)
        r=d.detect_for_video(mp.Image(image_format=mp.ImageFormat.SRGB,data=cv2.cvtColor(f,cv2.COLOR_BGR2RGB)),i*33);i+=1
        L.append([[p.x,p.y,p.z] for p in r.hand_landmarks[0]] if r.hand_landmarks else None)
    out[var]=L
json.dump(out,open(f'pre_{c}.json','w'));print(c,len(out['raw']),{k:sum(x is not None for x in v) for k,v in out.items()})
