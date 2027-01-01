// 來店扭蛋 API 測試：真的 PostgreSQL、真的 HTTP。不連外、不讀 .env。
import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import { inspect } from 'node:util'
import { CAPS, DEV_MANAGER_PASSWORD, DEV_PASSWORD, PRIZES, lit, startStore } from './store-dev-env.mjs'

import { dailyCode } from '../api/_lib/store-daily-code.ts'
import { storeHours } from '../api/_lib/store-hours.ts'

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
  for (const [instant, expected] of [
    ['2027-02-08T12:59:59+08:00', false], ['2027-02-08T13:00:00+08:00', true],
    ['2027-02-08T18:00:00+08:00', false], ['2027-02-06T18:59:59+08:00', true],
    ['2027-02-06T19:00:00+08:00', false], ['2027-02-07T11:00:00+08:00', true],
    ['2027-02-07T18:00:00+08:00', false],
  ]) check('台灣營業時間 ' + instant, storeHours(new Date(instant)).open === expected)
  check('台灣午夜換日', storeHours(new Date('2027-02-07T16:00:00Z')).day === '2027-02-08')
  for (const [day, expected] of [['2026-12-25', '5221'], ['2026-12-30', '0321'], ['2027-01-01', '1010'], ['2027-01-05', '5010'], ['2027-02-16', '6120']]) {
    check(`${day} 的驗證碼是 ${expected}`, dailyCode(day) === expected, dailyCode(day))
  }
  // 活動尚未建立
  const none = await (await fetch(`${store.url}/api/store/event`)).json()
  check('沒有活動回 unavailable', none.status === 'unavailable', none)
  await store.sql(`INSERT INTO public.store_events(slug,name,starts_on,ends_on,is_active,prizes,caps) VALUES ('local','月島每日一抽',${T},${T}+41,false,${lit(PRIZES)},${lit(CAPS)})`)
  const event = async () => (await fetch(`${store.url}/api/store/event`)).json()
  check('未啟用不透露獎池', !('prizes' in (await event())))
  await setEvent('is_active=true')
  const ev = await event()
  check('公開機率合計 100%', ev.status === 'open' && ev.prizes.reduce((s, p) => s + p.percent, 0) === 100, ev)
  check('公開數量上限', ev.prizes[0].limit.max === 1 && ev.prizes[0].limit.per === 'week' && ev.prizes[1].limit.max === 2 && ev.prizes[1].limit.per === 'day' && ev.prizes[2].limit.max === 3 && ev.prizes[2].limit.per === 'week' && ev.prizes[3].limit === null, ev.prizes)
  check('公開列表隱藏神秘獎項真實名稱', ev.prizes[2].label === '神秘隱藏獎項' && ev.prizes[2].hidden === true && !JSON.stringify(ev).includes('測試用隱藏品名'), ev.prizes[2])

  // 請求格式與來源
  check('未知動作 404', (await call('nope')).status === 404 && (await call('constructor')).status === 404)
  check('用錯方法 405', (await call('draw', null, { method: 'GET' })).status === 405)
  for (const origin of ['https://evil.example', 'https://gacha.kiwimu.com.evil.example', 'null']) check(`擋下來源 ${origin}`, (await call('draw', {}, { headers: { origin } })).status === 403)
  check('壞掉的 JSON 400', (await call('draw', null, { raw: '{' })).status === 400)
  check('陣列不是合法內容', (await call('draw', null, { raw: '[]' })).status === 400)
  check('控制字元不會變成系統錯誤', (await call('draw', { phone: '0912000000', code: '\u0000', request_id: randomUUID(), profile: { name: '王\u0000', birthday: '1990-05-05', consent: true } })).error === 'bad_code')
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
  // 店員還沒開過店員頁：碼對就能抽，碼錯不會先寫入。抽完清掉，後面從頭開始
  const todayCode = dailyCode(await store.sql(`SELECT ${T}`))
  const wrongCode = todayCode === '9999' ? '8888' : '9999'
  check('沒開店員頁，碼錯不能抽', (await draw('0912000090', { code: wrongCode })).error === 'bad_code' && (await store.sql('SELECT count(*) FROM public.store_daily_codes')) === '0')
  const early = await draw('0912000090', { code: todayCode })
  check('沒開店員頁，碼對就能抽', early.ok === true, early)
  await store.sql('DELETE FROM public.store_plays; DELETE FROM public.store_members')
  // 舊的 6 位亂數碼還留著時，打開店員頁會換成新的
  await store.sql("UPDATE public.store_daily_codes SET code='123456'")
  const today = await call('staff-today', {}, staff); code = today.code
  check('舊的 6 碼會換掉，也不能再用', (await store.sql('SELECT code FROM public.store_daily_codes')) === todayCode && (await draw('0912000090', { code: '123456' })).error === 'bad_code')
  check('店員今日資訊', code === todayCode && today.phase === 'open' && today.remaining.basque === 1 && today.remaining.crepe === 2 && today.remaining.mystery === 3, today)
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
  await setEvent(`prizes=${lit(only('crepe'))}`)
  check('沒勾同意不收資料', (await draw('0912000001', { profile: { ...profile, consent: 'true' } })).error === 'consent_required')
  check('認證碼錯', (await draw('0912000001', { code: '000' })).error === 'bad_code')
  check('第一次要填資料', (await draw('0912000001', { profile: undefined })).error === 'profile_required')
  check('生日格式錯', (await draw('0912000001', { profile: { ...profile, birthday: '5/5/1990' } })).error === 'bad_profile')
  check('姓名太長', (await draw('0912000001', { profile: { ...profile, name: '長'.repeat(60) } })).error === 'bad_profile')
  check('請求編號格式錯', (await draw('0912000001', { request_id: 'x' })).error === 'bad_request')
  check('以上都沒留下會員', (await store.sql('SELECT count(*) FROM public.store_members')) === '0')
  const id = randomUUID()
  const a = await draw('+886 912-000-001', { request_id: id, line_bonus: true })
  check('客人自行勾選不能發放 LINE@ 摸彩券', a.ok && a.prize_id === 'crepe' && a.raffle_tickets === 0, a)
  check('國際格式存成 09 開頭，並記錄同意版本', (await store.sql('SELECT phone||name||consent_version FROM public.store_members')) === '0912000001王小明2026-12-30-v4')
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
  const sources = await store.sql("SELECT string_agg(meta->>'source',',' ORDER BY meta->>'source') FROM local_audit WHERE kind='store_redeemed'")
  check('只記錄成功核銷，來源各一次', sources === 'daily_code,staff')
  const c = await draw('0912000003')
  check('二獎每天 2 個，第 3 位改三獎', c.prize_id === 'pudding', c)
  check('下次來店的獎今天不能核銷', (await call('redeem', { play_id: c.play_id, code })).error === 'too_early')
  const closing = await call('staff-today', {}, staff)
  check('關店核對數量', closing.plays === 3 && closing.drawn.crepe === 2 && closing.drawn.pudding === 1 && closing.redeemed.crepe === 2 && !closing.redeemed.pudding && closing.remaining.crepe === 0 && closing.remaining.mystery === 3, closing)
  // 隱藏獎項：抽中才揭曉名稱，每週限量 3 個，第 4 位改降級為烤布丁
  await setEvent(`prizes=${lit(only('mystery'))}`)
  const mysteryWins = []
  for (const phone of ['0912000081', '0912000082', '0912000083', '0912000084']) mysteryWins.push(await draw(phone))
  check('隱藏獎項抽中揭曉真實名稱且可當場領', mysteryWins.slice(0, 3).every((w) => w.ok && w.prize_id === 'mystery' && w.prize_label === '測試用隱藏品名' && w.redeem_from === today.date), mysteryWins)
  check('隱藏獎項每週限量 3 個，第 4 位改烤布丁', mysteryWins[3].ok && mysteryWins[3].prize_id === 'pudding', mysteryWins[3])
  await store.sql("DELETE FROM public.store_plays WHERE member_id IN (SELECT id FROM public.store_members WHERE phone LIKE '091200008%'); DELETE FROM public.store_members WHERE phone LIKE '091200008%'")
  await setEvent(`prizes=${lit(only('crepe'))}`)
  // Staff-verified extra draw shares the same prize caps and consumes the approval atomically.
  const approve = (phone, checked = true, options = staff) => call('staff-line-bonus', { phone, checked }, options)
  check('未登入不可審核', (await approve('0912000001', true, {})).status === 401)
  check('未確認不可審核', (await approve('0912000001', false)).error === 'confirm_required')
  check('舊店員入口停止發放即日新碼', (await approve('0912000999')).error === 'line_auto_only')
  check('沒有審核碼不能加抽', (await draw('0912000001', { bonus_code: 'ABCDEF00' })).error === 'line_bonus_required')
  const legacyApprove = async(phone) => JSON.parse(await store.sql(`SELECT public.store_gacha_approve_line('local',${lit(phone)})`))
  const approved = await legacyApprove('0912000001')
  check('審核產生 8 碼', approved.ok && /^[0-9A-F]{8}$/.test(approved.code))
  check('重複審核同一資格', (await legacyApprove('0912000001')).code === approved.code)
  check('加碼碼不能轉給其他手機', (await draw('0912000002', { bonus_code: approved.code })).error === 'line_bonus_required')
  const extraId = randomUUID()
  const attempts = await Promise.all([draw('0912000001', { bonus_code: approved.code, request_id: extraId }), draw('0912000001', { bonus_code: approved.code })])
  const wonExtra = attempts.find(r => r.ok)
  check('並行申請只能加抽一次且共用獎品上限', attempts.filter(r => r.ok).length === 1 && wonExtra.prize_id === 'pudding' && wonExtra.raffle_tickets === 1, attempts)
  check('再次核准已用資格被拒絕', (await legacyApprove('0912000001')).error === 'line_bonus_used')
  check('第三抽被拒絕', (await draw('0912000001', { bonus_code: approved.code })).error === 'line_bonus_used')
  check('資格記錄已消耗', (await store.sql("SELECT count(*) FROM public.store_line_approvals WHERE consumed_at IS NOT NULL")) === '1')
  check('公開角色不得讀取資格', (await store.sql("SELECT has_table_privilege('anon','public.store_line_approvals','SELECT')")) === 'f')
  check('公開角色不得核准資格', (await store.sql("SELECT has_function_privilege('anon','public.store_gacha_approve_line(text,text)','EXECUTE')")) === 'f')
  // Remove only test extra prize before existing count-specific scenarios.
  await store.sql('DELETE FROM public.store_line_approvals; DELETE FROM public.store_plays WHERE draw_slot=2')
  const hours = (v) => store.sql(`UPDATE public.business_settings SET setting_value=${lit(v)}`)
  const day = await store.sql(`SELECT ${T}`); const dow = new Date(`${day}T00:00:00Z`).getUTCDay()
  await hours({ closed_days: [dow] }); check('每週公休日不給認證碼', (await call('staff-today', {}, staff)).error === 'store_closed')
  await hours({ closed_days: [dow], special_openings: [day] }); check('特別開店日照常', (await call('staff-today', {}, staff)).ok)
  await hours({ closed_days: [], special_closures: [day] }); check('臨時店休不給認證碼', (await call('staff-today', {}, staff)).error === 'store_closed')
  check('店休日不能用驗證碼核銷', (await call('redeem', { play_id: c.play_id, code })).error === 'store_closed')
  check('臨時店休同步關閉活動頁', (await event()).status === 'closed')
  check('已發的認證碼不能在臨時店休抽獎', (await draw('0912000088')).error === 'store_closed')
  const late = await draw('0912-000-001', { request_id: id, code: '', profile: undefined })
  check('打烊後同編號同手機拿回原結果', late.ok && late.play_id === a.play_id && late.prize_id === a.prize_id && late.raffle_tickets === a.raffle_tickets, late)
  const peek = await draw('0912000002', { request_id: id })
  check('打烊後別人用同編號看不到結果', peek.error === 'store_closed' && !('play_id' in peek), peek)
  check('打烊後新編號不能抽', (await draw('0912000001', { request_id: randomUUID() })).error === 'store_closed')
  // 只取回：不需要驗證碼，永遠不會抽；編號不存在與手機不符的回應要一模一樣
  const back = (phone, request_id) => call('draw', { phone, request_id, recover: true })
  check('只取回：同編號同手機拿回原結果', (await back('0912000001', id)).play_id === a.play_id)
  const [wrongPhone, wrongId, stranger] = [await back('0912000002', id), await back('0912000001', randomUUID()), await back('0912999999', randomUUID())]
    .map(({ headers, ...rest }) => JSON.stringify(rest))
  check('只取回：看不出手機有沒有抽過', wrongPhone === wrongId && wrongId === stranger && JSON.parse(stranger).error === 'no_draw', [wrongPhone, wrongId, stranger])
  check('打烊後重試沒有多抽', (await store.sql('SELECT count(*) FROM public.store_plays')) === '3')
  check('臨時店休不能領生日禮', (await call('staff-birthday', { phone: '0912000001' }, staff)).error === 'store_closed')
  await hours({ closed_days: [] })
  check('營業中只取回也不會抽', (await call('draw', { phone: '0912000077', code, profile, request_id: randomUUID(), recover: true })).error === 'no_draw'
    && (await store.sql('SELECT count(*) FROM public.store_plays')) === '3')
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
  check('結束後仍有核銷用認證碼，重看不變', after.phase === 'redeem_only' && code === todayCode && (await call('staff-today', {}, staff)).code === code, after)
  check('結束後的碼不能抽獎', (await draw('0912000009')).error === 'event_closed')
  check('結束後可以核銷', (await call('redeem', { play_id: c.play_id, code })).ok)
  check('活動狀態 ended', (await event()).status === 'ended')
  await setEvent(`starts_on=${T}-90, ends_on=${T}-46`); await store.sql('DELETE FROM public.store_daily_codes')
  check('超過兌換期就不再產生碼', (await call('staff-today', {}, staff)).error === 'event_closed')
  await setEvent(`starts_on=${T}+1, ends_on=${T}+5`)
  check('活動前：upcoming，店員頁未開', (await event()).status === 'upcoming' && (await call('staff-today', {}, staff)).error === 'event_closed')

  // 店主：故障補抽
  ip = '10.0.0.8'
  await store.sql('DELETE FROM public.store_daily_codes')
  await setEvent(`starts_on=${T}-10, ends_on=${T}+10, prizes=${lit(only('pudding'))}`)
  const boss = (operation, extra = {}, options = staff) => call('staff-manager', { operation, manager: DEV_MANAGER_PASSWORD, checked: true, ...extra }, options)
  const dayOf = (n) => store.sql(`SELECT ${T}-${n}`)
  const [yesterday, tooOld] = [await dayOf(1), await dayOf(4)]
  const guest = { phone: '0912000201', name: '補抽客', birthday: '1990-05-05', day: yesterday, consent: true, request_id: randomUUID() }
  check('店主功能也要先登入店員', (await boss('read', {}, {})).status === 401 && (await call('staff-pair')).status === 401)
  check('店主密碼錯', (await boss('read', { manager: DEV_PASSWORD })).error === 'bad_password')
  for (const bad of [undefined, 'short', DEV_PASSWORD, process.env.STORE_SESSION_SECRET]) {
    if (bad === undefined) delete process.env.STORE_MANAGER_PASSWORD; else process.env.STORE_MANAGER_PASSWORD = bad
    check('店主密碼未設定、太短或與其他密鑰相同就停用', (await boss('read', { manager: bad ?? '' })).error === 'manager_disabled')
  }
  process.env.STORE_MANAGER_PASSWORD = DEV_MANAGER_PASSWORD
  check('補抽要客人同意與店主核對', (await boss('makeup', { ...guest, consent: false })).error === 'consent_required' && (await boss('makeup', { ...guest, checked: false })).error === 'consent_required')
  check('超過三天不能補抽', (await boss('makeup', { ...guest, day: tooOld })).error === 'makeup_closed')
  check('不存在的日期', (await boss('makeup', { ...guest, day: '2027-02-30' })).error === 'bad_profile')
  const made = await boss('makeup', guest)
  check('補抽成功，回應不含個資', made.ok && made.prize_id === 'pudding' && !['name', 'phone', 'member_id'].some((k) => k in made), made)
  check('斷線重送拿回同一個結果', (await boss('makeup', guest)).play_id === made.play_id)
  check('同一天不能補抽第二次', (await boss('makeup', { ...guest, request_id: randomUUID() })).error === 'already_played')
  check('補抽記在故障當天', (await store.sql(`SELECT played_on::text FROM public.store_plays WHERE id='${made.play_id}'`)) === yesterday)
  check('同手機但姓名不符', (await boss('makeup', { ...guest, name: '別人', day: await dayOf(2), request_id: randomUUID() })).error === 'no_match')

  // 店員：連結 Passport
  const account = randomUUID()
  await store.sql(`INSERT INTO auth.users(id) VALUES ('${account}');
    INSERT INTO public.passport_activity_settings(account,enabled_at,pair_code,pair_until) VALUES ('${account}',now(),'ABCDEF012345',now()+interval '5 minutes')`)
  const pairing = { phone: guest.phone, name: guest.name, birthday: guest.birthday, pair: 'abcdef012345', checked: true }
  const pair = (extra = {}) => call('staff-pair', { ...pairing, ...extra }, staff)
  check('沒核對本人不能配對', (await pair({ checked: false })).error === 'no_match')
  check('沒同意行銷與整合不能配對', (await pair()).error === 'no_match')
  await store.sql(`UPDATE public.store_members SET marketing_consent=true, marketing_consent_at=now() WHERE phone='${guest.phone}'`)
  check('姓名不符不能配對', (await pair({ name: '別人' })).error === 'no_match')
  check('配對碼不分大小寫，配對成功', (await pair()).ok)
  check('配對碼只能用一次', (await pair()).error === 'no_match')
  check('連到正確的帳號', (await store.sql(`SELECT user_id FROM public.store_members WHERE phone='${guest.phone}'`)) === account)

  // 店主：期末摸彩。實際抽出受日期限制，名單直接放進資料庫，測試領獎流程。
  check('活動還沒結束不能抽期末獎', (await boss('draw')).error === 'too_early')
  const before = await boss('read')
  check('抽出前只看得到券數', before.ok && before.drawn === false && !('winners' in before), before)
  await store.sql(`INSERT INTO public.store_final_entries(event_id,member_id,tickets,position)
    SELECT e.id, m.id, 1, row_number() OVER (ORDER BY m.phone) FROM public.store_events e, public.store_members m WHERE m.phone IN ('0912000001','0912000002','0912000003')`)
  const drawn = await boss('draw')
  check('已有名單就不會重抽', drawn.drawn && drawn.winners.length === 3 && drawn.position === 1 && drawn.state === 'waiting', drawn)
  check('名單只有遮蔽姓名與末三碼', drawn.contact === null && !/王小明|0912000/.test(JSON.stringify(drawn)), drawn)
  check('查電話只給目前的得獎者', (await boss('contact', { position: 1 })).contact === '0912000001' && !(await boss('contact', { position: 2 })).contact)
  check('每個動作都要確認', (await boss('accepted', { position: 1, checked: false })).error === 'confirm_required')
  check('還沒回覆不能直接取貨', (await boss('claimed', { position: 1 })).error === 'stale_winner')
  const next = await boss('declined', { position: 1 })
  check('放棄後由備取遞補', next.position === 2 && next.state === 'waiting', next)
  check('舊畫面重按不會多跳一位', (await boss('declined', { position: 1 })).error === 'stale_winner')
  check('回覆後取貨', (await boss('accepted', { position: 2 })).state === 'accepted' && (await boss('claimed', { position: 2 })).state === 'claimed')
  check('取貨後不能再改', (await boss('declined', { position: 2 })).error === 'stale_winner')
  check('抽出後不能再補抽', (await boss('makeup', { ...guest, phone: '0912000202', request_id: randomUUID() })).error === 'makeup_closed')
  ip = '10.0.0.9'
  for (let i = 0; i < 5; i++) await boss('read', { manager: 'wrong-manager-password' })
  check('店主密碼錯 5 次後鎖住，正確密碼也不行', (await boss('read')).error === 'too_many_attempts')
  ip = '10.0.0.6'

  const logout = await call('staff-logout', {}, staff)
  check('登出清除登入 cookie', logout.ok && logout.headers.get('set-cookie').includes('Max-Age=0'))
  const audit = await store.sql("SELECT DISTINCT kind FROM local_audit")
  check('店員登入成功、失敗、查詢、登出軌跡', ['store_staff_login','store_staff_login_failed','store_staff_lookup','store_staff_logout'].every(k => audit.split('\n').includes(k)))
  check('店主操作留下軌跡', ['store_staff_pair','store_manager_makeup','store_manager_contact','store_manager_declined','store_manager_claimed'].every(k => audit.split('\n').includes(k)), audit)
  check('稽核不留客人或憑證欄位', await store.sql("SELECT count(*) FROM local_audit WHERE actor IS NOT NULL OR site <> 'gacha' OR meta - 'source' <> '{}'::jsonb") === '0')
  await store.sql('DROP TABLE local_audit')
  check('稽核中斷不阻擋店員登出', (await call('staff-logout', {}, staff)).ok)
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
  // The actual HTTP route validates the Passport session and calls LINE from the server.
  const testAccount = randomUUID(), testClaim = randomUUID()
  await store.sql(`INSERT INTO auth.users(id) VALUES(${lit(testAccount)});`)
  await setEvent(`starts_on=${T}, ends_on=${T}+5`)
  const testBase = await draw('0900008766',{request_id:testClaim})
  check('HTTP fixture base draw',testBase.ok)
  const passportHeaders={ origin:'https://passport.kiwimu.com', authorization:'Bearer fixture-account-'+testAccount }
  const unauth = await call('passport-prizes',{request_id:testClaim},{headers:{origin:'https://passport.kiwimu.com'}})
  check('Passport claim requires account session',unauth.error==='auth_required' && unauth.headers.get('access-control-allow-origin')==='https://passport.kiwimu.com')
  const actualFetch=globalThis.fetch
  globalThis.fetch=async(url,options)=>{
    if(String(url).startsWith('https://api.line.me/oauth2/v2.1/verify'))return Response.json({client_id:'2009156462',expires_in:600,scope:'profile'})
    if(String(url)==='https://api.line.me/v2/profile')return Response.json({userId:'U'+'2'.repeat(32)})
    if(String(url)==='https://api.line.me/friendship/v1/status')return Response.json({friendFlag:true})
    return actualFetch(url,options)
  }
  try {
    const result=await call('passport-prizes',{request_id:testClaim,line_access_token:'fixture-line'},{headers:passportHeaders})
    check('verified LINE+Passport HTTP schedules next day',result.ok && result.eligible_on>await store.sql('SELECT public.store_gacha_today()'),result)
    check('HTTP auto bonus before eligibility refused',(await call('draw',{phone:'0900008766',code,request_id:randomUUID(),auto_bonus:true},{headers:{authorization:passportHeaders.authorization}})).error==='return_not_available')
  } finally {globalThis.fetch=actualFetch}
  // Private wallet / next-day grant tests use a fully rolled-back PostgreSQL transaction.
  const regression = await store.sql(`BEGIN;
  DO $test$
  DECLARE d date:=public.store_gacha_today(); ev uuid; a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid();
  first_id uuid:=gen_random_uuid(); second_id uuid:=gen_random_uuid(); r jsonb; g jsonb; eligible date;
  BEGIN
    INSERT INTO auth.users(id) VALUES(a),(b);
    INSERT INTO public.store_events(slug,name,starts_on,ends_on,is_active,prizes,caps)
     VALUES('return-fixture','return',d,d+10,true,${lit(only('pudding'))},${lit(CAPS)}) RETURNING id INTO ev;
    INSERT INTO public.store_daily_codes(event_id,valid_on,code) VALUES(ev,d,'1234');
    r:=public.store_gacha_draw_with_line('return-fixture','0900008765','1234',first_id,'fixture-key','{"name":"Test","birthday":"1990-01-01","consent_version":"fixture"}',NULL);
    IF r->>'ok'<>'true' THEN RAISE EXCEPTION 'base'; END IF;
    IF public.store_claim_prize(a,(r->>'play_id')::uuid)->>'error'<>'claim_not_found' THEN RAISE EXCEPTION 'public QR accepted as claim'; END IF;
    IF public.store_claim_prize(a,first_id)->>'ok'<>'true' THEN RAISE EXCEPTION 'claim'; END IF;
    IF public.store_claim_prize(b,first_id)->>'error'<>'claim_in_use' THEN RAISE EXCEPTION 'claim theft'; END IF;
    g:=public.store_schedule_return(a,'U11111111111111111111111111111111','return-fixture');
    IF g->>'ok'<>'true' OR (g->>'eligible_on')::date<=d THEN RAISE EXCEPTION 'same-day grant'; END IF;
    eligible:=(g->>'eligible_on')::date;
    IF public.store_auto_return_draw(a,'return-fixture','0900008765','1234',gen_random_uuid(),'fixture-key')->>'error'<>'return_not_available' THEN RAISE EXCEPTION 'same-day use'; END IF;
    PERFORM set_config('request.jwt.claim.sub',b::text,true);
    IF jsonb_array_length(public.passport_store_prizes()->'items')<>0 THEN RAISE EXCEPTION 'private prizes leaked'; END IF;
    PERFORM set_config('request.jwt.claim.sub',a::text,true);
    IF jsonb_array_length(public.passport_store_prizes()->'items')<>1 OR jsonb_array_length(public.passport_store_prizes()->'grants')<>1 THEN RAISE EXCEPTION 'wallet'; END IF;
    -- Simulate the next eligible date inside this rolled-back transaction only.
    EXECUTE format('CREATE OR REPLACE FUNCTION public.store_gacha_today() RETURNS date LANGUAGE sql STABLE SET search_path='''' AS %L', 'SELECT '||quote_literal(eligible::text)||'::date');
    INSERT INTO public.store_daily_codes(event_id,valid_on,code) VALUES(ev,eligible,'1234');
    IF public.store_auto_return_draw(a,'return-fixture','0900008765','1234',gen_random_uuid(),'fixture-key')->>'error'<>'line_bonus_required' THEN RAISE EXCEPTION 'no base draw'; END IF;
    r:=public.store_gacha_draw_with_line('return-fixture','0900008765','1234',gen_random_uuid(),'fixture-key',NULL,NULL);
    IF r->>'ok'<>'true' THEN RAISE EXCEPTION 'next day base'; END IF;
    IF public.store_auto_return_draw(b,'return-fixture','0900008765','1234',gen_random_uuid(),'fixture-key')->>'error'<>'return_not_available' THEN RAISE EXCEPTION 'other account'; END IF;
    r:=public.store_auto_return_draw(a,'return-fixture','0900008765','1234',second_id,'fixture-key');
    IF r->>'ok'<>'true' THEN RAISE EXCEPTION 'next day bonus'; END IF;
    IF public.store_auto_return_draw(a,'return-fixture','0900008765','1234',gen_random_uuid(),'fixture-key')->>'error'<>'line_bonus_used' THEN RAISE EXCEPTION 'third draw'; END IF;
    IF jsonb_array_length(public.passport_store_prizes()->'items')<>2 THEN RAISE EXCEPTION 'bonus wallet'; END IF;
  END $test$;
  ROLLBACK;
  SELECT 'return_wallet_ok';`)
  check('隔日領取、會員隔離、QR與保存碼分離、第三抽拒絕、獎品自動存入',regression==='return_wallet_ok',regression)
  check('匿名無法執行私人錢包',await store.sql("SELECT has_function_privilege('anon','public.passport_store_prizes()','EXECUTE')")==='f')
  console.log(`Store API: ${passed} checks passed (disposable PostgreSQL, real HTTP, no external network).`)
} finally {
  await store.stop()
}
