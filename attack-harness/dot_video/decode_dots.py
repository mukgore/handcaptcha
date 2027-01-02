import sys,os,hashlib,numpy as np,adv
from decode import frames_of
os.makedirs('dc',exist_ok=True)
for p in sys.argv[1:]:
    M,O=adv.decode(frames_of(p),disc=True,circles=True)
    np.savez_compressed('dc/'+hashlib.sha256(open(p,'rb').read()).hexdigest(),M=np.packbits(np.array(M,bool),axis=-1),O=O)
