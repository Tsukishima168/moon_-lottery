// 來店扭蛋 API 測試：真的 PostgreSQL、真的 HTTP。不連外、不讀 .env。
import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import { inspect } from 'node:util'
import { CAPS, DEV_PASSWORD, PRIZES, lit, startStore } from './store-dev-env.mjs'

const store = await startStore()
let passed = 0
const check = (name, cond, detail) => { assert.ok(cond, `${name} ${detail === undefined ? '' : JSON.stringify(detail)}`); passed++ }
let ip = '10.0.0.1'
async function call(action, body, { headers = {}, method = 'POST', raw } = {}) {
  const res = await fetch(`${store.url}/api/store/${action}`, {
    method, headers: { origin: store.url, 'content-type': 'application/json', 'x-real-ip': ip, ...headers },
    body: method === 'GET' ? undefined : raw ?? JSON.stringify(body ?? {}),
  })
  return { status: res.status, headers: res.headers, ...(await res.json()) }
}
const profile = { name: '王小明', birthday: '1990-05-05', consent: true, marketing: false }
let code
const draw = (phone, extra = {}) => call('draw', { phone, code, request_id: randomUUID(), profile, ...extra })
const only = (id) => PRIZES.map((p) => ({ ...p, weight: p.id === id ? 1000 : 0 }))
const setEvent = (set) => store.sql(`UPDATE public.store_events SET ${set}`)
const T = 'public.store_gacha_today()'

