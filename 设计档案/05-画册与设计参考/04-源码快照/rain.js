    rain(id) {
      const r=rnd(93), tag='valley'+id, paint=n=>`url(#${tag}${n})`;
      const wash=(n,colors)=>`<linearGradient id="${tag}${n}" x2="0" y2="1">${colors.map((c,i)=>`<stop offset="${i/(colors.length-1)}" stop-color="${c}"/>`).join('')}</linearGradient>`;
      let body=`<defs>${wash('sky',['#193742','#427170','#9bb4a2','#f9d79f','#c5c2a3'])}${wash('lake',['#95b19d','#326467','#12383e','#0a222b'])}<radialGradient id="${tag}mist"><stop stop-color="#ffe4ac" stop-opacity=".68"/><stop offset="1" stop-color="#ffe6b5" stop-opacity="0"/></radialGradient></defs>
      <rect width="800" height="410" fill="${paint('sky')}"/><circle cx="518" cy="289" r="255" fill="${paint('mist')}"/><circle cx="518" cy="192" r="42" fill="#ffb178"/><circle cx="518" cy="192" r="48" stroke="#ffe8be" stroke-width=".65" fill="none" opacity=".72"/>`;
      body+=arr(410,i=>{const x=r()*800,y=r()*360;return `<path d="M${r2(x)} ${r2(y)}l-2 ${r2(4+r()*25)}" stroke="#e3eee0" stroke-width=".7" opacity="${r2(.055+.26*r())}"/>`});
      const ridge=(j,x)=>{
        const a=[.65,.78,.88,.96,1,1][j],u=x/800;
        const y=278+j*26-Math.pow(Math.abs(u-[.60,.52,.67,.56,.68,.52][j]),1.25)*[295,280,320,390,350,342][j];
        return y+a*(Math.sin(x/61+j*7)*26+Math.sin(x/23+j)*9+Math.cos(x/9+2*j)*3+Math.cos(x/3+j)*1.6+Math.sin(x*1.8)*.8);
      };
      const colors=['#71918a','#4a7876','#315f63','#1d4a51','#123740','#0b2933'];
      colors.forEach((c,j)=>{
        const line=k=>arr(203,i=>{let x=i*4-4;return (i?'L':'M')+x+' '+r2(ridge(j,x+k*.45)+k*(3.8+Math.sin(x/100+j)*.9)+r()*.9)});
        body+=`<path d="${line(0)}V500H0Z" fill="${c}"/>`;
        body+=arr(30,k=>`<path d="${line(k)}" fill="none" stroke="${j===4&&k===3?'#ffb375':'#d3e3c8'}" stroke-width="${k===0?1.3:.68}" opacity="${r2((k===0?.82:j===4&&k===3?1:.44)*(1-k/35))}"/>`);
      });
      body+=`<rect y="379" width="800" height="221" fill="${paint('lake')}"/>`;
      body+=arr(630,i=>{let a=r(),x=i%4?r()*800:518+(r()-.5)*(40+a*160);return `<path d="M${r2(x)} ${r2(379+a*221)}h${r2(2+r()*38)}" stroke="${i%4?'#b9d4c5':'#ffd69d'}" opacity="${r2((i%4?.42:.96)*r()*(1-a*.8))}" stroke-width="${r2(.45+r())}"/>`});
      body+=arr(2,j=>`<path d="M${j?800:0} 373L${j?630:240} 379L${j?804:-4} ${j?414:446}Z" fill="#0b2933"/>`);
      body+=arr(10,i=>`<ellipse cx="${i<5?235:630}" cy="${i<5?475:435}" rx="${8+9*(i%5)}" ry="${1+1.3*(i%5)}" fill="none" stroke="#aecfc4" opacity="${.7-i%5*.12}"/>`);
      body+=`<g fill="#fff1cf" font-family="Georgia,serif" font-size="13" letter-spacing="4"><text x="44" y="53">RAIN IN THE VALLEY</text><text x="44" y="562" font-size="11">07 DAYS　/　12 SEC</text></g><g class="score" stroke="#f6d29f">${arr(98,i=>{let h=1+r()*(5+24*Math.exp(-(((i-49)/10)**2))+10*Math.exp(-(((i-22)/6)**2)));return `<path d="M${280+i*2.5} ${r2(556-h*.5)}v${r2(h)}"/>`})}</g>`;
      return wrap(id,'#153841',body,.16);
    },
