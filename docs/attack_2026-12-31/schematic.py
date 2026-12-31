import math,matplotlib; matplotlib.use('Agg')
import matplotlib.pyplot as plt, matplotlib.font_manager as fm
from matplotlib.patches import FancyBboxPatch, FancyArrowPatch, Circle
fm.fontManager.addfont('/usr/share/fonts/truetype/nanum/NanumGothic.ttf')
plt.rcParams['font.family']=['NanumGothic','DejaVu Sans']; plt.rcParams['font.size']=13; plt.rcParams['axes.unicode_minus']=False
INK='#1f2430'; MUT='#6b7280'; ACC='#3b5bdb'; GOOD='#2f9e44'; BAD='#e03131'; AMB='#f08c00'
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
BONES=[(0,1),(1,2),(2,3),(3,4),(0,5),(5,6),(6,7),(7,8),(5,9),(9,10),(10,11),(11,12),(9,13),(13,14),(14,15),(15,16),(13,17),(17,18),(18,19),(19,20),(0,17)]
def hand(ax,x,y,s,o,col=INK,occ=False,lw=2.0):
    P=SHAPE(o)
    for a,b in BONES: ax.plot([x+(P[a][0]-.4)*s,x+(P[b][0]-.4)*s],[y-(P[a][1]-.5)*s,y-(P[b][1]-.5)*s],'-',color=col,lw=lw,solid_capstyle='round',zorder=3)
    if occ: ax.add_patch(Circle((x+(.5-.4)*s,y-(.66-.5)*s),s*.15,color='#111',zorder=4))
def box(ax,x,y,w,h,fc,ec,lw=1.6,z=2): ax.add_patch(FancyBboxPatch((x,y),w,h,boxstyle='round,pad=0.015,rounding_size=0.04',fc=fc,ec=ec,lw=lw,zorder=z))
def arrow(ax,x1,y1,x2,y2,col=INK,lw=2.4,st='-|>',ms=20): ax.add_patch(FancyArrowPatch((x1,y1),(x2,y2),arrowstyle=st,mutation_scale=ms,color=col,lw=lw,zorder=5))
def badge(ax,x,y,n,col=ACC):
    ax.add_patch(Circle((x,y),0.33,fc=col,ec='none',zorder=6)); ax.text(x,y,n,ha='center',va='center',color='white',fontsize=20,weight='bold',zorder=7)

fig=plt.figure(figsize=(14,8.2)); ax=fig.add_axes([0,0,1,1]); ax.set_xlim(0,14); ax.set_ylim(0,8.2); ax.axis('off')
# --- one-line thesis (biggest) ---
ax.text(7,7.78,"서버의 '맞음 / 아님' 한 비트만으로 숨은 손 모양을 알아맞힌다",ha='center',fontsize=23,color=INK,weight='bold')
ax.text(7,7.33,"카메라·영상·정답 없이 — 스무고개처럼  추측 → 정답 확인  반복",ha='center',fontsize=14,color=MUT)

# ===== Block ① 스무고개 =====
box(ax,0.3,3.95,13.4,2.95,'#ffffff','#dde1e6',lw=1.8)
badge(ax,0.95,6.5,'1'); ax.text(1.45,6.5,'한 동작 알아맞히기  (스무고개)',va='center',fontsize=16,color=INK,weight='bold')
# hidden target (server only)
box(ax,0.55,4.25,2.5,1.95,'#f8f9fa','#e5e7eb',lw=1.4)
hand(ax,1.8,5.5,2.0,0.0,col='#adb5bd',occ=True,lw=2.0); ax.text(1.8,6.05,'?',ha='center',fontsize=26,color=BAD,weight='bold')
ax.text(1.8,4.42,'서버만 아는 정답\n(가려서 안 보여줌)',ha='center',fontsize=11,color=MUT)
arrow(ax,3.15,5.2,3.6,5.2,col=INK,lw=2.2)
# three rounds: guess -> O/X
rounds=[(1.0,'아니오',BAD,'✗'),(0.5,'아니오',BAD,'✗'),(0.0,'예!',GOOD,'○')]
x0=3.95
for i,(o,word,col,mark) in enumerate(rounds):
    cx=x0+i*3.2
    # attacker guess
    hand(ax,cx+0.55,5.5,1.7,o,col=ACC,lw=2.0)
    ax.text(cx+0.55,6.35,'"이 모양인가요?"',ha='center',fontsize=11,color=ACC)
    arrow(ax,cx+1.25,5.35,cx+1.75,5.35,col=MUT,lw=2.0,ms=16)
    # server O/X (most prominent)
    ax.add_patch(Circle((cx+2.35,5.35),0.52,fc=col,ec='none',zorder=4))
    ax.text(cx+2.35,5.35,mark,ha='center',va='center',color='white',fontsize=30,weight='bold',zorder=5)
    ax.text(cx+2.35,4.55,word,ha='center',fontsize=14,color=col,weight='bold')
    if i<2: ax.text(cx+2.95,5.35,'→',ha='center',va='center',fontsize=20,color=MUT)
# leak callout
ax.text(x0+2*3.2+2.35,4.18,'↑ 이 한 글자(O/X)가 유출돼서 뚫린다',ha='center',fontsize=12.5,color=BAD,weight='bold')

# ===== Block ② 이어붙여 제출 =====
box(ax,0.3,1.75,13.4,1.95,'#ffffff','#dde1e6',lw=1.8)
badge(ax,0.95,3.3,'2'); ax.text(1.45,3.3,'알아맞힌 손모양을 이어붙여 제출',va='center',fontsize=16,color=INK,weight='bold')
seq=[0.0,0.9,0.1]
for i,o in enumerate(seq):
    cx=4.2+i*2.6; hand(ax,cx,2.55,1.9,o,col=GOOD,lw=2.2); ax.text(cx,1.95,f'kf{i}',ha='center',fontsize=12,color=INK,weight='bold')
    if i<len(seq)-1: arrow(ax,cx+0.7,2.55,cx+1.9,2.55,col='#868e96',lw=3.0,ms=20)
arrow(ax,4.2+2*2.6+0.7,2.55,11.0,2.55,col=ACC,lw=3.0)
box(ax,11.1,2.25,2.4,0.62,'#e7ecfd','#c3cefb',lw=1.4); ax.text(12.3,2.56,'제출 → 통과',ha='center',fontsize=13.5,color=ACC,weight='bold')

# ===== results: two big numbers =====
ax.text(3.5,1.28,'통과율',ha='center',fontsize=13,color=MUT)
ax.text(3.5,0.55,'100%',ha='center',fontsize=30,color=GOOD,weight='bold')
ax.text(3.5,0.12,'80/80 로컬 · 25/25 배포 (블라인드)',ha='center',fontsize=10,color=MUT)
ax.text(10.5,1.28,'점수',ha='center',fontsize=13,color=MUT)
ax.text(10.5,0.55,'0.78  >  사람 0.66',ha='center',fontsize=28,color=ACC,weight='bold')
ax.text(10.5,0.12,'최소 0.70 · HaMeR 0.72 · 임계값 0.25',ha='center',fontsize=10,color=MUT)
ax.plot([7,7],[0.1,1.5],color='#e5e7eb',lw=1.2)
fig.savefig('figs/fig_oracle_overview.png',dpi=170,bbox_inches='tight'); plt.close(fig)
print('overview v2 ok')
