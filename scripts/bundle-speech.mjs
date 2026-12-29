// Optional, fully offline distribution. Only the pinned Q5 file is eligible.
// Read hashes as a stream and decline to replace an existing bundle resource.
import { createHash } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { copyFile, lstat, mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

const source = process.env.FRAMEFERRY_BUNDLE_SPEECH_MODEL
const resources = process.argv[2]
const models = JSON.parse(await readFile(new URL('./speech-models.json', import.meta.url), 'utf8'))
const spec = models.find((m) => m.name === 'large-v3-turbo-q5_0')

async function verify(path) {
  const info = await lstat(path)
  if (!info.isFile() || info.size !== spec.bytes) throw Error('需要完整的 Turbo Q5 模型文件')
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  if (hash.digest('hex') !== spec.ggml) throw Error('Turbo Q5 摘要校验失败')
}

if (!resources || !source) throw Error('缺少目标资源目录或待打包的模型')
await verify(source)
const dir = join(resources, 'models')
const destination = join(dir, 'ggml-' + spec.name + '.bin')
await mkdir(dir)
await copyFile(source, destination, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
await verify(destination)
await copyFile(
  new URL('../docs/LICENSE-Whisper.txt', import.meta.url),
  join(resources, 'licenses', 'LICENSE-Whisper.txt'),
  constants.COPYFILE_EXCL,
)
console.log('内置 Turbo Q5 已校验，随包附带模型许可。')
