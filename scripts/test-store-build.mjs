// 建置到暫存資料夾，檢查來店扭蛋頁：iOS 14／15 讀不懂的語法會讓整頁或手機版面失效。
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'vite'

const out = mkdtempSync(join(tmpdir(), 'store-build-'))
process.on('exit', () => rmSync(out, { recursive: true, force: true }))
await build({ root: fileURLToPath(new URL('..', import.meta.url)), logLevel: 'error', build: { outDir: out, emptyOutDir: true } })
const dist = pathToFileURL(out + '/')
const html = readFileSync(new URL('store.html', dist), 'utf8')
const files = readdirSync(new URL('assets/', dist))
// store.html 直接載入的檔案，加上它們再 import 的檔案
const seen = new Set([...html.matchAll(/assets\/([\w.-]+\.(?:js|css))/g)].map((m) => m[1]))
for (const name of seen) {
  const code = readFileSync(new URL('assets/' + name, dist), 'utf8')
  for (const file of files) if (/\.(js|css)$/.test(file) && code.includes(file)) seen.add(file)
  if (name.endsWith('.css')) {
    const range = code.match(/@media[^{]*[<>]=?[^{]*\{/)
    assert.equal(range, null, `${name} 有 iOS 16.4 以下讀不懂的斷點寫法：${range?.[0]}`)
  } else {
    // React 內部有一處 requestSubmit，只在 form action 用到，本頁沒有用。
    for (const bad of ['AbortSignal.timeout', '.requestSubmit(', '(?<=', '(?<!'])
      assert.ok(!code.includes(bad) || (bad === '.requestSubmit(' && name.startsWith('react-vendor')), `${name} 用到舊 iPhone 沒有的 ${bad}`)
  }
}
assert.ok([...seen].some((f) => f.endsWith('.css')) && [...seen].some((f) => f.endsWith('.js')))
console.log(`store build compatibility ok (${seen.size} files)`)
