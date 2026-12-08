import { EMPTY_CROP, type ClipCrop, type VisualMask } from '../../core/sequence/model';
import { colorGradeUniformRows, colorWheelTransfers, defaultColorGrade, type ColorGrade } from '../../core/colorGrade';
import { CURVE_TABLE_SIZE, curveTable, isIdentityColorCurves, type ColorCurves } from '../../core/colorCurves';
import { selectiveHslUniform } from '../../core/colorHsl';
import type { ChromaKey } from '../../core/sequence/chromaKey';
import { MAX_VISUAL_MASKS } from '../../core/sequence/visualMask';
import type { CubeLut, RGB } from './lut';
import { PREVIEW_WEBGL2_UNAVAILABLE } from './previewError';

export interface CompositeLayer {
  id: string;
  source: TexImageSource;
  /** Pixel bounds in the output canvas, with rotation about the bounds' center. */
  x: number;
  y: number;
  width: number;
  height: number;
  rotation?: number;
  flipH?: boolean;
  flipV?: boolean;
  opacity?: number;
  crop?: ClipCrop;
  mask?: VisualMask;
  extraMasks?: readonly VisualMask[];
  maskInverted?: boolean;
  maskFeatherScale?: number;
  grade?: ColorGrade;
  chromaKey?: ChromaKey;
  lut?: { table: CubeLut; intensity: number };
}
const VERTEX = `#version 300 es
in vec2 aPosition;
uniform vec2 uResolution;
uniform vec4 uBounds;
uniform float uRotation;
uniform vec2 uFlip;
out vec2 vUv;
out vec2 vCropUv;
void main() {
  vec2 local = (aPosition - 0.5) * uBounds.zw;
  float c = cos(uRotation), s = sin(uRotation);
  vec2 pixel = vec2(c * local.x - s * local.y, s * local.x + c * local.y) + uBounds.xy + uBounds.zw / 2.0;
  gl_Position = vec4(pixel.x / uResolution.x * 2.0 - 1.0, 1.0 - pixel.y / uResolution.y * 2.0, 0.0, 1.0);
  vUv = mix(aPosition, 1.0 - aPosition, uFlip);
  vCropUv = aPosition;
}`;
const FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler3D;
uniform sampler2D uSource;
uniform sampler2D uCurves;
uniform sampler3D uLut;
uniform bool uUseCurves;
uniform vec4 uHsl;
uniform vec3 uKeyColor;
uniform vec2 uKeyLimits;
uniform vec4 uColor0, uColor1, uColor2;
uniform vec3 uSlope, uIntercept, uAmplitude, uExponent;
uniform vec3 uDomainMin, uDomainMax;
uniform float uLutSize, uIntensity, uOpacity;
uniform vec4 uCrop, uMaskRect[${MAX_VISUAL_MASKS}];
uniform vec2 uResolution;
uniform vec2 uMaskInfo[${MAX_VISUAL_MASKS}];
uniform int uMaskCount;
uniform bool uMaskInverted;
in vec2 vUv;
in vec2 vCropUv;
out vec4 outColor;
vec4 curveSample(float inputValue) {
  int last = textureSize(uCurves, 0).x - 1;
  float position = clamp(inputValue, 0.0, 1.0) * float(last);
  int left = int(position);
  return mix(texelFetch(uCurves, ivec2(left, 0), 0),
    texelFetch(uCurves, ivec2(min(left + 1, last), 0), 0), fract(position));
}
vec3 colorInHueRange(vec3 rgb) {
  float high = max(rgb.r, max(rgb.g, rgb.b)), low = min(rgb.r, min(rgb.g, rgb.b));
  float delta = high - low;
  if (delta < 0.00001) return rgb;
  float h = high == rgb.r ? (rgb.g-rgb.b)/delta :
    high == rgb.g ? 2.0+(rgb.b-rgb.r)/delta : 4.0+(rgb.r-rgb.g)/delta;
  h = fract(h/6.0);
  float distanceFromCenter = abs(fract(h-uHsl.x+0.5)-0.5);
  float weight = uHsl.y >= 0.5 ? 1.0 : 1.0-smoothstep(uHsl.y*0.8,uHsl.y,distanceFromCenter);
  if (weight <= 0.0) return rgb;
  float lightness = (high+low)/2.0;
  float saturation = delta/(1.0-abs(2.0*lightness-1.0));
  float nextLight = clamp(lightness+uHsl.w*weight,0.0,1.0);
  float nextSaturation = clamp(saturation+uHsl.z*weight,0.0,1.0);
  vec3 hue = clamp(abs(mod(h*6.0+vec3(0.0,4.0,2.0),6.0)-3.0)-1.0,0.0,1.0);
  return clamp(nextLight+(hue-0.5)*(1.0-abs(2.0*nextLight-1.0))*nextSaturation,0.0,1.0);
}
vec3 lookup(vec3 inputColor) {
  vec3 p = clamp((inputColor - uDomainMin) / (uDomainMax - uDomainMin), 0.0, 1.0) * (uLutSize - 1.0);
  vec3 base = floor(p), f = fract(p), result = vec3(0.0);
  // Fixed trilinear interpolation also works where float-texture linear filtering is unavailable.
  for (int b = 0; b < 2; b++) for (int g = 0; g < 2; g++) for (int r = 0; r < 2; r++) {
    vec3 corner = vec3(float(r), float(g), float(b));
    vec3 weight = mix(1.0 - f, f, corner);
    vec3 uvw = (min(base + corner, vec3(uLutSize - 1.0)) + 0.5) / uLutSize;
    result += texture(uLut, uvw).rgb * weight.x * weight.y * weight.z;
  }
  return result;
}
void main() {
  if (vCropUv.x < uCrop.x || vCropUv.y < uCrop.y || vCropUv.x > 1.0 - uCrop.z || vCropUv.y > 1.0 - uCrop.w) discard;
  float maskAlpha = 1.0;
  if (uMaskCount > 0) {
    vec2 pixel = vec2(gl_FragCoord.x, uResolution.y - gl_FragCoord.y);
    maskAlpha = 0.0;
    for (int i = 0; i < uMaskCount; ++i) {
      vec2 radius = uMaskRect[i].zw * uResolution;
      vec2 delta = abs(pixel - uMaskRect[i].xy * uResolution);
      float distance = uMaskInfo[i].x < 1.5
        ? min(radius.x - delta.x, radius.y - delta.y)
        : (1.0 - length(delta / radius)) * min(radius.x, radius.y);
      float alpha = uMaskInfo[i].y > 0.0 ? smoothstep(0.0, uMaskInfo[i].y, distance) : float(distance > 0.0);
      maskAlpha = max(maskAlpha, alpha);
    }
    if (uMaskInverted) maskAlpha = 1.0 - maskAlpha;
    if (maskAlpha <= 0.0) discard;
  }
  vec4 source = texture(uSource, vUv);
  if (uKeyLimits.x >= 1.0) {
    float tolerance = uKeyLimits.x - 1.0;
    float keyDistance = distance(source.rgb, uKeyColor) / sqrt(3.0);
    float keep = uKeyLimits.y > 0.0 ? smoothstep(tolerance, tolerance+uKeyLimits.y, keyDistance)
      : float(keyDistance > tolerance);
    maskAlpha *= keep;
  }
  vec4 rgb1 = vec4(source.rgb, 1.0);
  vec3 color = clamp(vec3(dot(uColor0, rgb1), dot(uColor1, rgb1), dot(uColor2, rgb1)), 0.0, 1.0);
  color = clamp(uAmplitude * pow(clamp(uSlope * color + uIntercept, 0.0, 1.0), uExponent), 0.0, 1.0);
  if (uUseCurves) {
    float luma = dot(color, vec3(0.2126, 0.7152, 0.0722));
    color = clamp(color + (curveSample(luma).a - luma), 0.0, 1.0);
    color = vec3(curveSample(color.r).r, curveSample(color.g).g, curveSample(color.b).b);
  }
  if (uHsl.y > 0.0) color = colorInHueRange(color);
  if (uIntensity > 0.0) color = clamp(mix(color, lookup(color), uIntensity), 0.0, 1.0);
  float alpha = source.a * uOpacity * maskAlpha;
  outColor = vec4(color * alpha, alpha);
}`;

/** The same GPU path is used by interactive previews and offline reference capture. */
export class NativeCompositor {
  private readonly gl: WebGL2RenderingContext;
  private program!: WebGLProgram;
  private vertices!: WebGLBuffer;
  private readonly uniforms = new Map<string, WebGLUniformLocation>();
  private readonly sources = new Map<string, WebGLTexture>();
  private readonly luts = new Map<CubeLut, WebGLTexture>();
  private emptyLut!: WebGLTexture;
  private curveTexture!: WebGLTexture;
  private readonly curveTables = new WeakMap<ColorCurves, Float32Array<ArrayBuffer>>();
  private uploadedCurves?: ColorCurves;
  private disposed = false;
  private resourcesLost = false;
  private keyEnabled = false;
  private readonly onContextLost = (event:Event) => {
    event.preventDefault();
    this.resourcesLost = true;
    this.uploadedCurves = undefined;
    this.uniforms.clear();
    this.sources.clear();
    this.luts.clear();
  };

  constructor(readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, preserveDrawingBuffer: true });
    if (!gl) throw new Error(PREVIEW_WEBGL2_UNAVAILABLE);
    this.gl = gl;
    this.initializeResources();
    canvas.addEventListener('webglcontextlost',this.onContextLost);
  }

  get maxStillDimension(): number {
    const gl = this.gl;
    if (gl.isContextLost()) throw new Error('映像合成の接続が失われました');
    const viewport = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array;
    return Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), ...viewport);
  }
  contextLost(): boolean { return this.gl.isContextLost(); }

  private initializeResources(): void {
    const gl = this.gl;
    this.keyEnabled = false;
    gl.drawingBufferColorSpace = 'srgb';
    if ('unpackColorSpace' in gl) gl.unpackColorSpace = 'srgb';
    const compile = (kind: number, text: string) => {
      const shader = gl.createShader(kind);
      if (!shader) throw new Error('映像シェーダーを作成できません');
      gl.shaderSource(shader, text); gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        const error = gl.getShaderInfoLog(shader); gl.deleteShader(shader);
        throw new Error(`映像シェーダーの準備に失敗しました: ${error}`);
      }
      return shader;
    };
    const vertex = compile(gl.VERTEX_SHADER, VERTEX), fragment = compile(gl.FRAGMENT_SHADER, FRAGMENT);
    const program = gl.createProgram();
    if (!program) throw new Error('映像合成を準備できません');
    gl.attachShader(program, vertex); gl.attachShader(program, fragment); gl.linkProgram(program);
    gl.deleteShader(vertex); gl.deleteShader(fragment);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const error = gl.getProgramInfoLog(program); gl.deleteProgram(program);
      throw new Error(`映像合成の準備に失敗しました: ${error}`);
    }
    this.program = program;
    const vertices = gl.createBuffer();
    if (!vertices) throw new Error('映像バッファーを準備できません');
    this.vertices = vertices;
    gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1]), gl.STATIC_DRAW);
    const position = gl.getAttribLocation(program, 'aPosition');
    gl.enableVertexAttribArray(position); gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
    for (const name of ['uResolution', 'uBounds', 'uRotation', 'uFlip', 'uSource', 'uLut', 'uCurves', 'uUseCurves', 'uHsl', 'uKeyColor', 'uKeyLimits', 'uColor0', 'uColor1', 'uColor2',
      'uSlope', 'uIntercept', 'uAmplitude', 'uExponent', 'uDomainMin', 'uDomainMax', 'uLutSize', 'uIntensity', 'uOpacity', 'uCrop', 'uMaskRect[0]', 'uMaskInfo[0]', 'uMaskCount', 'uMaskInverted']) {
      const location = gl.getUniformLocation(program, name);
      if (location === null) throw new Error(`映像パラメーターが見つかりません: ${name}`);
      this.uniforms.set(name, location);
    }
    const empty = gl.createTexture();
    if (!empty) throw new Error('LUTテクスチャーを準備できません');
    this.emptyLut = empty;
    gl.bindTexture(gl.TEXTURE_3D, empty);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB32F, 1, 1, 1, 0, gl.RGB, gl.FLOAT, new Float32Array(3));
    this.textureParameters(gl.TEXTURE_3D, gl.NEAREST);
    const curves = gl.createTexture();
    if (!curves) throw new Error('カーブの描画を準備できません');
    this.curveTexture = curves;
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, curves);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, CURVE_TABLE_SIZE, 1, 0, gl.RGBA, gl.FLOAT, null);
    this.textureParameters(gl.TEXTURE_2D, gl.NEAREST);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  }
  private location(name: string): WebGLUniformLocation { return this.uniforms.get(name)!; }
  private textureParameters(target: number, filter: number): void {
    const gl = this.gl;
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, filter); gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (target === gl.TEXTURE_3D) gl.texParameteri(target, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
  }
  private bindCurves(grade: ColorGrade): void {
    const gl = this.gl;
    const curves = grade.curves;
    const enabled = !!curves && !isIdentityColorCurves(curves);
    gl.uniform1i(this.location('uUseCurves'), enabled ? 1 : 0);
    if (!enabled || this.uploadedCurves === curves) return;
    let table = this.curveTables.get(curves);
    if (!table) {
      table = curveTable(curves);
      this.curveTables.set(curves, table);
    }
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.curveTexture);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, CURVE_TABLE_SIZE, 1, gl.RGBA, gl.FLOAT, table);
    this.uploadedCurves = curves;
  }

  render(layers: readonly CompositeLayer[], background: RGB = [0, 0, 0], backgroundAlpha = 1): void {
    const gl = this.gl;
    if (this.disposed || gl.isContextLost()) throw new Error('映像合成の接続が失われました');
    if (this.resourcesLost) {
      this.initializeResources();
      this.resourcesLost = false;
    }
    const usedSources = new Set<string>(), usedLuts = new Set<CubeLut>();
    gl.viewport(0, 0, this.canvas.width, this.canvas.height); gl.useProgram(this.program);
    gl.clearColor(background[0] * backgroundAlpha, background[1] * backgroundAlpha, background[2] * backgroundAlpha, backgroundAlpha); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform2f(this.location('uResolution'), this.canvas.width, this.canvas.height);
    gl.uniform1i(this.location('uSource'), 0); gl.uniform1i(this.location('uLut'), 1); gl.uniform1i(this.location('uCurves'), 2);
    for (const layer of layers) {
      if (usedSources.has(layer.id)) throw new Error('描画レイヤーのIDが重複しています');
      usedSources.add(layer.id);
      let texture = this.sources.get(layer.id);
      if (!texture) {
        texture = gl.createTexture() ?? undefined;
        if (!texture) throw new Error('映像テクスチャーを確保できません');
        this.sources.set(layer.id, texture);
      }
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, texture);
      this.textureParameters(gl.TEXTURE_2D, gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, layer.source);
      gl.uniform4f(this.location('uBounds'), layer.x, layer.y, layer.width, layer.height);
      gl.uniform1f(this.location('uRotation'), (layer.rotation ?? 0) * Math.PI / 180);
      gl.uniform2f(this.location('uFlip'), layer.flipH ? 1 : 0, layer.flipV ? 1 : 0);
      gl.uniform1f(this.location('uOpacity'), layer.opacity ?? 1);
      const key=layer.chromaKey;
      if(key){
        const color=parseInt(key.color.slice(1),16);
        gl.uniform3f(this.location('uKeyColor'),(color>>16)/255,((color>>8)&255)/255,(color&255)/255);
        gl.uniform2f(this.location('uKeyLimits'),1+key.tolerance/100,key.feather/100);
        this.keyEnabled=true;
      }else if(this.keyEnabled){
        gl.uniform2f(this.location('uKeyLimits'),0,0);
        this.keyEnabled=false;
      }
      const masks=layer.mask?[layer.mask,...(layer.extraMasks??[])]:[];
      gl.uniform1i(this.location('uMaskCount'),masks.length);
      gl.uniform1i(this.location('uMaskInverted'),layer.maskInverted?1:0);
      if(masks.length){
        gl.uniform4fv(this.location('uMaskRect[0]'),masks.flatMap(mask=>[mask.x+mask.width/2,mask.y+mask.height/2,mask.width/2,mask.height/2]));
        gl.uniform2fv(this.location('uMaskInfo[0]'),masks.flatMap(mask=>[mask.kind==='ellipse'?2:1,mask.feather*(layer.maskFeatherScale??1)]));
      }
      const crop = layer.crop ?? EMPTY_CROP;
      gl.uniform4f(this.location('uCrop'),crop.left/100,crop.top/100,crop.right/100,crop.bottom/100);
      const grade = layer.grade ?? defaultColorGrade();
      this.bindCurves(grade);
      gl.uniform4f(this.location('uHsl'), ...selectiveHslUniform(grade.selectiveHsl));
      const matrix = colorGradeUniformRows(grade);
      for (const [row, values] of matrix.entries()) gl.uniform4f(this.location(`uColor${row}`), ...values);
      const transfers = colorWheelTransfers(grade);
      for (const [name, field] of [['uSlope', 'slope'], ['uIntercept', 'intercept'], ['uAmplitude', 'amplitude'], ['uExponent', 'exponent']] as const) {
        gl.uniform3f(this.location(name), transfers[0][field], transfers[1][field], transfers[2][field]);
      }
      gl.activeTexture(gl.TEXTURE1);
      if (layer.lut) {
        const { table, intensity } = layer.lut;
        if (!Number.isFinite(intensity) || intensity < 0 || intensity > 1) throw new Error('LUTの強度が不正です');
        usedLuts.add(table);
        let lutTexture = this.luts.get(table);
        if (!lutTexture) {
          lutTexture = gl.createTexture() ?? undefined;
          if (!lutTexture) throw new Error('LUTテクスチャーを確保できません');
          this.luts.set(table, lutTexture); gl.bindTexture(gl.TEXTURE_3D, lutTexture);
          this.textureParameters(gl.TEXTURE_3D, gl.NEAREST);
          gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB32F, table.size, table.size, table.size, 0, gl.RGB, gl.FLOAT, table.values);
        } else gl.bindTexture(gl.TEXTURE_3D, lutTexture);
        gl.uniform3fv(this.location('uDomainMin'), table.domainMin); gl.uniform3fv(this.location('uDomainMax'), table.domainMax);
        gl.uniform1f(this.location('uLutSize'), table.size); gl.uniform1f(this.location('uIntensity'), intensity);
      } else {
        gl.bindTexture(gl.TEXTURE_3D, this.emptyLut);
        gl.uniform3f(this.location('uDomainMin'), 0, 0, 0); gl.uniform3f(this.location('uDomainMax'), 1, 1, 1);
        gl.uniform1f(this.location('uLutSize'), 1); gl.uniform1f(this.location('uIntensity'), 0);
      }
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    }
    for (const [id, texture] of this.sources) if (!usedSources.has(id)) { gl.deleteTexture(texture); this.sources.delete(id); }
    for (const [table, texture] of this.luts) if (!usedLuts.has(table)) { gl.deleteTexture(texture); this.luts.delete(table); }
    const error = gl.getError();
    if (error !== gl.NO_ERROR) throw new Error(`映像合成に失敗しました（WebGL ${error}）`);
  }
  /** Top-to-bottom, premultiplied RGBA bytes, before any lossy encoding. */
  readPixels(): Uint8Array<ArrayBuffer> {
    const { width, height } = this.canvas;
    const raw = new Uint8Array(width * height * 4), output = new Uint8Array(raw.length);
    this.gl.readPixels(0, 0, width, height, this.gl.RGBA, this.gl.UNSIGNED_BYTE, raw);
    for (let y = 0; y < height; y++) output.set(raw.subarray((height - y - 1) * width * 4, (height - y) * width * 4), y * width * 4);
    return output;
  }
  releaseTextures(): void {
    if (!this.resourcesLost) {
      for (const texture of this.sources.values()) this.gl.deleteTexture(texture);
      for (const texture of this.luts.values()) this.gl.deleteTexture(texture);
    }
    this.sources.clear(); this.luts.clear();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.canvas.removeEventListener('webglcontextlost',this.onContextLost);
    this.releaseTextures();
    if (this.resourcesLost) return;
    this.gl.deleteTexture(this.emptyLut); this.gl.deleteTexture(this.curveTexture);
    this.gl.deleteBuffer(this.vertices); this.gl.deleteProgram(this.program);
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}
