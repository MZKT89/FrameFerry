import type { Effect } from '../core/effects'
import fragment from './effects.glsl?raw'
import { createProgram } from './program'
import type { DrawLayer } from './compositor'

import { BufferPairs } from './buffers'
export function components(hex: string) {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
}
function size(image: DrawLayer['image']) {
  if ('pixels' in image) return image
  if (image instanceof HTMLVideoElement) return { width: image.videoWidth, height: image.videoHeight }
  if (image instanceof HTMLImageElement) return { width: image.naturalWidth, height: image.naturalHeight }
  if ('displayWidth' in image) return { width: image.displayWidth, height: image.displayHeight }
  if (typeof image.width !== 'number' || typeof image.height !== 'number') throw Error('无法读取图层尺寸')
  return { width: image.width, height: image.height }
}
/** Reuse at most two offscreen texture pairs across all visible layers.
 * A second pass only samples the first pass. No frame readback between effects. */
export class Effects {
  private program: WebGLProgram
  private op: WebGLUniformLocation | null
  private a: WebGLUniformLocation | null
  private b: WebGLUniformLocation | null
  private direction: WebGLUniformLocation | null
  private targets: BufferPairs
  constructor(private gl: WebGL2RenderingContext) {
    this.targets = new BufferPairs(gl, 2)
    this.program = createProgram(gl, fragment)
    this.op = gl.getUniformLocation(this.program, 'operation')
    this.a = gl.getUniformLocation(this.program, 'a')
    this.b = gl.getUniformLocation(this.program, 'b')
    this.direction = gl.getUniformLocation(this.program, 'direction')
  }
  run(input: WebGLTexture, image: DrawLayer['image'], list: Effect[]) {
    const gl = this.gl
    const source = size(image)
    const ratio = Math.min(1, 4096 / Math.max(source.width, source.height))
    const w = Math.max(1, Math.round(source.width * ratio)),
      h = Math.max(1, Math.round(source.height * ratio))
    const { buffers, textures } = this.targets.pair(w, h)
    let index = 0
    gl.viewport(0, 0, w, h)
    gl.disable(gl.BLEND)
    gl.useProgram(this.program)
    const pass = (operation: number) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, buffers[index])
      gl.bindTexture(gl.TEXTURE_2D, input)
      gl.uniform1i(this.op, operation)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      input = textures[index]
      index = 1 - index
    }
    for (const e of list) {
      switch (e.kind) {
        case 'color':
          gl.uniform4f(this.a, e.exposure, e.contrast / 100, e.saturation / 100, e.temperature / 100)
          gl.uniform4f(this.b, e.tint / 100, e.highlights / 100, e.shadows / 100, 0)
          pass(1)
          break
        case 'mask': {
          const theta = (e.angle * Math.PI) / 180
          gl.uniform4f(this.a, e.x / 100, e.y / 100, e.width / 200, e.height / 200)
          gl.uniform4f(this.b, Math.cos(theta), Math.sin(theta), e.feather / 100, e.inverted ? 1 : 0)
          gl.uniform2f(this.direction, w / h, e.shape === 'rect' ? 0 : 1)
          pass(2)
          break
        }
        case 'key': {
          const [r, g, b] = components(e.color)
          gl.uniform4f(this.a, r, g, b, e.threshold * 0.006)
          gl.uniform4f(this.b, e.softness * 0.005, e.spill / 100, 0, 0)
          pass(3)
          break
        }
        case 'blur': {
          const unit = (e.radius * Math.min(w, h)) / (1080 * 5)
          gl.uniform2f(this.direction, unit / w, 0)
          pass(4)
          gl.uniform2f(this.direction, 0, unit / h)
          pass(4)
          break
        }
        case 'vignette':
          gl.uniform4f(this.a, e.amount / 100, e.radius / 100, e.softness / 100, 0)
          pass(5)
          break
      }
    }
    return input
  }
  close() {
    this.targets.close()
    this.gl.deleteProgram(this.program)
  }
}
