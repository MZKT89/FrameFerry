import { createProgram } from './program'
import { BufferPairs } from './buffers'
import fragment from './transition.glsl?raw'
import type { Layer } from './evaluate'

export class Transitions {
  private program: WebGLProgram
  private buffers: BufferPairs
  private mode: WebGLUniformLocation | null
  private fraction: WebGLUniformLocation | null
  constructor(
    private gl: WebGL2RenderingContext,
    base: WebGLProgram,
  ) {
    const program = (this.program = createProgram(gl, fragment))
    this.buffers = new BufferPairs(gl, 1)
    this.mode = gl.getUniformLocation(program, 'mode')
    this.fraction = gl.getUniformLocation(program, 'fraction')
    gl.useProgram(program)
    gl.uniform1i(gl.getUniformLocation(program, 'toImage'), 1)
    gl.useProgram(base)
  }
  draw(
    w: number,
    h: number,
    tx: NonNullable<Layer['transition']>,
    base: WebGLProgram,
    destination: WebGLFramebuffer | null,
    paint: (target: WebGLFramebuffer, side: 0 | 1) => void,
  ) {
    const { gl, program } = this
    try {
      const { buffers, textures } = this.buffers.pair(w, h)
      gl.clearColor(0, 0, 0, 0)
      for (const side of [0, 1] as const) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, buffers[side])
        gl.clear(gl.COLOR_BUFFER_BIT)
        paint(buffers[side], side)
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, destination)
      gl.useProgram(program)
      gl.uniform1i(this.mode, { dissolve: 0, black: 1, push: 2 }[tx.kind])
      gl.uniform1f(this.fraction, tx.progress)
      gl.bindTexture(gl.TEXTURE_2D, textures[0])
      gl.activeTexture(gl.TEXTURE1)
      gl.bindTexture(gl.TEXTURE_2D, textures[1])
      gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    } finally {
      gl.activeTexture(gl.TEXTURE0)
      gl.clearColor(0, 0, 0, 1)
      gl.bindFramebuffer(gl.FRAMEBUFFER, destination)
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
      gl.useProgram(base)
    }
  }
  close() {
    this.buffers.close()
    this.gl.deleteProgram(this.program)
  }
}
