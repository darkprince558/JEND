const C=()=>[{x:0,y:0},{x:1,y:0},{x:1,y:1},{x:0,y:1}];function O(x){return x.every((i,y)=>{const c=x[(y+1)%4],t=x[(y+2)%4];return(c.x-i.x)*(t.y-c.y)-(c.y-i.y)*(t.x-c.x)>.006})}function z(x,i,y,c){const t=new Int16Array(c).fill(y),r=new Int16Array(c).fill(-1);for(let n=0;n<i;n++){const e=x[n]%y,o=Math.floor(x[n]/y);t[o]=Math.min(t[o],e),r[o]=Math.max(r[o],e)}const a=(n,e,o)=>(e.x-n.x)*(o.y-n.y)-(e.y-n.y)*(o.x-n.x),s=[];function h(n,e,o){const l={x:n+.5,y:e+.5};for(;s.length>o+1&&a(s[s.length-2],s[s.length-1],l)<=0;)s.pop();s.push(l)}for(let n=0;n<c;n++)r[n]>=0&&h(r[n],n,0);const M=s.length;for(let n=c-1;n>=0;n--)r[n]>=0&&h(t[n],n,M);for(;s.length>4;){const n=s.length;let e=1/0,o=0;for(let l=0;l<n;l++){const f=s[(l+n-1)%n],u=s[(l+1)%n],d=Math.abs(a(f,s[l],u))/(Math.hypot(f.x-u.x,f.y-u.y)||1);d<e&&(e=d,o=l)}s.splice(o,1)}return s}function U(x,i,y,c){if(x.length!==4)return 0;let t=0;for(let r=0;r<4;r++){const a=x[r],s=x[(r+1)%4],h=x[(r+2)%4];if(a.x<4||a.y<4||a.x>y-4||a.y>c-4)return 0;const M=s.x-a.x,n=s.y-a.y,e=Math.hypot(M,n),o=(M*(h.y-s.y)-n*(h.x-s.x))/(e*Math.hypot(h.x-s.x,h.y-s.y));if(e<Math.min(y,c)*.2||o<.6)return 0;t+=a.x*s.y-a.y*s.x;const l=-n*3/e,f=M*3/e;let u=0,d=0,p=0;for(let g=1;g<=20;g++){const m=a.x+M*g/21,w=a.y+n*g/21,b=i[Math.floor(w+f)*y+Math.floor(m+l)],j=i[Math.floor(w-f)*y+Math.floor(m-l)];b-j>12&&u++,j-b>12&&d++,p+=b}if(Math.max(u,d)<15||p<1500)return 0}return t/2}function L({data:x,width:i,height:y}){const c=Math.min(1,320/Math.max(i,y)),t=Math.round(i*c),r=Math.round(y*c);if(Math.min(t,r)<32)return C();const a=new Uint8Array(t*r);for(let e=0;e<r;e++){const o=Math.floor((e+.5)*y/r)*i;for(let l=0;l<t;l++){const f=(o+Math.floor((l+.5)*i/t))*4;a[e*t+l]=(x[f]*3+x[f+1]*6+x[f+2])/10}}const s=new Uint8Array(t*r);for(let e=1;e<r-1;e++)for(let o=e*t+1;o<(e+1)*t-1;o++){const l=a[o-t-1],f=a[o-t+1],u=a[o+t-1],d=a[o+t+1],p=l+a[o-1]+u-f-a[o+1]-d,g=l+a[o-t]+f-u-a[o+t]-d;s[o]=Math.max(Math.abs(p),Math.abs(g))/3}const h=new Int32Array(t*r),M=new Uint8Array(t*r),n=[-t-1,-t,-t+1,-1,1,t-1,t,t+1];for(const e of[38,20,10]){M.fill(0);let o=t*r*.15,l;for(let f=0;f<s.length;f++){if(s[f]<e||M[f])continue;let u=1;h[0]=f,M[f]=1;for(let g=0;g<u;g++)for(const m of n){const w=h[g]+m;!M[w]&&s[w]>=e&&(M[w]=1,h[u++]=w)}if(u<Math.min(t,r))continue;const d=z(h,u,t,r),p=U(d,a,t,r);p>o&&(l=d,o=p)}if(l){const f=l.reduce((p,g)=>p.x+p.y<g.x+g.y?p:g),u=l.indexOf(f),d=C().map((p,g)=>{const m=l[(g+u)%4];return{x:m.x/t,y:m.y/r}});if(O(d))return d}}return C()}function q([x,i,y,c]){const t=i.x-y.x,r=i.y-y.y,a=c.x-y.x,s=c.y-y.y,h=x.x-i.x+y.x-c.x,M=x.y-i.y+y.y-c.y,n=t*s-r*a,e=(h*s-M*a)/n,o=(t*M-r*h)/n;return{a:i.x-x.x+e*i.x,b:c.x-x.x+o*c.x,c:x.x,d:i.y-x.y+e*i.y,e:c.y-x.y+o*c.y,f:x.y,g:e,h:o}}function X(x,i,y){const{width:c,height:t,data:r}=x,a=(u,d)=>Math.hypot((u.x-d.x)*c,(u.y-d.y)*t),[s,h,M,n]=i,e=Math.max(2,Math.round(Math.max(a(s,h),a(n,M)))),o=Math.max(2,Math.round(Math.max(a(s,n),a(h,M)))),l=new ImageData(e,o),f=q(i);for(let u=0;u<o;u++){const d=(u+.5)/o;for(let p=0;p<e;p++){const g=(p+.5)/e,m=f.g*g+f.h*d+1,w=Math.min(c-1,Math.max(0,(f.a*g+f.b*d+f.c)*c/m-.5)),b=Math.min(t-1,Math.max(0,(f.d*g+f.e*d+f.f)*t/m-.5)),j=Math.floor(w),A=Math.floor(b),R=w-j,D=b-A,v=j<c-1?4:0,F=A<t-1?4*c:0,S=(u*e+p)*4;for(let I=0;I<3;I++){const P=4*(A*c+j)+I,k=r[P]*(1-R)+r[P+v]*R,B=r[P+F]*(1-R)+r[P+F+v]*R,T=k*(1-D)+B*D;l.data[S+I]=y?(T-27)*1.28:T}l.data[S+3]=255}}return l}function _(x){const i=[],y=[0];let c=0;function t(h){i.push(h),c+=typeof h=="string"?h.length:h.size}function r(h){y.push(c),t(y.length-1+` 0 obj
`+h+`
endobj
`)}t(`%PDF-1.4
`),r("<< /Type /Catalog /Pages 2 0 R >>");const a=x.map((h,M)=>3+M*3+" 0 R").join(" ");r("<< /Type /Pages /Kids ["+a+"] /Count "+x.length+" >>");for(const{jpeg:h,width:M,height:n}of x){const e=y.length,o=792/Math.max(M,n),l=(M*o).toFixed(2),f=(n*o).toFixed(2);r("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 "+l+" "+f+"] /Resources << /XObject << /Im "+(e+2)+" 0 R >> >> /Contents "+(e+1)+" 0 R >>");const u="q "+l+" 0 0 "+f+` 0 0 cm /Im Do Q
`;r("<< /Length "+u.length+` >>
stream
`+u+"endstream"),y.push(c),t(e+2+` 0 obj
<< /Type /XObject /Subtype /Image /Width `+M+" /Height "+n+" /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length "+h.size+` >>
stream
`),t(h),t(`
endstream
endobj
`)}const s=c;t(`xref
0 `+y.length+`
0000000000 65535 f\r
`);for(const h of y.slice(1))t(String(h).padStart(10,"0")+` 00000 n\r
`);return t(`trailer
<< /Size `+y.length+` /Root 1 0 R >>
startxref
`+s+`
%%EOF
`),new Blob(i,{type:"application/pdf"})}export{X as a,L as d,C as f,_ as s,O as v};
