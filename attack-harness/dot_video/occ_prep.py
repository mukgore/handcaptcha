# occ_prep.py CFG W N : build segments, then decode them blind -> dc/<hash>.npz (M hand, X occluder, O big circle, B black frames)
import sys,os,subprocess,hashlib
from occ import *;from adv2 import decode
MAIN=dict(custom01=(41,110),custom02=(68,100),custom03=(25,67),custom04=(54,76),custom05=(66,104),custom06=(49,85),custom07=(37,77),custom08=(37,97))
def read(path):
    v=cv2.VideoCapture(path);o=[]
    while True:
        ok,f=v.read()
        if not ok:return o
        o.append(cv2.resize(f,(480,480),interpolation=cv2.INTER_AREA))
def blind(path,dots):
    fr=read(path);g=[cv2.cvtColor(f,cv2.COLOR_BGR2GRAY) for f in fr];T=len(fr);B=np.array([x.mean()<12 for x in g]);M=np.zeros((T,480,480),np.uint8);X=M.copy();O=np.zeros((T,3))
    E=cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(25,25));D=cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(9,9))
    for t in np.where(~B)[0]:                     # occluders are solid black: the largest inscribed circle is the big one
        z=cv2.morphologyEx((g[t]<30).astype(np.uint8),cv2.MORPH_OPEN,E);d=cv2.distanceTransform(z,cv2.DIST_L2,5);_,r,_,(x,y)=cv2.minMaxLoc(d);O[t]=x,y,r;X[t]=cv2.dilate(z,D)
    for t in np.where(B)[0]:
        q=np.where(~B)[0]
        if len(q):O[t]=O[q[abs(q-t).argmin()]]
    runs=[];s=None
    for t in range(T+1):
        if t<T and not B[t]:s=t if s is None else s
        elif s is not None:runs.append((s,t));s=None
    for a,b in runs:
        if dots:
            if b-a<3:B[a:b]=True;continue         # too short to see any motion
            M[a:b]=np.array(decode(g[a:b],X[a:b],O[a:b]))
        else:
            for t in range(a,b):f=fr[t].astype(int);M[t]=cv2.morphologyEx(((f[...,2]-f[...,0])>20).astype(np.uint8),cv2.MORPH_OPEN,np.ones((3,3),np.uint8))
    M[X>0]=0;return M,X,O,B
if __name__=='__main__':
    k,w,W=sys.argv[1],int(sys.argv[2]),int(sys.argv[3]);D=f'segs{k}';os.makedirs(D,exist_ok=True)
    for path in [l.split('/')[-1].strip() for l in open('segs.txt')][w::W]:
        c,a,b=path[:-4].split('_');a,b=int(a),int(b);still=a==b;idx=[a]*30 if still else list(range(a,b+1));bl=None if still else blackout(c,V[k][1],MAIN[c])
        fr=video(c,idx,k,bl,np.random.default_rng());p=subprocess.Popen(['ffmpeg','-y','-loglevel','error','-f','rawvideo','-pix_fmt','bgr24','-s',f'{fr[0].shape[1]}x{fr[0].shape[0]}','-r','30','-i','-','-c:v','libx264','-crf','20','-preset','fast','-pix_fmt','yuv420p',f'{D}/{path}'],stdin=subprocess.PIPE)
        for f in fr:p.stdin.write(f.tobytes())
        p.stdin.close();p.wait();M,X,O,B=blind(f'{D}/{path}',V[k][0])
        np.savez_compressed('dc/'+hashlib.sha256(open(f'{D}/{path}','rb').read()).hexdigest(),M=np.packbits(M>0,axis=-1),X=np.packbits(X>0,axis=-1),O=O,B=B)
