// 來店扭蛋的本機環境：一次性 PostgreSQL ＋ 最小的 Supabase REST 相容層 ＋ Vite（含 /api/store）。
// 只開在 127.0.0.1，不讀 .env，不連任何正式服務。
//   npm run dev:store   開本機網站與後端，可直接做頁面
//   scripts/test-store-api.mjs 用同一套環境跑測試
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { execFile } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { createServer as createVite } from 'vite'

import { dailyCode } from '../api/_lib/store-daily-code.ts'

const here = dirname(fileURLToPath(import.meta.url))
const run = promisify(execFile)
export const DEV_PASSWORD = 'local-dev-only'
export const DEV_MANAGER_PASSWORD = 'local-manager-password'
export const PRIZES = [
  { id: 'basque', label: '北海道經典巴斯克 6 吋', weight: 5, redeem: 'later', tickets: 0 },
  { id: 'crepe', label: '經典十勝低糖千層一片', weight: 30, redeem: 'now', tickets: 0 },
  { id: 'mystery', label: '測試用隱藏品名', weight: 20, redeem: 'now', tickets: 0, hidden: true, public_label: '神秘隱藏獎項' },
  { id: 'pudding', label: '經典烤布丁一個', weight: 100, redeem: 'later', tickets: 0 },
  { id: 'drink20', label: '飲品折 NT$20', weight: 250, redeem: 'later', tickets: 0 },
  { id: 'blessing', label: 'Kiwimu 祝福', weight: 595, redeem: 'none', tickets: 1 },
]
export const CAPS = {
  fallback: 'pudding',
  limits: {
    basque: { per: 'week', max: 1 },
    crepe: { per: 'day', max: 2 },
    mystery: { per: 'week', max: 3 },
  },
}

function postgresBin() {
  const linux = '/usr/lib/postgresql' // GitHub ubuntu 執行環境內建，但不在 PATH
  const dirs = [...(process.env.PATH || '').split(':'),
    ...(existsSync(linux) ? readdirSync(linux).sort((a, b) => b - a).map((v) => `${linux}/${v}/bin`) : [])]
  const dir = dirs.find((d) => existsSync(join(d, 'initdb')))
  if (!dir) throw new Error('找不到 PostgreSQL（initdb）。macOS 可用 brew install postgresql@17。')
  return dir
}

export const lit = (v) => v === null || v === undefined ? 'NULL'
  : `'${(typeof v === 'object' ? JSON.stringify(v) : String(v)).replaceAll("'", "''")}'`
const ident = (v) => { if (!/^[a-z_][a-z0-9_]*$/.test(v)) throw new Error(`bad identifier ${v}`); return `"${v}"` }

