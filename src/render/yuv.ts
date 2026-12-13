import { createProgram } from './program'
import fragment from './yuv.glsl?raw'

export interface YuvImage {
  width: number
  height: number
  planes: Uint8Array[]
  full: boolean
  hd: boolean
}

/** Retain the input matrix on WebKit, which can assume BT.709 for untagged
 * AVC even when our FFmpeg reader treats the samples as BT.601. */
export async function readPlanes(frame: VideoFrame, hd: boolean, full: boolean): Promise<YuvImage> {
  const format = frame.format
  const width = frame.visibleRect?.width ?? frame.codedWidth,
    height = frame.visibleRect?.height ?? frame.codedHeight
  if ((format !== 'NV12' && format !== 'I420') || width % 2 || height % 2)
    throw Error('此视频需要通用色彩转换')
  const y = width * height
  const layout: PlaneLayout[] = [{ offset: 0, stride: width }]
  if (format === 'NV12') layout.push({ offset: y, stride: width })
  else layout.push({ offset: y, stride: width / 2 }, { offset: y + y / 4, stride: width / 2 })
  const destination = new Uint8Array(y * 1.5)
  const data = await frame.copyTo(destination, { layout })
  if (
    data.length !== layout.length ||
    data.some((row, i) => row.stride !== layout[i].stride || row.offset !== layout[i].offset)
  ) {
    throw Error('颜色平面排列不兼容')
  }
  const planes = data.map((row, i) => destination.subarray(row.offset, data[i + 1]?.offset))
  return { width, height, planes, hd, full }
}

export class ColorConverter {
  private program: WebGLProgram
  private framebuffer: WebGLFramebuffer
  private textures: WebGLTexture[]
  private mode: WebGLUniformLocation | null
  private matrix: WebGLUniformLocation | null
  constructor(private gl: WebGL2RenderingContext) {
    const program = (this.program = createProgram(gl, fragment))
    this.framebuffer = gl.createFramebuffer()!
    gl.useProgram(program)
    this.mode = gl.getUniformLocation(program, 'mode')
    this.matrix = gl.getUniformLocation(program, 'matrix')
    this.textures = ['planeY', 'planeU', 'planeV'].map((name, i) => {
      const texture = gl.createTexture()!
      gl.bindTexture(gl.TEXTURE_2D, texture)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
      gl.uniform1i(gl.getUniformLocation(program, name), i)
      return texture
    })
  }
  convert(input: YuvImage, output: WebGLTexture) {
    const gl = this.gl,
      { width, height, planes, full, hd } = input
    gl.useProgram(this.program)
    gl.bindTexture(gl.TEXTURE_2D, output)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, output, 0)
    gl.viewport(0, 0, width, height)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    gl.disable(gl.BLEND)
    for (let i = 0; i < 3; i++) {
      gl.activeTexture(gl.TEXTURE0 + i)
      gl.bindTexture(gl.TEXTURE_2D, this.textures[i])
      const uv = planes.length === 2 && i === 1
      const empty = i >= planes.length
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        uv ? gl.RG8 : gl.R8,
        empty ? 1 : i ? width / 2 : width,
        empty ? 1 : i ? height / 2 : height,
        0,
        uv ? gl.RG : gl.RED,
        gl.UNSIGNED_BYTE,
        planes[i] ?? null,
      )
    }
    gl.uniform2i(this.mode, full ? 1 : 0, planes.length === 2 ? 1 : 0)
    if (hd) gl.uniform4f(this.matrix, 1.5748, 0.187324, 0.468124, 1.8556)
    else gl.uniform4f(this.matrix, 1.402, 0.344136, 0.714136, 1.772)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, output)
  }
  close() {
    this.gl.deleteFramebuffer(this.framebuffer)
    this.gl.deleteProgram(this.program)
    this.textures.forEach((t) => this.gl.deleteTexture(t))
  }
}
