# current site's videos (real hand + one black circle that follows the palm) -> same dc/ format
import glob,hashlib,cv2,numpy as np
for p in glob.glob('segs28/*.mp4'):
    v=cv2.VideoCapture(p);M=[];X=[];O=[]
    while True:
        ok,im=v.read()
        if not ok:break
        im=cv2.resize(im,(480,480),interpolation=cv2.INTER_AREA).astype(int);d=(im.sum(2)<45).astype(np.uint8);n,l,st,_=cv2.connectedComponentsWithStats(d);k=1+int(st[1:,4].argmax());c=(st[k,0]+st[k,2]/2,st[k,1]+st[k,3]/2,(st[k,2]+st[k,3])/4)
        Y,Xg=np.mgrid[:480,:480];x=np.hypot(Xg-c[0],Y-c[1])<c[2]*1.05;s=((im[...,2]>im[...,0]+22)&(im[...,2]>50)&~x).astype(np.uint8);O.append(c);X.append(x);M.append(cv2.morphologyEx(s,cv2.MORPH_OPEN,np.ones((3,3),np.uint8)))
    M=np.array(M);np.savez_compressed('dc/'+hashlib.sha256(open(p,'rb').read()).hexdigest(),M=np.packbits(M>0,axis=-1),X=np.packbits(np.array(X),axis=-1),O=np.array(O),B=np.zeros(len(M),bool))
