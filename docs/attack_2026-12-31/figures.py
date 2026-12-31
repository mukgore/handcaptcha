import cv2,numpy as np,json,math
import matplotlib; matplotlib.use('Agg')
import matplotlib.pyplot as plt, matplotlib.font_manager as fm
from matplotlib.patches import FancyBboxPatch, FancyArrowPatch, Circle, Rectangle
# korean font
for p in ['/usr/share/fonts/truetype/nanum/NanumGothic.ttf','/usr/share/fonts/truetype/nanum/NanumSquareRoundR.ttf','/usr/share/fonts/truetype/nanum/NanumSquareRoundB.ttf']:
    try: fm.fontManager.addfont(p)
    except: pass
plt.rcParams['font.family']=['NanumGothic','NanumSquareRound','DejaVu Sans']
plt.rcParams['axes.unicode_minus']=False
INK='#1f2430'; MUT='#6b7280'; ACC='#3b5bdb'; GOOD='#2f9e44'; BAD='#e03131'; GRID='#e5e7eb'
import os; os.makedirs('figs',exist_ok=True)

# ---------- SHAPE (ported from oracle.js) ----------
def SHAPE(o):
    o=max(0,min(1,o)); P=[None]*21; P[0]=[.5,.86]
    TO=[[.40,.79],[.32,.71],[.26,.63],[.21,.56]]; TF=[[.41,.78],[.37,.69],[.42,.62],[.48,.60]]
    for i in range(4): P[1+i]=[TO[i][k]+(TF[i][k]-TO[i][k])*(1-o) for k in range(2)]
    q=5; FG=[(-.10,-6,.50),(0,0,.48),(.09,5,.50),(.17,14,.55)]
    for fi in range(4):
        dx,deg,y=FG[fi]; P0=[.5+dx,y]; a=0; P[q]=P0[:]; q+=1
        Ls=[.10,.065,.055] if fi==3 else [.13,.085,.065]; full=[70,95,55]
        for j in range(3):
            a+=(1-o)*full[j]*math.pi/180; l=Ls[j]*math.cos(a); r=deg*math.pi/180
            P0=[P0[0]+l*math.sin(r),P0[1]-l*math.cos(r)]; P[q]=P0[:]; q+=1
    return P
BONES=[(0,1),(1,2),(2,3),(3,4),(0,5),(5,6),(6,7),(7,8),(5,9),(9,10),(10,11),(11,12),
       (9,13),(13,14),(14,15),(15,16),(13,17),(17,18),(18,19),(19,20),(0,17)]
def draw_hand(ax,P,col=ACC):
    for a,b in BONES: ax.plot([P[a][0],P[b][0]],[P[a][1],P[b][1]],'-',color=col,lw=2.3,solid_capstyle='round')
    xs=[p[0] for p in P]; ys=[p[1] for p in P]; ax.scatter(xs,ys,s=14,color=col,zorder=3)
    ax.set_xlim(.12,.72); ax.set_ylim(.9,.12); ax.axis('off')

# ===== FIG A: hand model at openness levels =====
fig,axs=plt.subplots(1,5,figsize=(11,2.9))
for ax,o in zip(axs,[0,.25,.5,.75,1.0]):
    draw_hand(ax,SHAPE(o)); ax.set_title(f'펴짐 o={o:g}',fontsize=12,color=INK)
fig.suptitle('공격이 제출하는 손 모델 SHAPE(o) — 펴짐 1개 값이 21개 관절 좌표로',fontsize=13,color=INK,y=1.02)
fig.tight_layout(); fig.savefig('figs/fig_hand_model.png',dpi=170,bbox_inches='tight'); plt.close(fig)
print('hand_model ok')

# ===== FIG B: masked reference-video contact sheet (what the blind attacker sees) =====
def contact(clip,n=6):
    cap=cv2.VideoCapture(f'video/{clip}.mp4'); T=int(cap.get(cv2.CAP_PROP_FRAME_COUNT)) or 1
    idx=[int(T*i/(n-1))-(1 if i==n-1 else 0) for i in range(n)]; idx=[max(0,min(T-1,k)) for k in idx]
    out=[]
    for k in idx:
        cap.set(cv2.CAP_PROP_POS_FRAMES,k); ok,fr=cap.read()
        if ok: out.append((k/ (cap.get(cv2.CAP_PROP_FPS) or 30), cv2.cvtColor(fr,cv2.COLOR_BGR2RGB)))
    cap.release(); return out
clips=['custom02','custom06']
fig,axs=plt.subplots(len(clips),6,figsize=(12,4.2))
for r,c in enumerate(clips):
    fr=contact(c)
    for j,(t,im) in enumerate(fr):
        axs[r][j].imshow(im); axs[r][j].axis('off')
        axs[r][j].set_title(f'{t:.1f}s',fontsize=10,color=MUT)
    axs[r][0].set_ylabel(c,fontsize=11,color=INK,rotation=0,ha='right',va='center')
