/* Generado desde T-Eco Hub (web/src/llegada/gota.ts, `npm run gota -w web`). No editar aquí. */
(function(){var e=e=>e**1.5,t=(e,t)=>Math.hypot(Math.max(e,innerWidth-e),Math.max(t,innerHeight-t))+60,n=e=>`radial-gradient(circle, transparent ${e*.94}px, #000 ${e+4}px)`,r=e=>e.animate([{scale:1},{scale:1.045},{scale:1}],{duration:1700,delay:350,iterations:1/0,easing:`ease-in-out`}),i=`teco_gota`,a=`
attribute vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }
`,o=`
precision highp float;
uniform vec2 uTam;
uniform float uDpr;
uniform vec2 uCentro;
uniform float uRadio;
uniform float uSentido;
uniform float uTiempo;
uniform float uVida;

void main() {
  if (uRadio <= 0.0) {
    gl_FragColor = vec4(0.0, 0.0, 0.0, uSentido > 0.0 ? 1.0 : 0.0);
    return;
  }
  vec2 p = vec2(gl_FragCoord.x, uTam.y - gl_FragCoord.y) / uDpr - uCentro;
  float dist = max(length(p), 0.001);
  float ang = atan(p.y, p.x);

  // El borde tiembla como una gota con tension superficial: mas al nacer, nada al final.
  float temblor = 0.050 * sin(2.0 * ang + uTiempo * 9.0)
                + 0.032 * sin(3.0 * ang - uTiempo * 12.0 + 1.3)
                + 0.016 * sin(5.0 * ang + uTiempo * 16.0 + 0.6);
  float d = dist - uRadio * (1.0 + uVida * temblor);
  float s = uSentido * d; // > 0: lado negro; < 0: lado de la pagina

  float negro = smoothstep(-1.0, 1.0, s);
  float luz = dot(p / dist, normalize(vec2(-0.55, -0.83)));
  vec3 iris = 0.5 + 0.5 * cos(6.2832 * (vec3(0.0, 0.33, 0.67) + d / 70.0 + ang / 3.1416));

  // Ondas: nacen en el borde y avanzan hacia afuera.
  float frente = smoothstep(0.0, 70.0, uTiempo * 1100.0 - d);
  float onda = cos(d / 5.6 - uTiempo * 24.0) * exp(-abs(d) / 120.0) * uVida * frente;
  float pendiente = onda * (0.5 + 0.5 * luz);
  float cresta = pow(max(pendiente, 0.0), 1.6);
  float valle = max(-pendiente, 0.0);

  // Menisco: el grueso del agua, del lado de la pagina.
  float ancho = clamp(uRadio * 0.2, 8.0, 44.0);
  float x = clamp(-s / ancho, 0.0, 1.0);
  float menisco = pow(1.0 - x, 2.2) * (1.0 - negro);
  float filo = exp(-pow((s + 2.5) / 2.2, 2.0)) * (0.35 + 0.65 * max(luz, 0.0));
  float reflejo = exp(-pow((s + ancho * 0.55) / (ancho * 0.16), 2.0)) * max(-luz, 0.0) * 0.5;
  float fuerza = 0.25 + 0.75 * uVida;

  vec3 claro = mix(vec3(0.72, 0.88, 1.0), iris, 0.45);
  vec3 brillo = claro * (filo * 0.95 + reflejo) * fuerza
              + mix(vec3(0.6, 0.8, 1.0), iris, 0.35) * cresta * mix(0.35, 0.5, negro);
  float opaco = max(negro, (menisco * 0.5 + valle * 0.14 * (1.0 - negro)) * fuerza);

  // Alfa premultiplicado: la luz tambien tapa un poco, para que se vea sobre paginas claras.
  float alfa = clamp(max(opaco, max(brillo.r, max(brillo.g, brillo.b))), 0.0, 1.0);
  gl_FragColor = vec4(min(brillo, vec3(alfa)), alfa);
}
`;function s(e){let t=e.getContext(`webgl`,{alpha:!0,premultipliedAlpha:!0,antialias:!1});if(!t||t.isContextLost())return null;let n=(e,n)=>{let r=t.createShader(e);return t.shaderSource(r,n),t.compileShader(r),r},r=t.createProgram();if(t.attachShader(r,n(t.VERTEX_SHADER,a)),t.attachShader(r,n(t.FRAGMENT_SHADER,o)),t.linkProgram(r),!t.getProgramParameter(r,t.LINK_STATUS))return console.error(`gota:`,t.getProgramInfoLog(r)),null;t.useProgram(r);let i=t.createBuffer();t.bindBuffer(t.ARRAY_BUFFER,i),t.bufferData(t.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),t.STATIC_DRAW);let s=t.getAttribLocation(r,`aPos`);t.enableVertexAttribArray(s),t.vertexAttribPointer(s,2,t.FLOAT,!1,0,0);let c=e=>t.getUniformLocation(r,e),l=c(`uTam`),u=c(`uDpr`),d=c(`uCentro`),f=c(`uRadio`),p=c(`uSentido`),m=c(`uTiempo`),h=c(`uVida`);return{dibujar(n){let r=Math.min(window.devicePixelRatio||1,1.5),i=Math.round(e.clientWidth*r),a=Math.round(e.clientHeight*r);(e.width!==i||e.height!==a)&&(e.width=i,e.height=a),t.viewport(0,0,i,a),t.uniform2f(l,i,a),t.uniform1f(u,r),t.uniform2f(d,n.x,n.y),t.uniform1f(f,n.radio),t.uniform1f(p,n.sentido===`abrir`?1:-1),t.uniform1f(m,n.tiempo),t.uniform1f(h,n.vida),t.drawArrays(t.TRIANGLES,0,3)},soltar(){t.deleteBuffer(i),t.deleteProgram(r)}}}var c=8e3;function l(){if(!RegExp(`(?:^|; )teco_gota=1`).test(document.cookie))return;let a=document.createElement(`div`);a.setAttribute(`aria-hidden`,`true`),Object.assign(a.style,{position:`fixed`,inset:`0`,zIndex:`2147483647`,background:`#000`});let o=document.createElement(`canvas`);Object.assign(o.style,{position:`absolute`,inset:`0`,width:`100%`,height:`100%`});let l=document.createElement(`img`);l.alt=``,l.src=`data:image/svg+xml;utf8,%3C%3Fxml%20version%3D%221.0%22%20encoding%3D%22UTF-8%22%3F%3E%0A%3Csvg%20id%3D%22Capa_1%22%20data-name%3D%22Capa%201%22%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20xmlns%3Axlink%3D%22http%3A%2F%2Fwww.w3.org%2F1999%2Fxlink%22%20viewBox%3D%220%200%20384.32%20337.76%22%3E%0A%20%20%3Cdefs%3E%0A%20%20%20%20%3Cstyle%3E%0A%20%20%20%20%20%20.cls-1%20%7B%0A%20%20%20%20%20%20%20%20fill%3A%20url(%23Degradado_sin_nombre_515)%3B%0A%20%20%20%20%20%20%7D%0A%0A%20%20%20%20%20%20.cls-2%20%7B%0A%20%20%20%20%20%20%20%20fill%3A%20url(%23Degradado_sin_nombre_761)%3B%0A%20%20%20%20%20%20%7D%0A%0A%20%20%20%20%20%20.cls-3%20%7B%0A%20%20%20%20%20%20%20%20fill%3A%20url(%23Degradado_sin_nombre_773)%3B%0A%20%20%20%20%20%20%7D%0A%20%20%20%20%3C%2Fstyle%3E%0A%20%20%20%20%3ClinearGradient%20id%3D%22Degradado_sin_nombre_515%22%20data-name%3D%22Degradado%20sin%20nombre%20515%22%20x1%3D%220%22%20y1%3D%22202.42%22%20x2%3D%22126.78%22%20y2%3D%22202.42%22%20gradientUnits%3D%22userSpaceOnUse%22%3E%0A%20%20%20%20%20%20%3Cstop%20offset%3D%220%22%20stop-color%3D%22%23ffef26%22%2F%3E%0A%20%20%20%20%20%20%3Cstop%20offset%3D%22.02%22%20stop-color%3D%22%23fee921%22%2F%3E%0A%20%20%20%20%20%20%3Cstop%20offset%3D%22.13%22%20stop-color%3D%22%23fdd70e%22%2F%3E%0A%20%20%20%20%20%20%3Cstop%20offset%3D%22.24%22%20stop-color%3D%22%23fdcb03%22%2F%3E%0A%20%20%20%20%20%20%3Cstop%20offset%3D%22.35%22%20stop-color%3D%22%23fdc800%22%2F%3E%0A%20%20%20%20%20%20%3Cstop%20offset%3D%221%22%20stop-color%3D%22%23f18f34%22%2F%3E%0A%20%20%20%20%3C%2FlinearGradient%3E%0A%20%20%20%20%3ClinearGradient%20id%3D%22Degradado_sin_nombre_773%22%20data-name%3D%22Degradado%20sin%20nombre%20773%22%20x1%3D%2274.14%22%20y1%3D%22186.89%22%20x2%3D%22238.96%22%20y2%3D%22186.89%22%20gradientUnits%3D%22userSpaceOnUse%22%3E%0A%20%20%20%20%20%20%3Cstop%20offset%3D%22.09%22%20stop-color%3D%22%23257cc4%22%20stop-opacity%3D%22.74%22%2F%3E%0A%20%20%20%20%20%20%3Cstop%20offset%3D%22.63%22%20stop-color%3D%22%23257dc4%22%20stop-opacity%3D%22.77%22%2F%3E%0A%20%20%20%20%20%20%3Cstop%20offset%3D%22.78%22%20stop-color%3D%22%234a9ecc%22%2F%3E%0A%20%20%20%20%3C%2FlinearGradient%3E%0A%20%20%20%20%3ClinearGradient%20id%3D%22Degradado_sin_nombre_761%22%20data-name%3D%22Degradado%20sin%20nombre%20761%22%20x1%3D%22189%22%20y1%3D%22152.33%22%20x2%3D%22384.32%22%20y2%3D%22152.33%22%20gradientUnits%3D%22userSpaceOnUse%22%3E%0A%20%20%20%20%20%20%3Cstop%20offset%3D%22.2%22%20stop-color%3D%22%236aab37%22%2F%3E%0A%20%20%20%20%20%20%3Cstop%20offset%3D%22.31%22%20stop-color%3D%22%2393c240%22%2F%3E%0A%20%20%20%20%20%20%3Cstop%20offset%3D%22.91%22%20stop-color%3D%22%2338a331%22%2F%3E%0A%20%20%20%20%3C%2FlinearGradient%3E%0A%20%20%3C%2Fdefs%3E%0A%20%20%3Ccircle%20class%3D%22cls-1%22%20cx%3D%2263.39%22%20cy%3D%22202.42%22%20r%3D%2263.39%22%2F%3E%0A%20%20%3Cpolygon%20class%3D%22cls-3%22%20points%3D%22118.91%20337.76%20178.61%20337.76%20238.96%2036.01%20112.43%2036.01%2074.14%2093.12%20172.53%2094.5%20118.91%20337.76%22%2F%3E%0A%20%20%3Cpolygon%20class%3D%22cls-2%22%20points%3D%22189%20304.67%20244.48%20304.67%20294.12%2059.05%20359.99%2059.05%20384.32%200%20249.67%200%20189%20304.67%22%2F%3E%0A%3C%2Fsvg%3E`,Object.assign(l.style,{position:`absolute`,inset:`0`,margin:`auto`,width:`calc(min(480px, 100vw) * 0.3789)`,maxWidth:`none`,height:`auto`,aspectRatio:`384.32 / 337.76`}),a.append(o,l),document.documentElement.append(a);let u=r(l),d=()=>{if(document.readyState===`loading`)return!1;let e=document.getElementById(`root`);return(!e||e.childElementCount>0)&&!document.querySelector(`[data-gota-espera]`)},f=()=>{let r=location.hostname.split(`.`);document.cookie=`${i}=; Path=/; Max-Age=0${r.length>2?`; Domain=${r.slice(1).join(`.`)}`:``}`,u.pause();let c=s(o),d=0,f=0;c?.dibujar({x:0,y:0,radio:0,sentido:`abrir`,tiempo:0,vida:1}),c&&(a.style.background=`none`);let p=r=>{f+=d?Math.min(50,r-d):0,d=r;let i=Math.min(1,f/850),o=innerWidth/2,s=innerHeight/2,u=t(o,s)*e(i);c?c.dibujar({x:o,y:s,radio:u,sentido:`abrir`,tiempo:f/1e3,vida:(1-i)**.8}):a.style.opacity=String(1-i),l.style.maskImage=n(u),i<1?requestAnimationFrame(p):(c?.soltar(),a.remove())};requestAnimationFrame(p)},p=performance.now(),m=0,h=()=>{m=d()?m+1:0,m>=3||performance.now()-p>c?f():requestAnimationFrame(h)};requestAnimationFrame(h)}try{l()}catch(e){console.error(`gota:`,e)}})();