// Rebuild license inventory from installed lockfile dependencies. No registry requests.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, readdirSync, statSync, mkdirSync } from 'node:fs'
import { resolve, join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
process.chdir(resolve(dirname(fileURLToPath(import.meta.url)), '..'))
const metadata = JSON.parse(
  execFileSync(
    'bash',
    [
      '-c',
      [
        'set -eu',
        'source scripts/env.sh',
        'triple=$(rustc -vV | sed -n "s/^host: //p")',
        'cargo metadata --offline --locked --format-version 1 --manifest-path src-tauri/Cargo.toml --filter-platform "$triple"',
      ].join('\n'),
    ],
    { maxBuffer: 48 * 1024 * 1024 },
  ),
)
const json = (file) => JSON.parse(readFileSync(file, 'utf8'))
const pkgs = json('package-lock.json').packages
const lines = [
  '# 第三方依赖清单',
  '',
  '由 scripts/licenses.mjs 读取锁文件和本机 Cargo 解析结果生成。工具及可选平台依赖也列入 npm 表。Rust 表只含本机目标。媒体工具与直接依赖说明见 DEPENDENCIES.md。',
  '',
]
const notices = new Map()
function collect(location, label) {
  let files
  try {
    files = readdirSync(location)
  } catch {
    return
  }
  for (const name of files.sort()) {
    if (!/^(LICEN[CS]ES?|COPYING|NOTICE|COPYRIGHT)(\b|[-_])/i.test(name)) continue
    const file = join(location, name)
    if (!statSync(file).isFile()) continue
    const doc = readFileSync(file, 'utf8').replace(/\r\n/g, '\n').trim()
    if (!doc || doc.includes('\x00')) continue
    const id = createHash('sha256').update(doc).digest('hex')
    if (!notices.has(id)) notices.set(id, { doc, labels: [] })
    notices.get(id).labels.push(label + ' / ' + name)
  }
}
const npm = new Map()
for (const [key, info] of Object.entries(pkgs)) {
  if (!key) continue
  const name = key.split('node_modules/').at(-1)
  const label = name + '@' + info.version
  if (!info.license) throw Error('缺少许可 ' + name)
  if (npm.has(label)) continue
  npm.set(label, [name, info.version, info.license, info.dev ? '开发或构建' : '运行'])
  collect(key, label)
}
const order = ([a, b], [x, y]) => (a === x ? b.localeCompare(y, 'en') : a.localeCompare(x, 'en'))
lines.push('## npm', '', '| 包 | 版本 | SPDX | 用途 |', '|---|---|---|---|')
for (const [name, version, license, usage] of [...npm.values()].sort(order)) {
  lines.push(
    '| [' +
      name +
      '](https://www.npmjs.com/package/' +
      name +
      '/v/' +
      version +
      ') | ' +
      version +
      ' | ' +
      license +
      ' | ' +
      usage +
      ' |',
  )
}
lines.push('', '## Rust', '', '| 包 | 版本 | SPDX |', '|---|---|---|')
const rust = metadata.packages
  .filter((p) => p.source)
  .map((p) => [p.name, p.version, p.license, dirname(p.manifest_path)])
for (const [name, version, license, path] of rust.sort(order)) {
  if (!license) throw Error('缺少许可 ' + name)
  lines.push(
    '| [' +
      name +
      '](https://crates.io/crates/' +
      name +
      '/' +
      version +
      ') | ' +
      version +
      ' | ' +
      license +
      ' |',
  )
  collect(path, name + '@' + version)
}
const dir = process.argv.includes('--manifest') ? 'docs' : '.build/license-notices'
mkdirSync(dir, { recursive: true })
writeFileSync(join(dir, 'LICENSES.md'), lines.join('\n') + '\n')
if (!process.argv.includes('--manifest')) {
  const text = [
    'FrameFerry · Third-party notices',
    'Consolidated from license and notice files in the installed package roots.',
    'See LICENSES.md for package versions and source links.',
    '',
  ]
  for (const { labels, doc } of notices.values()) text.push(labels.join('\n'), '-'.repeat(64), doc, '')
  writeFileSync(join(dir, 'NOTICES.txt'), text.join('\n') + '\n')
}
console.log('npm', npm.size, 'Cargo', rust.length, 'license texts', notices.size)