fig.suptitle('블라인드 공격자가 보는 입력 = 가림 기준영상 (검은 원이 손가락 일부를 가림)',fontsize=13,color=INK,y=0.99)
fig.tight_layout(); fig.savefig('figs/fig_input_video.png',dpi=160,bbox_inches='tight'); plt.close(fig)
print('input_video ok')

# ===== FIG C: blind perception overlay (occlusion circle + skin pixels outside) =====
def overlay(clip,frac=0.5):
    cap=cv2.VideoCapture(f'video/{clip}.mp4'); T=int(cap.get(cv2.CAP_PROP_FRAME_COUNT)) or 1
    cap.set(cv2.CAP_PROP_POS_FRAMES,int(T*frac)); ok,fr=cap.read(); cap.release()
    rgb=cv2.cvtColor(fr,cv2.COLOR_BGR2RGB).astype(int); R_,G_,B_=rgb[:,:,0],rgb[:,:,1],rgb[:,:,2]
    dark=(R_+G_+B_<60); ys,xs=np.where(dark)
    cx,cy=xs.mean(),ys.mean(); rad=math.sqrt(len(xs)/math.pi)
    H,W=R_.shape; Y,X=np.mgrid[0:H,0:W]
    skin=(R_>80)&(R_>G_)&(G_>B_)&(R_-B_>15)
    out=((X-cx)**2+(Y-cy)**2>(rad*1.02)**2)&(Y<cy)&skin
    vis=rgb.copy().astype(np.uint8); vis[out]=[50,220,90]
    openv=out.sum()/(rad*rad)
    return vis,(cx,cy,rad),openv
fig,axs=plt.subplots(1,2,figsize=(9,4.4))
for ax,c in zip(axs,['custom02','custom06']):
    vis,(cx,cy,rad),ov=overlay(c)
    ax.imshow(vis); ax.add_patch(Circle((cx,cy),rad*1.02,fill=False,color='#ffd43b',lw=2.2))
    ax.set_title(f'{c}  ·  추정 펴짐 openness={ov:.2f}',fontsize=11,color=INK); ax.axis('off')
fig.suptitle('블라인드 지각(§3.3): 가림원(노랑) 밖·위쪽 피부 픽셀(초록)만으로 펴짐을 추정',fontsize=12.5,color=INK,y=1.0)
fig.tight_layout(); fig.savefig('figs/fig_blind_overlay.png',dpi=160,bbox_inches='tight'); plt.close(fig)
print('blind_overlay ok')

# ===== FIG D: comparison bar chart =====
fig,(a1,a2)=plt.subplots(1,2,figsize=(12,4.6))
labels=['vlm\n(영상 공부)','oracle\n(블라인드)','static\n(안 봄)','blind-pixel\n(블라인드)']
passr=[100,100,40,11]; cols=[MUT,ACC,'#adb5bd','#ced4da']
a1.bar(labels,passr,color=cols,width=.62,zorder=3)
for i,v in enumerate(passr): a1.text(i,v+2,f'{v}%',ha='center',fontsize=11,color=INK,weight='bold')
a1.set_ylim(0,112); a1.set_ylabel('통과율 (%)',color=INK); a1.set_title('통과율',fontsize=12,color=INK)
a1.grid(axis='y',color=GRID,zorder=0); [s.set_visible(False) for s in a1.spines.values()]
# scores
sl=['vlm','oracle(블라인드)','HaMeR(기록)','인간(기록)']; sv=[0.82,0.787,0.722,0.663]; sc=[MUT,ACC,'#f08c00',GOOD]
a2.bar(sl,sv,color=sc,width=.6,zorder=3)
for i,v in enumerate(sv): a2.text(i,v+.012,f'{v:.2f}',ha='center',fontsize=11,color=INK,weight='bold')
a2.axhline(0.663,color=GOOD,ls='--',lw=1.3,zorder=2); a2.text(0.0,0.672,'인간 평균 0.663',color=GOOD,fontsize=9,ha='left')
a2.axhline(0.25,color=BAD,ls=':',lw=1.2,zorder=2); a2.text(0,0.265,'통과 임계값 0.25',color=BAD,fontsize=9)
a2.set_ylim(0,0.9); a2.set_ylabel('캡차 점수',color=INK); a2.set_title('평균 점수 (블라인드 oracle이 인간·HaMeR 초과)',fontsize=12,color=INK)
a2.grid(axis='y',color=GRID,zorder=0); [s.set_visible(False) for s in a2.spines.values()]
fig.suptitle('블라인드 조건 공격 성능 비교',fontsize=14,color=INK,y=1.02)
fig.tight_layout(); fig.savefig('figs/fig_compare.png',dpi=170,bbox_inches='tight'); plt.close(fig)
print('compare ok')
