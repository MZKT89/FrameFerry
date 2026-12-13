type Target = { buffers: WebGLFramebuffer[]; textures: WebGLTexture[]; bytes: number }
export class BufferPairs {
  private targets = new Map<string, Target>()
  constructor(
    private gl: WebGL2RenderingContext,
    private limit: number,
  ) {}
  private remove(key: string) {
    const t = this.targets.get(key)!
    for (const item of t.buffers) this.gl.deleteFramebuffer(item)
    for (const item of t.textures) this.gl.deleteTexture(item)
    this.targets.delete(key)
  }
  pair(w: number, h: number) {
    const gl = this.gl,
      key = w + 'x' + h
    const old = this.targets.get(key)
    if (old) {
      this.targets.delete(key)
      this.targets.set(key, old)
      return old
    }
    const bytes = w * h * 8
    while (
      this.targets.size &&
      (this.targets.size >= this.limit ||
        [...this.targets.values()].reduce((s, t) => s + t.bytes, bytes) > 64 * 1024 * 1024)
    ) {
      this.remove(this.targets.keys().next().value!)
    }
    const target: Target = { textures: [], buffers: [], bytes }
    this.targets.set(key, target)
    for (let i = 0; i < 2; i++) {
      const tex = gl.createTexture(),
        buffer = gl.createFramebuffer()
      if (!tex || !buffer) {
        this.remove(key)
        throw Error('显存不足，无法建立效果缓冲区')
      }
      target.textures.push(tex)
      target.buffers.push(buffer)
      gl.bindTexture(gl.TEXTURE_2D, tex)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
      gl.bindFramebuffer(gl.FRAMEBUFFER, buffer)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0)
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        this.remove(key)
        throw Error('效果缓冲区不可用，请重置图形环境')
      }
    }
    return target
  }
  close() {
    for (const key of this.targets.keys()) this.remove(key)
  }
}