try {
  // 活動尚未建立
  const none = await (await fetch(`${store.url}/api/store/event`)).json()
  check('沒有活動回 unavailable', none.status === 'unavailable', none)
  await store.sql(`INSERT INTO public.store_events(slug,name,starts_on,ends_on,is_active,prizes,caps) VALUES ('local','月島每日一抽',${T},${T}+41,false,${lit(PRIZES)},${lit(CAPS)})`)
  const event = async () => (await fetch(`${store.url}/api/store/event`)).json()
  check('未啟用不透露獎池', !('prizes' in (await event())))
  await setEvent('is_active=true')
  const ev = await event()
  check('公開機率合計 100%', ev.status === 'open' && ev.prizes.reduce((s, p) => s + p.percent, 0) === 100, ev)
  check('公開數量上限', ev.prizes[0].limit.max === 1 && ev.prizes[0].limit.per === 'week' && ev.prizes[2].limit === null)

  // 請求格式與來源
  check('未知動作 404', (await call('nope')).status === 404 && (await call('constructor')).status === 404)
  check('用錯方法 405', (await call('draw', null, { method: 'GET' })).status === 405)
  for (const origin of ['https://evil.example', 'https://gacha.kiwimu.com.evil.example', 'null']) check(`擋下來源 ${origin}`, (await call('draw', {}, { headers: { origin } })).status === 403)
  check('壞掉的 JSON 400', (await call('draw', null, { raw: '{' })).status === 400)
  check('陣列不是合法內容', (await call('draw', null, { raw: '[]' })).status === 400)
  check('表單格式不收', (await call('draw', null, { raw: 'a=1', headers: { 'content-type': 'text/plain' } })).status === 415)

  // 店員登入
  for (const a of ['staff-today', 'staff-birthday', 'staff-recover']) check(`${a} 要登入`, (await call(a)).status === 401)
  check('密碼錯', (await call('staff-login', { password: 'wrong-password' })).error === 'bad_password')
  const login = await call('staff-login', { password: DEV_PASSWORD })
  const setCookie = login.headers.get('set-cookie')
  check('登入 cookie 屬性', login.ok && /^__Host-store_staff=/.test(setCookie) && ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/'].every((x) => setCookie.includes(x)), setCookie)
  const cookie = setCookie.split(';')[0]; const staff = { headers: { cookie } }
  const [exp, sig] = cookie.split('=')[1].split('.')
  for (const [name, bad] of [['竄改期限', `${Number(exp) + 1}.${sig}`], ['空簽章', `${exp}.`], ['亂碼', 'x.y'], ['多一段', `${exp}.${sig}.x`]]) {
    check(`偽造登入：${name}`, (await call('staff-today', {}, { headers: { cookie: `__Host-store_staff=${bad}` } })).status === 401)
  }
  const past = String(Date.now() - 1000)
  const pastSig = createHmac('sha256', process.env.STORE_SESSION_SECRET).update(`staff:${past}:${DEV_PASSWORD}`).digest('base64url')
  check('簽章正確但已過期的登入', (await call('staff-today', {}, { headers: { cookie: `__Host-store_staff=${past}.${pastSig}` } })).status === 401)
  const today = await call('staff-today', {}, staff); code = today.code
  check('店員今日資訊', /^\d{6}$/.test(code) && today.phase === 'open' && today.remaining.basque === 1 && today.remaining.tiramisu === 2, today)
  check('回應不可快取', today.headers.get('cache-control') === 'no-store')
  ip = '10.0.0.2'
  for (let i = 0; i < 10; i++) await call('staff-login', { password: 'wrong-password' })
  check('店員密碼錯 10 次後鎖住，正確密碼也不行', (await call('staff-login', { password: DEV_PASSWORD })).error === 'too_many_attempts')
  ip = '10.0.0.3'
  const burst = await Promise.all(Array.from({ length: 40 }, () => call('staff-login', { password: 'wrong-password' })))
  check('同時猜 40 次密碼，最多受理 10 次', burst.filter((r) => r.error === 'bad_password').length <= 10, burst.map((r) => r.error))
  ip = '10.0.0.4'
  for (let i = 0; i < 15; i++) check('登入成功不累積次數', (await call('staff-login', { password: DEV_PASSWORD })).ok)
  check('資料庫不存原始 IP', (await store.sql("SELECT count(*) FROM public.staff_auth_attempts WHERE bucket_key LIKE '%10.0.0%'")) === '0')

  // 抽獎
  await setEvent(`prizes=${lit(only('tiramisu'))}`)
  check('沒勾同意不收資料', (await draw('0912000001', { profile: { ...profile, consent: 'true' } })).error === 'consent_required')
  check('認證碼錯', (await draw('0912000001', { code: '000' })).error === 'bad_code')
  check('第一次要填資料', (await draw('0912000001', { profile: undefined })).error === 'profile_required')
  check('生日格式錯', (await draw('0912000001', { profile: { ...profile, birthday: '5/5/1990' } })).error === 'bad_profile')
  check('姓名太長', (await draw('0912000001', { profile: { ...profile, name: '長'.repeat(60) } })).error === 'bad_profile')
  check('請求編號格式錯', (await draw('0912000001', { request_id: 'x' })).error === 'bad_request')
  check('以上都沒留下會員', (await store.sql('SELECT count(*) FROM public.store_members')) === '0')
  const id = randomUUID()
  const a = await draw('+886 912-000-001', { request_id: id, line_bonus: true })
  check('抽中二獎，LINE@ 加送 1 張', a.ok && a.prize_id === 'tiramisu' && a.raffle_tickets === 1, a)
  check('國際格式存成 09 開頭，並記錄同意版本', (await store.sql('SELECT phone||name||consent_version FROM public.store_members')) === '0912000001王小明2026-12-15-v2')
  check('斷線重送同一結果', (await draw('０９１２０００００１', { request_id: id })).play_id === a.play_id)
  check('今天第二次被擋且沒有多餘資訊', JSON.stringify(Object.keys(await draw('0912000001')).sort()) === '["error","headers","ok","status"]')
  for (const bad of ['0812345678', '091234567', '09123456789', '', null, { a: 1 }, "0912'; DROP TABLE"]) check('手機格式錯', (await draw(bad)).error === 'bad_phone')

  // 兌換頁與核銷
  const t = await call('play', { play_id: a.play_id })
  check('兌換頁不含個資', t.ok && t.redeemed === false && !['name', 'phone', 'member_id', 'event_id'].some((k) => k in t), t)
  check('亂猜兌換編號', (await call('play', { play_id: randomUUID() })).error === 'not_found' && (await call('play', { play_id: "' OR 1=1" })).error === 'not_found')
  check('核銷要認證碼或登入', (await call('redeem', { play_id: a.play_id })).error === 'bad_code')
  const both = await Promise.all(Array.from({ length: 6 }, () => call('redeem', { play_id: a.play_id, code })))
  check('客人手機上輸入認證碼核銷，只成功一次', both.filter((r) => r.ok).length === 1 && both.filter((r) => r.error === 'already_redeemed' && Date.parse(r.redeemed_at) > 0).length === 5, both)
  const b = await draw('0912000002')
  check('店員裝置登入後直接核銷', (await call('redeem', { play_id: b.play_id }, staff)).redeemed === true)
  const c = await draw('0912000003')
  check('二獎每天 2 個，第 3 位改三獎', c.prize_id === 'pudding', c)
  check('下次來店的獎今天不能核銷', (await call('redeem', { play_id: c.play_id, code })).error === 'too_early')
  const closing = await call('staff-today', {}, staff)
  check('關店核對數量', closing.plays === 3 && closing.drawn.tiramisu === 2 && closing.drawn.pudding === 1 && closing.redeemed.tiramisu === 2 && !closing.redeemed.pudding, closing)
  const hours = (v) => store.sql(`UPDATE public.business_settings SET setting_value=${lit(v)}`)
  const day = await store.sql(`SELECT ${T}`); const dow = new Date(`${day}T00:00:00Z`).getUTCDay()
  await hours({ closed_days: [dow] }); check('每週公休日不給認證碼', (await call('staff-today', {}, staff)).error === 'store_closed')
  await hours({ closed_days: [dow], special_openings: [day] }); check('特別開店日照常', (await call('staff-today', {}, staff)).ok)
  await hours({ closed_days: [], special_closures: [day] }); check('臨時店休不給認證碼', (await call('staff-today', {}, staff)).error === 'store_closed')
  await hours({ closed_days: [] })
  ip = '10.0.0.5'
  const guess = await Promise.all(Array.from({ length: 50 }, () => call('redeem', { play_id: c.play_id, code: 'zzz' })))
  check('同時猜 50 次認證碼，最多受理 20 次', guess.filter((r) => r.error === 'bad_code').length <= 20)
  check('猜碼次數和抽獎共用', (await draw('0912000004')).error === 'too_many_attempts')
  ip = '10.0.0.6'

  // 生日禮與補發
  await store.sql(`UPDATE public.store_members SET birthday=make_date(1990, extract(month from ${T})::int, 1) WHERE phone='0912000001'`)
  check('生日禮', (await call('staff-birthday', { phone: '0912 000 001' }, staff)).ok && (await call('staff-birthday', { phone: '0912000001' }, staff)).error === 'already_claimed')
  const recover = (o) => call('staff-recover', { phone: '0912000003', name: ' 王小明 ', birthday: '1990-05-05', ...o }, staff)
  const r = await recover({})
  check('三項都對可補發', r.ok && r.plays.length === 1 && r.plays[0].play_id === c.play_id, r)
  for (const o of [{ name: '王大明' }, { birthday: '1990-05-06' }, { phone: '0912999999' }]) check('任一項不對，訊息相同', (await recover(o)).error === 'no_match')

  // 臨時停辦：關掉 is_active 就不能抽，但已中獎的人由登入的店員照常核銷
  ip = '10.0.0.7'
  const d = await draw('0912000010')
  await setEvent('is_active=false')
  check('停辦後不能抽', (await draw('0912000011')).error === 'event_closed')
  const stopped = await call('staff-today', {}, staff)
  check('停辦後不再提供認證碼', stopped.error === 'event_closed', stopped)
  await store.sql(`UPDATE public.store_plays SET redeem_from=${T} WHERE id='${d.play_id}'`)
  check('停辦後登入的店員仍可核銷', (await call('redeem', { play_id: d.play_id }, staff)).ok)
  await setEvent('is_active=true')
  ip = '10.0.0.6'

  // 活動結束後仍可核銷，但不能抽
  await store.sql(`DELETE FROM public.store_daily_codes; UPDATE public.store_plays SET redeem_from=${T} WHERE id='${c.play_id}'`)
  await setEvent(`starts_on=${T}-40, ends_on=${T}-1`)
  const after = await call('staff-today', {}, staff); code = after.code
  check('結束後仍有核銷用認證碼，重看不變', after.phase === 'redeem_only' && /^\d{6}$/.test(code) && (await call('staff-today', {}, staff)).code === code, after)
  check('結束後的碼不能抽獎', (await draw('0912000009')).error === 'event_closed')
  check('結束後可以核銷', (await call('redeem', { play_id: c.play_id, code })).ok)
  check('活動狀態 ended', (await event()).status === 'ended')
  await setEvent(`starts_on=${T}-90, ends_on=${T}-46`); await store.sql('DELETE FROM public.store_daily_codes')
  check('超過兌換期就不再產生碼', (await call('staff-today', {}, staff)).error === 'event_closed')
  await setEvent(`starts_on=${T}+1, ends_on=${T}+5`)
  check('活動前：upcoming，店員頁未開', (await event()).status === 'upcoming' && (await call('staff-today', {}, staff)).error === 'event_closed')

  // 設定與故障
  const logs = []; const original = console.error; console.error = (...x) => logs.push(x.map((y) => inspect(y, { depth: 5 })).join(' '))
  process.env.STORE_STAFF_PASSWORD = 'changed-password'
  check('換密碼後舊登入失效', (await call('staff-today', {}, staff)).status === 401)
  process.env.STORE_STAFF_PASSWORD = 'short'
  check('弱密碼整組停用', (await call('staff-login', { password: 'short' })).status === 503)
  process.env.STORE_STAFF_PASSWORD = DEV_PASSWORD
  await setEvent(`starts_on=${T}, ends_on=${T}+5`); code = (await call('staff-today', {}, staff)).code
  await store.sql('ALTER TABLE public.store_members ADD CONSTRAINT boom CHECK (phone <> \'0912000777\')')
  check('資料庫錯誤回 503，不外洩細節', JSON.stringify((await draw('0912000777')).error) === '"server_error"')
  console.error = original
  check('錯誤紀錄沒有個資或認證碼', logs.length >= 2 && !logs.some((l) => /0912000777|王小明|1990-05-05/.test(l) || l.includes(code)), logs)
  console.log(`Store API: ${passed} checks passed (disposable PostgreSQL, real HTTP, no external network).`)
} finally {
  await store.stop()
}
