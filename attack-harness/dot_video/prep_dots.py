# prep_dots.py CFG W N : segments of a dot-only variant (then: python3 decode_dots.py segsCFG/*.mp4)
import sys,os,subprocess,numpy as np,zlib
k,w,W=sys.argv[1],int(sys.argv[2]),int(sys.argv[3])
from gen import *
D=f'segs{k}';os.makedirs(D,exist_ok=True)
for path in [l.split('/')[-1].strip() for l in open('segs.txt')][w::W]:
    c,a,b=path[:-4].split('_');a,b=int(a),int(b);idx=list(range(a,b+1)) if b>a else [a]*30;m=np.load(f'm_{c}.npy');ref=[x.astype(np.uint8) for x in m[::4]]
    fr=make([m[i] for i in idx],CFG[k],np.random.default_rng(),ref=ref,at=[i/4 for i in idx] if b>a else [a/4+j/8 for j in range(30)],ph=np.random.default_rng(zlib.crc32((k+c).encode())).random(6))
    p=subprocess.Popen(['ffmpeg','-y','-loglevel','error','-f','rawvideo','-pix_fmt','gray','-s','720x720','-r','30','-i','-','-c:v','libx264','-crf','20','-preset','fast','-pix_fmt','yuv420p',f'{D}/{path}'],stdin=subprocess.PIPE);[p.stdin.write(f.tobytes()) for f in fr];p.stdin.close();p.wait()
