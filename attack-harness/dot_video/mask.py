"""mask.py WORKDIR CLIP REPO: hand region per frame = real skin outside the circle + the stored landmarks inside it. Output is private (shows the hidden part)."""
import cv2,json,numpy as np,sys
D=sys.argv[1];c=sys.argv[2];N=720;L=json.load(open(D+'/lm.json'))[c]
F=np.array([[p[:2] for p in f] for f in L['f']],float)*N;I=np.array(L['i'])
v=cv2.VideoCapture(f'{sys.argv[3]}/{c}.mp4');out=[]
k=np.ones((7,7),np.uint8);i=0
while True:
    ok,im=v.read()
    if not ok:break
    im=cv2.resize(im,(N,N),interpolation=cv2.INTER_AREA)
    P=np.array([[np.interp(i,I,F[:,j,d]) for d in (0,1)] for j in range(21)])
    blk=cv2.morphologyEx((im.max(2)<14).astype(np.uint8),cv2.MORPH_OPEN,np.ones((25,25),np.uint8))
    (cx,cy),r=cv2.minEnclosingCircle(np.argwhere(blk)[:,::-1].astype(np.float32));circ=np.zeros((N,N),np.uint8);cv2.circle(circ,(int(cx),int(cy)),int(r+5),1,-1)
    b,g,rr=[im[...,z].astype(int) for z in range(3)]
    skin=((rr-b>22)).astype(np.uint8)&(1-circ);skin=cv2.morphologyEx(cv2.morphologyEx(skin,cv2.MORPH_OPEN,k),cv2.MORPH_CLOSE,k)
    u=np.linalg.norm(P[9]-P[0]);lm=np.zeros((N,N),np.uint8);q=P.astype(int)
    cv2.fillPoly(lm,[cv2.convexHull(q[[0,1,2,5,9,13,17]])],1);cv2.polylines(lm,[cv2.convexHull(q[[0,1,5,9,13,17]])],True,1,int(u*.24))
    for a,w in((1,.27),(5,.23),(9,.24),(13,.22),(17,.19)):
        for z in range(3):cv2.line(lm,tuple(map(int,q[a+z])),tuple(map(int,q[a+z+1])),1,max(1,int(u*w)))
    m=skin|(lm&circ)
    n,lab,st,_=cv2.connectedComponentsWithStats(m);m=(lab==1+st[1:,4].argmax()).astype(np.uint8)
    out.append(cv2.morphologyEx(m,cv2.MORPH_CLOSE,np.ones((9,9),np.uint8)));i+=1
np.save(f'{D}/m_{c}.npy',np.array(out,bool));print(c,len(out),round(np.mean(out),3))
