import { createProgram } from './program'
import shader from './nv12.glsl?raw'

export class PackingUnavailable extends Error {}
const maxRows = 4096
export const canPack = (w: number, h: number) => w % 4 === 0 && h % 2 === 0 && h * 1.5 <= maxRows

/** Offscreen export only. No change to the interactive canvas or picker. */
export class Nv12Surface {
  readonly source: WebGLFramebuffer
  private readonly image: WebGLTexture
  private readonly destination: WebGLFramebuffer
  private readonly program: WebGLProgram
  private textures: WebGLTexture[] = []
  private buffers: WebGLFramebuffer[] = []
  constructor(
    private gl: WebGL2RenderingContext,
    private w: number,
    private h: number,
  ) {
    if (!canPack(w, h) || Math.max(w, h * 1.5) > gl.getParameter(gl.MAX_TEXTURE_SIZE)) {
      throw new PackingUnavailable('当前画幅需要通用编码路径')
    }
    try {
      const program = (this.program = createProgram(gl, shader))
      gl.useProgram(program)
      gl.uniform2i(gl.getUniformLocation(program, 'size'), w, h)
      gl.uniform1i(gl.getUniformLocation(program, 'picture'), 0)
      const source = this.target(w, h)
      this.source = source.buffer
      this.image = source.texture
      this.destination = this.target(w / 4, h * 1.5).buffer
    } catch {
      this.close()
      throw new PackingUnavailable('当前环境无法建立 NV12 缓冲区')
    } finally {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      gl.bindTexture(gl.TEXTURE_2D, null)
    }
  }
  private target(w: number, h: number) {
    const gl = this.gl,
      texture = gl.createTexture(),
      buffer = gl.createFramebuffer()
    if (texture) this.textures.push(texture)
    if (buffer) this.buffers.push(buffer)
    if (!buffer || !texture) throw Error('无法分配缓冲区')
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h)
    gl.bindFramebuffer(gl.FRAMEBUFFER, buffer)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0)
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw Error('无效的帧缓冲')
    return { buffer, texture }
  }
  read(out: Uint8Array) {
    const { gl, w, h } = this
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.destination)
    gl.viewport(0, 0, w / 4, h * 1.5)
    gl.disable(gl.BLEND)
    gl.disable(gl.DITHER)
    gl.useProgram(this.program)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.image)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    gl.readPixels(0, 0, w / 4, h * 1.5, gl.RGBA, gl.UNSIGNED_BYTE, out)
    gl.bindTexture(gl.TEXTURE_2D, null)
    gl.enable(gl.DITHER)
    gl.enable(gl.BLEND)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    if (gl.getError() !== gl.NO_ERROR) throw new PackingUnavailable('设备无法读取 NV12 画面')
  }
  close() {
    for (const tex of this.textures) this.gl.deleteTexture(tex)
    for (const buffer of this.buffers) this.gl.deleteFramebuffer(buffer)
    if (this.program) this.gl.deleteProgram(this.program)
  }
}
