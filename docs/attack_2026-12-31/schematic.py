import math,matplotlib; matplotlib.use('Agg')
import matplotlib.pyplot as plt, matplotlib.font_manager as fm
from matplotlib.patches import FancyBboxPatch, FancyArrowPatch, Circle
for p in ['/usr/share/fonts/truetype/nanum/NanumGothic.ttf']:
    fm.fontManager.addfont(p)
plt.rcParams['font.family']=['NanumGothic','DejaVu Sans']; plt.rcParams['axes.unicode_minus']=False
INK='#1f2430'; MUT='#6b7280'; ACC='#3b5bdb'; GOOD='#2f9e44'; BAD='#e03131'; AMB='#f08c00'; PANEL='#f1f3f5'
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
def hand(ax,x,y,s,o,col=ACC,occ=False):
    P=SHAPE(o)
    for a,b in BONES: ax.plot([x+(P[a][0]-.4)*s,x+(P[b][0]-.4)*s],[y-(P[a][1]-.5)*s,y-(P[b][1]-.5)*s],'-',color=col,lw=1.6,solid_capstyle='round',zorder=3)
    if occ: ax.add_patch(Circle((x+(.5-.4)*s,y-(.68-.5)*s),s*.14,color='#111',zorder=4))
def box(ax,x,y,w,h,fc,ec,**k): ax.add_patch(FancyBboxPatch((x,y),w,h,boxstyle='round,pad=0.012,rounding_size=0.02',fc=fc,ec=ec,lw=k.get('lw',1.6),zorder=2))
def arrow(ax,x1,y1,x2,y2,col=INK,lw=2,style='-|>'): ax.add_patch(FancyArrowPatch((x1,y1),(x2,y2),arrowstyle=style,mutation_scale=16,color=col,lw=lw,zorder=5))

fig=plt.figure(figsize=(13,7.4)); ax=fig.add_axes([0,0,1,1]); ax.set_xlim(0,13); ax.set_ylim(0,7.4); ax.axis('off')
ax.text(6.5,7.1,'블라인드 매칭-오라클 탐색 공격 (한눈에)',ha='center',fontsize=18,color=INK,weight='bold')
ax.text(6.5,6.72,'영상·정답좌표·클립신원 외운답 없이, 서버의 "맞음/아님" 1비트만으로 숨은 자세를 복원',ha='center',fontsize=11.5,color=MUT)

# --- PART 1: single-keyframe oracle loop ---
box(ax,0.3,3.5,6.0,2.9,'#ffffff','#dde1e6'); ax.text(0.5,6.15,'① 한 키프레임 맞히기 (오라클 탐색)',fontsize=12.5,color=INK,weight='bold')
# candidate hands grid
ax.text(0.55,5.75,'펴짐 격자 후보 o = 1, 0, .5, .8, …',fontsize=10.5,color=INK)
cand=[1,0,.5,.8,.2]
for i,o in enumerate(cand):
    hand(ax,0.8+i*0.72,5.0,0.95,o,col=MUT)
    ax.text(0.8+i*0.72,4.42,f'{o:g}',ha='center',fontsize=8.5,color=MUT)
ax.text(0.8+5*0.72,5.0,'…',fontsize=14,color=MUT,va='center')
arrow(ax,3.3,4.25,3.3,3.98,col=ACC)
box(ax,1.2,3.62,4.2,0.34,'#e7ecfd','#c3cefb',lw=1.2)
ax.text(3.3,3.79,'각 후보 → POST /api/match',ha='center',fontsize=10.5,color=ACC,weight='bold')
# oracle reply bubble on right
box(ax,4.55,4.55,1.55,1.4,'#fff4e6','#ffd8a8'); ax.text(5.33,5.72,'서버',ha='center',fontsize=9.5,color=AMB,weight='bold')
ax.text(5.33,5.33,'38° 이내?',ha='center',fontsize=10.5,color=INK)
ax.text(5.33,4.98,'예 / 아니오',ha='center',fontsize=11,color=AMB,weight='bold')
ax.text(5.33,4.68,'(1비트 오라클)',ha='center',fontsize=8.5,color=MUT)
arrow(ax,4.1,5.0,4.52,5.1,col=AMB)
arrow(ax,5.33,4.53,4.0,3.95,col=GOOD,style='-|>')
ax.text(4.75,4.2,'"예"가 나온 o =\n이 키프레임의 펴짐값',fontsize=9,color=GOOD,ha='center')
ax.text(0.5,3.33,'키프레임당 ~21쿼리  ·  서버 상한 150회에 한참 못 미침',fontsize=9,color=MUT)

# --- PART 2: full sequence reconstruction ---
box(ax,6.7,3.5,6.0,2.9,'#ffffff','#dde1e6'); ax.text(6.9,6.15,'② 전체 시퀀스 복원 → 제출',fontsize=12.5,color=INK,weight='bold')
ax.text(6.95,5.78,'키프레임 0 → 1 → … 를 차례로 복원 (가려진 자세를 다시 세움)',fontsize=10,color=INK)
seq=[1.0,0.1,0.75,0.0]
for i,o in enumerate(seq):
    hand(ax,7.5+i*1.25,4.9,1.05,o,col=ACC,occ=True)
    ax.text(7.5+i*1.25,4.28,f'kf{i}',ha='center',fontsize=9,color=INK,weight='bold')
    if i<len(seq)-1: arrow(ax,7.95+i*1.25,4.9,8.1+i*1.25,4.9,col='#adb5bd',lw=1.6)
ax.text(9.7,4.05,'전환 구간: 찾은 양끝 o를 smoothstep 보간 → 궤적',fontsize=9.3,color=MUT,ha='center')
arrow(ax,9.7,3.95,9.7,3.7,col=ACC)
box(ax,8.2,3.55,3.0,0.34,'#e7ecfd','#c3cefb',lw=1.2); ax.text(9.7,3.72,'POST /api/submit',ha='center',fontsize=10.5,color=ACC,weight='bold')

arrow(ax,6.35,4.95,6.72,4.95,col=INK,lw=2.4)
ax.text(6.53,5.2,'반복',fontsize=9.5,color=INK,ha='center')

# --- result banner ---
box(ax,0.3,0.45,12.4,2.7,PANEL,'#dde1e6')
ax.text(6.5,2.82,'결과 (블라인드 조건, 영상 미사용)',ha='center',fontsize=13,color=INK,weight='bold')
res=[('통과율','100%','80/80 로컬 · 25/25 배포',GOOD),
     ('평균 점수','0.78','최소 0.70',ACC),
     ('인간(기록)','0.663','HaMeR 0.722',AMB),
     ('판정','인간 초과','통과율·점수 모두',BAD)]
for i,(t,v,s,c) in enumerate(res):
    x=1.1+i*2.95; box(ax,x,0.85,2.5,1.65,'#ffffff','#e5e7eb',lw=1.3)
    ax.text(x+1.25,2.18,t,ha='center',fontsize=10.5,color=MUT)
    ax.text(x+1.25,1.6,v,ha='center',fontsize=21,color=c,weight='bold')
    ax.text(x+1.25,1.05,s,ha='center',fontsize=8.8,color=MUT)
fig.savefig('figs/fig_oracle_overview.png',dpi=165,bbox_inches='tight'); plt.close(fig)
print('oracle_overview ok')