export async function startStore({ port = 0 } = {}) {
  const bin = postgresBin()
  const root = mkdtempSync('/tmp/store-')
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('PG'))), LC_ALL: process.platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8' }
  const must = (cmd, args) => {
    const r = spawnSync(join(bin, cmd), args, { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    if (r.status !== 0) throw new Error(`${cmd}: ${r.stderr}`)
  }
  must('initdb', ['-D', `${root}/d`, '-A', 'trust', '--locale=C', '--encoding=UTF8'])
  // pg_ctl 的輸出要導到檔案，否則背景的 postgres 會占住管線讓這裡卡住
  // 掛在 exit：Vite 自己也會處理 SIGTERM 並直接結束行程，只靠 stop() 會留下資料庫
  let cleaned = false
  const cleanup = () => {
    if (cleaned) return
    cleaned = true
    spawnSync(join(bin, 'pg_ctl'), ['-D', `${root}/d`, '-m', 'immediate', 'stop'], { env, stdio: 'ignore' })
    rmSync(root, { recursive: true, force: true })
  }
  process.on('exit', cleanup)
  const started = spawnSync(join(bin, 'pg_ctl'), ['-D', `${root}/d`, '-l', `${root}/log`, '-o', `-h '' -k ${root} -p 55442`, '-w', 'start'], { env, stdio: 'ignore' })
  if (started.status !== 0) throw new Error('postgres 啟動失敗：' + readFileSync(`${root}/log`, 'utf8'))
  const base = ['-X', '-h', root, '-p', '55442', '-d', 'postgres', '-qAt', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose']
  const sql = async (text) => (await run(join(bin, 'psql'), [...base, '-c', text], { env })).stdout.trim()
  must('psql', [...base, '-1', '-f', join(here, 'fixtures/store-schema.sql')])
  // 本機每天都當營業日，否則週一就不能開發或測試；店休情境由測試自己設定
  await sql(`CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$
      SELECT nullif(current_setting('request.jwt.claim.sub', true),'')::uuid $$;
    CREATE TABLE public.user_events(user_id uuid, site text,event_type text,created_at timestamptz default now(),metadata jsonb);
    GRANT USAGE ON SCHEMA auth TO authenticated;`)
  must('psql', [...base, '-1', '-f', join(here, 'fixtures/store-operations.sql')])
  must('psql', [...base, '-1', '-f', join(here, 'fixtures/store-line-bonus.sql')])
  await sql('CREATE TABLE public.profiles(id uuid PRIMARY KEY REFERENCES auth.users, line_user_id text UNIQUE); GRANT SELECT ON public.profiles TO service_role;')
  must('psql', [...base, '-1', '-f', join(here, 'fixtures/store-return-prizes.sql')])
  // Local recorder for the service-only events RPC. No customer fields.
  await sql(`CREATE TABLE local_audit(actor uuid, kind text, site text, meta jsonb);
    CREATE FUNCTION public.insert_user_event_for_user(p_user_id uuid,p_event_type text,p_site text,p_metadata jsonb)
    RETURNS uuid LANGUAGE sql SECURITY DEFINER AS $$
      INSERT INTO public.local_audit VALUES(p_user_id,p_event_type,p_site,p_metadata) RETURNING gen_random_uuid();
    $$;
    REVOKE EXECUTE ON FUNCTION public.insert_user_event_for_user(uuid,text,text,jsonb) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION public.insert_user_event_for_user(uuid,text,text,jsonb) TO service_role;`)
  await sql("UPDATE public.business_settings SET setting_value = '{\"closed_days\":[]}'")

  // 只支援 api/store 用到的 PostgREST 語法；用到新語法會直接報錯，不會默默通過
  const OPS = { eq: '=', gt: '>', gte: '>=' }
  const rest = createServer(async (req, res) => {
    const reply = (status, body, headers = {}) => { res.writeHead(status, { 'Content-Type': 'application/json', ...headers }); res.end(body) }
    try {
      if (req.headers.apikey !== 'local-service-key') return reply(401, '{"message":"bad key"}')
      const chunks = []; for await (const c of req) chunks.push(c)
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : null
      const url = new URL(req.url, 'http://x'); const [, , , ...path] = url.pathname.split('/')
      if (url.pathname === '/auth/v1/user') {
        const match = /^Bearer fixture-account-([0-9a-f-]{36})$/.exec(String(req.headers.authorization || ''))
        if (!match || await sql(`SELECT count(*) FROM auth.users WHERE id=${lit(match[1])}`) !== '1') return reply(401, '{"message":"invalid session"}')
        return reply(200, JSON.stringify({ id: match[1], is_anonymous: false, aud: 'authenticated', role: 'authenticated' }))
      }
      const asRole = (q) => sql(`SET ROLE service_role; ${q}`)
      if (path[0] === 'rpc') {
        const args = Object.entries(body).map(([k, v]) => `${ident(k)} => ${lit(v)}`).join(', ')
        return reply(200, await asRole(`SELECT to_json(public.${ident(path[1])}(${args}))`))
      }
      const table = `public.${ident(path[0])}`; const where = []; let order = '', limit = ''
      const columns = (url.searchParams.get('select') || '*').split(',').map((c) => c === '*' ? '*' : ident(c)).join(',')
      for (const [k, v] of url.searchParams) {
        if (['select', 'columns', 'on_conflict'].includes(k)) continue
        if (k === 'order') { const [c, d] = v.split('.'); order = `ORDER BY ${ident(c)} ${d === 'desc' ? 'DESC' : 'ASC'}`; continue }
        if (k === 'limit') { limit = `LIMIT ${Number(v)}`; continue }
        const [op, ...value] = v.split('.'); if (!OPS[op]) throw new Error(`本機相容層不支援 ${k}=${v}`)
        where.push(`${ident(k)} ${OPS[op]} ${lit(value.join('.'))}`)
      }
      const filter = where.length ? `WHERE ${where.join(' AND ')}` : ''
      const prefer = String(req.headers.prefer || '')
      if (req.method === 'HEAD') return reply(200, undefined, { 'Content-Range': `*/${await asRole(`SELECT count(*) FROM ${table} ${filter}`)}` })
      let query
      if (req.method === 'GET') query = `SELECT ${columns} FROM ${table} ${filter} ${order} ${limit}`
      else if (req.method === 'POST') {
        const keys = Object.keys(body)
        const target = () => `ON CONFLICT (${url.searchParams.get('on_conflict').split(',').map(ident)})`
        const conflict = prefer.includes('ignore-duplicates') ? `${target()} DO NOTHING`
          : prefer.includes('merge-duplicates') ? `${target()} DO UPDATE SET ${keys.map((k) => `${ident(k)} = EXCLUDED.${ident(k)}`)}` : ''
        query = `INSERT INTO ${table} (${keys.map(ident)}) VALUES (${keys.map((k) => lit(body[k]))}) ${conflict} RETURNING ${columns}`
      } else if (req.method === 'PATCH') query = `UPDATE ${table} SET ${Object.entries(body).map(([k, v]) => `${ident(k)} = ${lit(v)}`)} ${filter} RETURNING ${columns}`
      else throw new Error(`本機相容層不支援 ${req.method}`)
      const rows = JSON.parse(await asRole(`WITH r AS (${query}) SELECT coalesce(json_agg(r), '[]') FROM r`))
      if (req.method !== 'GET' && !prefer.includes('return=representation')) return reply(req.method === 'POST' ? 201 : 204)
      if (String(req.headers.accept).includes('vnd.pgrst.object')) {
        return rows.length === 1 ? reply(200, JSON.stringify(rows[0]))
          : reply(406, JSON.stringify({ code: 'PGRST116', message: 'not single', details: `The result contains ${rows.length} rows` }))
      }
      return reply(200, JSON.stringify(rows))
    } catch (err) {
      const m = /ERROR:\s+(\w{5}): (.*)/.exec(err.stderr || ''); reply(400, JSON.stringify({
        code: m?.[1] || 'X', message: m?.[2] || err.message, details: /DETAIL:\s+(.*)/.exec(err.stderr || '')?.[1] ?? null, hint: null })) // 正式環境的 details 也會帶出整列資料
    }
  })
  await new Promise((ok) => rest.listen(0, '127.0.0.1', ok))

  Object.assign(process.env, {
    SUPABASE_URL: `http://127.0.0.1:${rest.address().port}`, SUPABASE_SERVICE_ROLE_KEY: 'local-service-key',
    STORE_STAFF_PASSWORD: DEV_PASSWORD, STORE_SESSION_SECRET: 'local-session-secret-local-session-secret', STORE_EVENT_SLUG: 'local', STORE_LOCAL_TEST: '1',
    STORE_MANAGER_PASSWORD: DEV_MANAGER_PASSWORD,
  })
  for (const k of ['VERCEL', 'VERCEL_ENV', 'VERCEL_URL', 'VERCEL_BRANCH_URL']) delete process.env[k]

  // 模擬 Vercel：把 /api/store/<action> 交給函式，並提供 query、延後解析的 body
  const api = {
    name: 'store-api', configureServer(server) {
      server.middlewares.use('/api/store', async (req, res) => {
        const chunks = []; for await (const c of req) chunks.push(c)
        const action = decodeURIComponent(new URL(req.url, 'http://x').pathname.slice(1))
        Object.defineProperty(req, 'query', { value: { action } })
        Object.defineProperty(req, 'body', { get: () => (chunks.length ? JSON.parse(Buffer.concat(chunks)) : undefined) })
        const mod = await server.ssrLoadModule('/api/store/[action].ts')
        await mod.default(req, res)
      })
    },
  }
  const vite = await createVite({ root: join(here, '..'), plugins: [api], logLevel: 'warn', server: { port: port || 43117, strictPort: Boolean(port), host: '127.0.0.1' } })
  await vite.listen()
  return {
    url: `http://127.0.0.1:${vite.httpServer.address().port}`, sql,
    async stop() {
      await vite.close(); rest.close(); rest.closeAllConnections()
      cleanup()
    },
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const store = await startStore({ port: Number(process.env.PORT) || 3000 })
  await store.sql(`INSERT INTO public.store_events(slug,name,starts_on,ends_on,is_active,prizes,caps)
    VALUES ('local','月島每日一抽（本機）',public.store_gacha_today(),public.store_gacha_today()+41,true,${lit(PRIZES)},${lit(CAPS)})`)
  const code = dailyCode(await store.sql('SELECT public.store_gacha_today()'))
  console.log(`本機扭蛋環境：${store.url}\n今天認證碼 ${code}｜店員密碼 ${DEV_PASSWORD}｜店主密碼 ${DEV_MANAGER_PASSWORD}（只在本機有效）\nCtrl+C 結束並清除資料`)
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => process.exit(0))
}
