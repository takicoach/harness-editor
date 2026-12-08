// SPDX-License-Identifier: MIT
// Liquid-metal shader supplied with the approved editor mock.
  const VERT='attribute vec2 a_pos;void main(){gl_Position=vec4(a_pos,0.0,1.0);}';
  const FRAG=`precision highp float;uniform vec2 u_res;uniform float u_time;uniform float u_rep;uniform float u_angle;uniform float u_speed;uniform float u_hue;uniform float u_sat;uniform float u_rb;
mat2 rot(float a){float c=cos(a),s=sin(a);return mat2(c,-s,s,c);}
vec3 hue2rgb(float h){h=fract(h/360.0)*6.0;return clamp(abs(mod(h+vec3(0.0,4.0,2.0),6.0)-3.0)-1.0,0.0,1.0);}
float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453123);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);vec2 u=f*f*(3.0-2.0*f);return mix(mix(hash(i),hash(i+vec2(1.0,0.0)),u.x),mix(hash(i+vec2(0.0,1.0)),hash(i+vec2(1.0,1.0)),u.x),u.y);}
float fbm(vec2 p){float v=0.0,a=0.5;for(int i=0;i<3;i++){v+=a*noise(p);p=p*2.02+11.0;a*=0.5;}return v;}
void main(){vec2 p=gl_FragCoord.xy/u_res-0.5;p.x*=u_res.x/u_res.y;p*=rot(radians(u_angle));float tm=u_time*u_speed;float t=tm*0.18;float scale=0.28+u_rep*0.5;
float w1=fbm(p*scale+vec2(t,t*0.7));float w2=fbm(p*scale*1.5-vec2(t*0.8,t));float warp=(w1+w2)*u_rep*2.4;
float bands=sin((p.x+p.y)*(0.6+u_rep*1.4)+warp+tm*2.0);float m=smoothstep(0.0,1.0,abs(bands));float spec=pow(1.0-abs(bands),7.0);
vec3 col=mix(vec3(0.04,0.05,0.07),vec3(0.55,0.58,0.62),m);col=mix(col,vec3(0.97,0.98,1.0),spec);col=vec3(dot(col,vec3(0.2126,0.7152,0.0722)));float hh=mix(u_hue,u_time*16.0,u_rb);col*=mix(vec3(1.0),hue2rgb(hh),mix(u_sat,0.5,u_rb));gl_FragColor=vec4(col,1.0);}`;

/** 金の色相（度）と掛ける強さ。白い光りが #f7dea0、中間が #94855e あたりになり、アイコンの金（#c9b580）と同じ色相に乗る。 */
const GOLD_HUE = 43.6;
const GOLD_SATURATION = 0.36;

function compile(gl: WebGLRenderingContext, kind: number, source: string) {
  const shader = gl.createShader(kind);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return shader;
  gl.deleteShader(shader);
  return null;
}

/**
 * 縁の canvas を表示の大きさ × 画素密度に合わせる（描く元の絵より大きければ縦横比を保って縮める）。
 * 以前は 1×1 で、AI の縁は 1 点の色を引き伸ばした平らな 1 色になり、金属の筋が流れず時々白く光るだけだった（Air の報告 11/29）。
 */
function fitRim(canvas: HTMLCanvasElement, maxWidth: number, maxHeight: number) {
  const box = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const width = box.width * dpr, height = box.height * dpr;
  if (!(width > 0 && height > 0)) return false;
  const scale = Math.min(1, maxWidth / width, maxHeight / height);
  const nextWidth = Math.max(1, Math.round(width * scale)), nextHeight = Math.max(1, Math.round(height * scale));
  if (canvas.width === nextWidth && canvas.height === nextHeight) return false;
  canvas.width = nextWidth;
  canvas.height = nextHeight;
  return true;
}

