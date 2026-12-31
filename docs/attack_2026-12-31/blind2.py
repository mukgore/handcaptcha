# Per-finger extension from MASKED pixels only. For each ray direction around the
# occluder, how far skin reaches past the circle -> which fingers are out.
# Still: no unmasked landmarks, no per-clip answer table.
import cv2,sys,json,numpy as np
NB=6  # angular bins across the upper arc -> thumb + 4 fingers (+margin)
for c in sys.argv[1:]:
    cap=cv2.VideoCapture(f'video/{c}.mp4');frames=[]
    while True:
        ok,f=cap.read()
        if not ok:break
        f=cv2.resize(f,(640,int(640*f.shape[0]/f.shape[1])));frames.append(f)
    per=[]
    for f in frames:
        b,g,r=f[:,:,0].astype(int),f[:,:,1].astype(int),f[:,:,2].astype(int)
        dark=(r+g+b<60);ys,xs=np.nonzero(dark)
        if len(xs)<800:per.append(None);continue
        cx,cy,R=xs.mean(),ys.mean(),(len(xs)/np.pi)**.5
        skin=(r>80)&(r>g)&(g>b)&(r-b>15)
        sy,sx=np.nonzero(skin)
        ang=np.arctan2(-(sy-cy),sx-cx)  # 0=right, pi/2=up
        rad=np.hypot(sx-cx,sy-cy)
        out=rad>R*1.03
        bins=[]
        for k in range(NB):
            a0=np.pi*(0.15+0.7*k/NB);a1=np.pi*(0.15+0.7*(k+1)/NB) # upper arc 27deg..153deg
            m=out&(ang>=a0)&(ang<a1)
            bins.append(float(np.percentile(rad[m]-R,88)/R) if m.sum()>8 else 0.0)
        per.append(bins)
    valid=[p for p in per if p]
    arr=np.array(valid)
    lo=np.percentile(arr,10,0);hi=np.percentile(arr,92,0)
    norm=[None if p is None else list(np.clip((np.array(p)-lo)/(hi-lo+1e-6),0,1)) for p in per]
    json.dump(norm,open(f'b2_{c}.json','w'));print(c,'bins',NB,'det',len(valid))
