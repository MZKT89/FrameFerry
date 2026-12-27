import { createProgram } from './program'
import fragment from './yuv.glsl?raw'

export interface YuvImage {
  width: number
  height: number
  planes: Uint8Array<ArrayBuffer>[]
  full: boolean
  hd: boolean
}

/** The offline renderer returns each backing store only after WebGL has
 * consumed the planes. Simultaneous layers must never share writable data. */
export class PlaneBuffers {
  private free: ArrayBuffer[] = []
  hits = 0
  take(size: number) {
    const index = this.free.findIndex((b) => b.byteLength === size)
    if (index < 0) return new Uint8Array(size)
    this.hits++
    return new Uint8Array(this.free.splice(index, 1)[0])
  }
  recycle(image: YuvImage) {
    const data = image.planes[0].buffer
    if (data.byteLength > 16 * 1024 ** 2 || this.free.includes(data)) return
    this.free.push(data)
    while (this.free.length > 3 || this.free.reduce((sum, b) => sum + b.byteLength, 0) > 16 * 1024 ** 2)
      this.free.shift()
  }
}

/** Retain the input matrix on WebKit, which can assume BT.709 for untagged
 * AVC even when our FFmpeg reader treats the samples as BT.601. */
export async function readPlanes(
  frame: VideoFrame,
  hd: boolean,
  full: boolean,
  buffers?: PlaneBuffers,
): Promise<YuvImage> {
  const format = frame.format
  const width = frame.visibleRect?.width ?? frame.codedWidth,
    height = frame.visibleRect?.height ?? frame.codedHeight
  if ((format !== 'NV12' && format !== 'I420') || width % 2 || height % 2)
    throw Error('此视频需要通用色彩转换')
  const y = width * height
  const layout: PlaneLayout[] = [{ offset: 0, stride: width }]
  if (format === 'NV12') layout.push({ offset: y, stride: width })
  else layout.push({ offset: y, stride: width / 2 }, { offset: y + y / 4, stride: width / 2 })
  const destination = buffers?.take(y * 1.5) ?? new Uint8Array(y * 1.5)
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

type PlaneSet = { width: number; height: number; count: number; textures: WebGLTexture[] }

export class ColorConverter {
  private program: WebGLProgram
  private framebuffer: WebGLFramebuffer
  private layouts: PlaneSet[] = []
  private mode: WebGLUniformLocation | null
  private matrix: WebGLUniformLocation | null
  constructor(private gl: WebGL2RenderingContext) {
    const program = (this.program = createProgram(gl, fragment))
    this.framebuffer = gl.createFramebuffer()!
    gl.useProgram(program)
    this.mode = gl.getUniformLocation(program, 'mode')
    this.matrix = gl.getUniformLocation(program, 'matrix')
    const names = ['planeY', 'planeU', 'planeV']
    names.forEach((name, i) => gl.uniform1i(gl.getUniformLocation(program, name), i))
  }
  // Alternate main and picture-in-picture sizes without reallocating all
  // three input textures every layer. Keep at most one additional HD set.
  private planes(width: number, height: number, count: number) {
    const gl = this.gl
    const hit = this.layouts.findIndex(
      (set) => set.width === width && set.height === height && set.count === count,
    )
    if (hit >= 0) {
      const [set] = this.layouts.splice(hit, 1)
      this.layouts.push(set)
      return { textures: set.textures, reuse: true }
    }
    while (
      this.layouts.length &&
      (this.layouts.length >= 2 ||
        width * height + this.layouts[0].width * this.layouts[0].height > 2 * 1920 * 1080)
    ) {
      this.layouts.shift()!.textures.forEach((texture) => gl.deleteTexture(texture))
    }
    const textures = Array.from({ length: 3 }, () => {
      const texture = gl.createTexture()!
      gl.bindTexture(gl.TEXTURE_2D, texture)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
      return texture
    })
    this.layouts.push({ width, height, count, textures })
    return { textures, reuse: false }
  }
  convert(input: YuvImage, output: WebGLTexture, reuseOutput = false) {
    const gl = this.gl,
      { width, height, planes, full, hd } = input
    gl.useProgram(this.program)
    gl.bindTexture(gl.TEXTURE_2D, output)
    if (!reuseOutput)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, output, 0)
    gl.viewport(0, 0, width, height)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    gl.disable(gl.BLEND)
    const { textures, reuse: reusePlanes } = this.planes(width, height, planes.length)
    for (let i = 0; i < 3; i++) {
      gl.activeTexture(gl.TEXTURE0 + i)
      gl.bindTexture(gl.TEXTURE_2D, textures[i])
      const uv = planes.length === 2 && i === 1
      const empty = i >= planes.length
      const w = empty ? 1 : i ? width / 2 : width
      const h = empty ? 1 : i ? height / 2 : height
      const format = uv ? gl.RG : gl.RED
      if (!reusePlanes)
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          uv ? gl.RG8 : gl.R8,
          w,
          h,
          0,
          format,
          gl.UNSIGNED_BYTE,
          planes[i] ?? null,
        )
      else if (!empty) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, format, gl.UNSIGNED_BYTE, planes[i])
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
    for (const set of this.layouts) set.textures.forEach((t) => this.gl.deleteTexture(t))
    this.layouts.length = 0
  }
}
