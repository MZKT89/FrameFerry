import { ColorConverter, type YuvImage } from './yuv'
import { Transitions } from './transitions'
import { visualBox } from '../render/text'
import { createProgram } from './program'
import { Effects } from './effects'
import { activeEffects } from '../core/effects'
import fragment from './fragment.glsl?raw'
import type { Layer } from './evaluate'

export interface RawFrame {
  pixels: Uint8Array
  width: number
  height: number
}
export type DrawLayer = { layer: Layer; image: TexImageSource | RawFrame | YuvImage }
export class Compositor {
  readonly gl: WebGL2RenderingContext
  private readonly program: WebGLProgram
  private uniforms = new Map<string, WebGLUniformLocation | null>()
  private pipeline?: Effects
  private transitions?: Transitions
  private converter?: ColorConverter
  private uploaded = new Map<string, DrawLayer['image']>()
  private textures = new Map<string, WebGLTexture>()
  constructor(readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      depth: false,
      antialias: false,
      stencil: false,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    })
    if (!gl) throw Error('当前环境未能启动 WebGL2，请检查图形加速设置并重新打开帧渡。')
    this.gl = gl
    const program = (this.program = createProgram(gl, fragment))
    gl.useProgram(program)
    gl.enable(gl.BLEND)
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    gl.clearColor(0, 0, 0, 1)
  }
  private u(name: string) {
    if (!this.uniforms.has(name)) this.uniforms.set(name, this.gl.getUniformLocation(this.program, name))
    return this.uniforms.get(name)!
  }
  draw(
    layers: DrawLayer[],
    width: number,
    height: number,
    picker?: { clip: string; effect: string },
    destination: WebGLFramebuffer | null = null,
  ) {
    const { gl, canvas } = this
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width
      canvas.height = height
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, destination)
    gl.useProgram(this.program)
    gl.viewport(0, 0, width, height)
    gl.clear(gl.COLOR_BUFFER_BIT)
    const used = new Set<string>()
    const paint = ({ layer, image }: DrawLayer, target: WebGLFramebuffer | null) => {
      const key = layer.id
      used.add(key)
      let tex = this.textures.get(key)
      if (!tex) {
        tex = gl.createTexture()!
        this.textures.set(key, tex)
        gl.bindTexture(gl.TEXTURE_2D, tex)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      } else gl.bindTexture(gl.TEXTURE_2D, tex)
      const g = visualBox(layer)
      gl.uniform2f(this.u('canvasSize'), layer.canvas.width, layer.canvas.height)
      gl.uniform4f(this.u('layerBox'), g.cx, g.cy, g.w, g.h)
      gl.uniform4f(this.u('crop'), ...g.crop)
      gl.uniform2f(this.u('orientation'), g.cos, g.sin)
      gl.uniform1f(this.u('opacity'), g.opacity)
      const previous = this.uploaded.get(key)
      if (previous !== image || image instanceof HTMLVideoElement) {
        // Only these two paths guarantee RGBA storage at the supplied size.
        const reuse =
          !!previous &&
          ('planes' in previous || 'pixels' in previous) &&
          ('planes' in image || 'pixels' in image) &&
          previous.width === image.width &&
          previous.height === image.height
        if ('planes' in image) {
          try {
            this.converter ??= new ColorConverter(gl)
            this.converter.convert(image, tex, reuse)
          } finally {
            gl.bindFramebuffer(gl.FRAMEBUFFER, target)
            gl.viewport(0, 0, width, height)
            gl.useProgram(this.program)
            gl.enable(gl.BLEND)
          }
        } else if ('pixels' in image) {
          if (reuse)
            gl.texSubImage2D(
              gl.TEXTURE_2D,
              0,
              0,
              0,
              image.width,
              image.height,
              gl.RGBA,
              gl.UNSIGNED_BYTE,
              image.pixels,
            )
          else
            gl.texImage2D(
              gl.TEXTURE_2D,
              0,
              gl.RGBA,
              image.width,
              image.height,
              0,
              gl.RGBA,
              gl.UNSIGNED_BYTE,
              image.pixels,
            )
        } else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image)
        this.uploaded.set(key, image)
      }
      const active = activeEffects(layer.clip)
      const index = picker?.clip === layer.id ? active.findIndex((e) => e.id === picker.effect) : -1
      const effects = index >= 0 ? active.slice(0, index) : active
      if (effects.length) {
        try {
          this.pipeline ??= new Effects(gl)
          const result = this.pipeline.run(tex, image, effects)
          gl.bindTexture(gl.TEXTURE_2D, result)
        } finally {
          gl.bindFramebuffer(gl.FRAMEBUFFER, target)
          gl.viewport(0, 0, width, height)
          gl.useProgram(this.program)
          gl.enable(gl.BLEND)
        }
      }
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    }
    for (let i = 0; i < layers.length; i++) {
      const item = layers[i],
        tx = item.layer.transition
      if (!tx) {
        paint(item, destination)
        continue
      }
      const left = tx.side === 0 ? item : undefined
      const right =
        tx.side === 1 ? item : layers[i + 1]?.layer.transition?.cut === tx.cut ? layers[++i] : undefined
      this.transitions ??= new Transitions(gl, this.program)
      this.transitions.draw(width, height, tx, this.program, destination, (target, side) => {
        const sample = side === 0 ? left : right
        if (sample) paint(sample, target)
      })
    }
    for (const [key, tex] of this.textures)
      if (!used.has(key)) {
        gl.deleteTexture(tex)
        this.textures.delete(key)
        this.uploaded.delete(key)
      }
  }
  close() {
    for (const t of this.textures.values()) this.gl.deleteTexture(t)
    this.pipeline?.close()
    this.transitions?.close()
    this.converter?.close()
    this.gl.deleteProgram(this.program)
    this.textures.clear()
    this.uploaded.clear()
  }
}