/**
 * 1 枚で銀と金の静止画（時計の縁・主なボタンの縁）と、AI の縁（金属の筋が流れ、色は金 1 つ）を描く。表示面に WebGL コンテキストを増やさない。
 * goldHost は金の静止画を出す要素（省くと root）。ホームは縁を AI のボタンの囲いだけに掛け、金の静止画だけホーム全体へ出す。
 */
export function mountSteelRims(root: HTMLElement, goldHost: HTMLElement = root): (() => void) | undefined {
  if (typeof WebGLRenderingContext === 'undefined') return;
  const source = document.createElement('canvas');
  source.width = 360;
  source.height = 120;
  const gl = source.getContext('webgl', { alpha: false, preserveDrawingBuffer: true });
  if (!gl) return;

  const vertex = compile(gl, gl.VERTEX_SHADER, VERT);
  const fragment = compile(gl, gl.FRAGMENT_SHADER, FRAG);
  const program = gl.createProgram();
  const buffer = gl.createBuffer();
  const release = () => {
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);
    gl.deleteProgram(program);
    gl.deleteBuffer(buffer);
    if (!gl.isContextLost()) gl.getExtension('WEBGL_lose_context')?.loseContext();
  };
  if (!vertex || !fragment || !program || !buffer) { release(); return; }
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) { release(); return; }
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const position = gl.getAttribLocation(program, 'a_pos');
  gl.enableVertexAttribArray(position);
  gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
  const uniform = (name: string) => gl.getUniformLocation(program, name);
  gl.uniform1f(uniform('u_rep'), 1.5);
  gl.uniform1f(uniform('u_angle'), 90);
  gl.uniform1f(uniform('u_speed'), 0.4);
  // 金はアプリのアイコンの主バー（#c9b580）と同じ色相。色は時間で巡らせず（u_rb = 0）、同じ金属の絵に、銀は彩度 0、金は GOLD_SATURATION で色を掛ける。
  gl.uniform1f(uniform('u_hue'), GOLD_HUE);
  gl.uniform1f(uniform('u_rb'), 0);
  const resolution = uniform('u_res'), time = uniform('u_time'), saturation = uniform('u_sat');
  const draw = (seconds: number, width: number, height: number, gold: boolean) => {
    gl.viewport(0, 0, width, height);
    gl.uniform2f(resolution, width, height);
    gl.uniform1f(time, seconds);
    gl.uniform1f(saturation, gold ? GOLD_SATURATION : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
  draw(3.2, source.width, source.height, false);
  root.style.setProperty('--steel-silver-rim', `url("${source.toDataURL()}")`);
  draw(3.2, source.width, source.height, true);
  goldHost.style.setProperty('--steel-gold-rim', `url("${source.toDataURL()}")`);

  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  const forced = window.matchMedia('(forced-colors: active)');
  /**
   * 縁の canvas ごとの状態。ホームの帯・縦タブの「AI に頼む」など、囲いの中の [data-steel-ai-rim] 全部を流す。
   * WebGL は上の 1 つだけで、毎コマ canvas ごとに大きさを合わせて描き、その canvas へ写す（24 コマ/秒 × canvas の数。1 つは高々 360×120 の画素）。
   */
  interface Rim { context: CanvasRenderingContext2D | null; stillPainted: boolean; resized: boolean }
  const rims = new Map<HTMLCanvasElement, Rim>();
  let frame = 0;
  let last = -Infinity;
  let lost = false;
  const resize = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(entries => refit(entries.map(entry => entry.target as HTMLCanvasElement))) : null;
  let density: MediaQueryList | null = null;
  const origin = performance.now();
  let painted = 3.2;
  const paint = (target: HTMLCanvasElement, rim: Rim, seconds: number) => {
    if (!rim.context) return;
    const { width, height } = target;
    draw(seconds, width, height, true);
    // WebGL の (0,0) は左下。描いた範囲は元の絵の下端に入る。
    rim.context.drawImage(source, 0, source.height - height, width, height, 0, 0, width, height);
  };
  const still = () => reduced.matches || document.documentElement.hasAttribute('data-reduce-motion');
  const available = () => !forced.matches && !lost;
  const flowing = (target: HTMLCanvasElement, rim: Rim) => !!rim.context && available() && !still() && !document.hidden && !target.closest('button')?.disabled;
  const tick = (now: number) => {
    if (now - last >= 1000 / 24) {
      painted = (now - origin) / 1000;
      for (const [target, rim] of rims) if (flowing(target, rim)) paint(target, rim, painted);
      last = now;
    }
    frame = requestAnimationFrame(tick);
  };
  const sync = () => {
    // 外れた canvas を手放し、新しく出た canvas を加える（測るのは加えた時だけ）。
    for (const target of [...rims.keys()]) if (!target.isConnected || !root.contains(target)) { rims.delete(target); resize?.unobserve(target); }
    for (const target of root.querySelectorAll<HTMLCanvasElement>('[data-steel-ai-rim]')) {
      if (rims.has(target)) continue;
      const rim: Rim = { context: target.getContext('2d'), stillPainted: false, resized: fitRim(target, source.width, source.height) };
      rims.set(target, rim);
      resize?.observe(target);
    }
    const isStill = still(), canDraw = available();
    let any = false;
    for (const [target, rim] of rims) {
      if (flowing(target, rim)) any = true;
      // 大きさが変わると canvas の中身は消える。止まっている間（無効・裏）も今の絵を描き直して空にしない。
      if (rim.context && canDraw && rim.resized && !isStill) paint(target, rim, painted);
      rim.resized = false;
      if (rim.context && canDraw && isStill && !rim.stillPainted) { paint(target, rim, 3.2); rim.stillPainted = true; }
      if (!isStill) rim.stillPainted = false;
    }
    if (any && !frame) frame = requestAnimationFrame(tick);
    if (!any && frame) { cancelAnimationFrame(frame); frame = 0; }
  };
  // 測り直すのは大きさが変わり得る時だけ（ResizeObserver・窓の大きさ・画素密度）。画面の中身の変化では測らない。
  function refit(targets: Iterable<HTMLCanvasElement> = rims.keys()) {
    let changed = false;
    for (const target of targets) {
      const rim = rims.get(target);
      if (!rim || !fitRim(target, source.width, source.height)) continue;
      rim.resized = true;
      rim.stillPainted = false;
      changed = true;
    }
    if (changed) sync();
  }
  const refitAll = () => refit();
  // 画素密度の違う画面へ窓を移した時。大きさは同じでも描く画素数が変わる。今の密度の問い合わせが外れたら次の密度で聞き直す。
  function watchDensity() {
    density?.removeEventListener('change', onDensity);
    density = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    density.addEventListener('change', onDensity);
  }
  function onDensity() {
    watchDensity();
    refit();
  }
  const clearAll = () => { for (const [target, rim] of rims) rim.context?.clearRect(0, 0, target.width, target.height); };
  const onLost = () => {
    lost = true;
    clearAll();
    root.style.removeProperty('--steel-silver-rim');
    goldHost.style.removeProperty('--steel-gold-rim');
    sync();
  };
  const observer = new MutationObserver(sync);
  observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] });
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-reduce-motion'] });
  reduced.addEventListener('change', sync);
  forced.addEventListener('change', sync);
  document.addEventListener('visibilitychange', sync);
  window.addEventListener('resize', refitAll);
  watchDensity();
  source.addEventListener('webglcontextlost', onLost);
  sync();

  return () => {
    if (frame) cancelAnimationFrame(frame);
    observer.disconnect();
    resize?.disconnect();
    reduced.removeEventListener('change', sync);
    forced.removeEventListener('change', sync);
    document.removeEventListener('visibilitychange', sync);
    window.removeEventListener('resize', refitAll);
    density?.removeEventListener('change', onDensity);
    source.removeEventListener('webglcontextlost', onLost);
    root.style.removeProperty('--steel-silver-rim');
    goldHost.style.removeProperty('--steel-gold-rim');
    clearAll();
    release();
  };
}
