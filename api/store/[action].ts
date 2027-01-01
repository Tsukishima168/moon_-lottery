/**
 * 來店扭蛋後端：/api/store/<action>
 *
 * 客人：GET event｜POST draw、play、redeem
 * 店員：POST staff-login、staff-logout、staff-today、staff-birthday、staff-recover
 *
 * 抽獎、上限、期限都在資料庫函式裡決定（shop repo migration 20261215070512_store_gacha_draw.sql），這裡只做檢查與轉送。
 * 業務結果一律回 200 ＋ { ok, error }；4xx／5xx 只代表請求或系統有問題。
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  ConfigError, clearStaffCookie, clientKey, createAdminClient, isAllowedOrigin, isStaff, readConfig,
  reserveAttempt, safeEqual, staffCookie, type AdminClient, type StoreConfig,
} from '../_lib/store-security.js'

import { dailyCode } from '../_lib/store-daily-code.js'
import { storeHours } from '../_lib/store-hours.js'
import { normalizePhone } from '../_lib/store-phone.js'
import { verifyStoreLineFriend } from '../_lib/store-line-friend.js'

/** 是不是營業日。特別開店日（例如 2/8）算營業日。 */
async function isOpenDay(db: AdminClient, day: string) {
  const { data, error } = await db.rpc('store_gacha_next_open_day', { p_day: day })
  if (error) throw error
  return data === day
}

async function acceptingVisitors(db: AdminClient) {
  const { day, open } = storeHours(new Date())
  const local = !process.env.VERCEL && process.env.STORE_LOCAL_TEST === '1'
  return (local || open) && isOpenDay(db, day)
}

/** 把當天的驗證碼寫進資料庫，抽獎函式會比對這一列。資料庫自己產生的亂數碼會被蓋掉。 */
async function saveDailyCode(db: AdminClient, eventId: string, day: string) {
  const code = dailyCode(day)
  const { error } = await db.from('store_daily_codes')
    .upsert({ event_id: eventId, valid_on: day, code }, { onConflict: 'event_id,valid_on' })
  if (error) throw error
  return code
}

type Req = IncomingMessage & { query: Record<string, string | string[] | undefined>; body: unknown }
type Json = Record<string, unknown>
interface Context { req: Req; res: ServerResponse; body: Json; config: StoreConfig; db: AdminClient }

const EVENT_SLUG = process.env.STORE_EVENT_SLUG || 'tsuki-daily-2027'
/** 告知事項改版時要換，資料庫會記錄每位客人同意的是哪一版。 */
const CONSENT_VERSION = '2026-12-30-v4'
const CODE_ATTEMPTS = 20
const LOGIN_ATTEMPTS = 10
/** 活動結束後仍可兌換的天數（30 天＋店休順延的餘裕）。 */
const REDEEM_GRACE_DAYS = 45
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const PLAY_COLUMNS = 'id,event_id,kind,prize_id,prize_label,raffle_tickets,played_on,redeem_from,expires_on,redeemed_at'

const fail = (error: string): Json => ({ ok: false, error })
// 控制字元（例如 \u0000）資料庫不收，會變成系統錯誤，先去掉
const text = (value: unknown, max = 200) => (typeof value === 'string' ? value.normalize('NFKC').replace(/\p{Cc}/gu, '').trim().slice(0, max) : '')
const taipeiToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(new Date())
const addDays = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)

async function rpc(db: AdminClient, name: string, args: Json): Promise<Json> {
  const { data, error } = await db.rpc(name, args)
  if (error) throw error
  return data as Json
}

async function findEvent(db: AdminClient) {
  const { data, error } = await db.from('store_events')
    .select('id,name,starts_on,ends_on,is_active,prizes,caps').eq('slug', EVENT_SLUG).maybeSingle()
  if (error) throw error
  return data
}

async function findPlay(db: AdminClient, id: unknown) {
  if (typeof id !== 'string' || !UUID.test(id)) return null
  const { data, error } = await db.from('store_plays').select(PLAY_COLUMNS).eq('id', id).maybeSingle()
  if (error) throw error
  return data
}

const ticket = (play: Json): Json => ({
  play_id: play.id, kind: play.kind, prize_id: play.prize_id, prize_label: play.prize_label, raffle_tickets: play.raffle_tickets,
  played_on: play.played_on, redeem_from: play.redeem_from, expires_on: play.expires_on, redeemed: play.redeemed_at !== null,
  redeemed_at: play.redeemed_at,
})

/** 活動資訊與公開機率。未啟用時不透露獎池。 */
async function event({ db }: Context): Promise<Json> {
  const row = await findEvent(db)
  if (!row?.is_active) return { ok: true, status: 'unavailable' }
  const today = taipeiToday()
  const limits = (row.caps?.limits ?? {}) as Record<string, { per: string; max: number }>
  return {
    ok: true,
    status: today < row.starts_on ? 'upcoming' : today > row.ends_on ? 'ended' :
      await acceptingVisitors(db) ? 'open' : 'closed',
    name: row.name, starts_on: row.starts_on, ends_on: row.ends_on,
    prizes: (row.prizes as Array<{ id: string; label: string; weight: number; redeem: string; hidden?: boolean; public_label?: string }>).map((p) => ({
      id: p.id,
      label: p.hidden ? (p.public_label || '神秘隱藏獎項') : p.label,
      percent: p.weight / 10,
      redeem: p.redeem,
      limit: limits[p.id] ?? null,
      ...(p.hidden ? { hidden: true } : {}),
    })),
  }
}

/** 斷線重送：同編號而且同一支手機才回原本的結果；只查不抽，編號不對或不是本人都當作沒有。 */
async function findDrawn(db: AdminClient, requestId: string, phone: string): Promise<Json | null> {
  const { data: row, error } = await db.from('store_plays').select(`${PLAY_COLUMNS},member_id`).eq('request_id', requestId).maybeSingle()
  if (error) throw error
  if (!row) return null
  const [current, member] = await Promise.all([
    findEvent(db), db.from('store_members').select('id').eq('id', row.member_id).eq('phone', phone).maybeSingle(),
  ])
  if (member.error) throw member.error
  return member.data && current?.id === row.event_id ? { ok: true, ...ticket(row), replayed: true } : null
}

async function draw({ req, body, config, db }: Context): Promise<Json> {
  const phone = normalizePhone(body.phone)
  if (!phone) return fail('bad_phone')
  if (typeof body.request_id !== 'string' || !UUID.test(body.request_id)) return fail('bad_request')
  // 先找已抽成的結果，再看營業時間：打烊前抽成但斷線的客人，打烊後仍拿得回來
  const drawn = await findDrawn(db, body.request_id, phone)
  if (drawn) return drawn
  // 只取回、不抽。編號不存在或手機不符都回同一句，不能拿來查某支手機有沒有抽過
  if (body.recover === true) return fail('no_draw')
  let profile: Json | null = null
  if (body.profile && typeof body.profile === 'object') {
    const p = body.profile as Json
    if (p.consent !== true) return fail('consent_required')
    profile = {
      name: text(p.name, 51), birthday: /^\d{4}-\d{2}-\d{2}$/.test(text(p.birthday)) ? text(p.birthday) : '',
      marketing: p.marketing === true, guardian: p.guardian === true, consent_version: CONSENT_VERSION,
    }
  }
  if (!await acceptingVisitors(db)) return fail('store_closed')
  const today = taipeiToday()
  const code = text(body.code, 12)
  // 店員沒開店員頁也能抽：碼對了就先寫好當天那一列。碼不對的直接交給資料庫計次
  if (code === dailyCode(today)) {
    const row = await findEvent(db)
    if (row?.is_active && today >= row.starts_on && today <= row.ends_on) await saveDailyCode(db, row.id, today)
  }
  if (body.auto_bonus === true) {
    const account = await passportAccount(req, db)
    if (!account) return fail('auth_required')
    return rpc(db, 'store_auto_return_draw', {
      p_account: account, p_slug: EVENT_SLUG, p_phone: phone, p_code: code,
      p_request_id: body.request_id, p_client_key: clientKey(req, config.secret),
    })
  }
  const bonus = body.bonus_code == null || body.bonus_code === '' ? null : text(body.bonus_code, 9).toUpperCase()
  if (bonus !== null && !/^[0-9A-F]{8}$/.test(bonus)) return fail('line_bonus_required')
  const result = await rpc(db, 'store_gacha_draw_with_line', {
    p_slug: EVENT_SLUG, p_phone: phone, p_code: code, p_request_id: body.request_id,
    p_client_key: clientKey(req, config.secret), p_profile: profile, p_bonus_code: bonus,
  })
  if (result.ok && req.headers.authorization) {
    // A committed draw is always returned; wallet sync can be retried with the original request ID.
    try {
      const account = await passportAccount(req, db)
      if (account) {
        const claim = await rpc(db, 'store_claim_prize', { p_account: account, p_request: body.request_id })
        if (claim.ok && bonus === null) await rpc(db, 'store_schedule_verified_return', { p_account: account, p_slug: EVENT_SLUG })
      }
    } catch { console.warn('[store] prize wallet sync unavailable') }
  }
  return result
}

/** 兌換頁：只靠無法猜測的兌換編號，不能用手機查。 */
async function play({ body, db }: Context): Promise<Json> {
  const row = await findPlay(db, body.play_id)
  return row ? { ok: true, ...ticket(row) } : fail('not_found')
}

/** 核銷：店員已登入，或在客人手機上輸入當天認證碼。 */
async function redeem({ req, body, config, db }: Context): Promise<Json> {
  const row = await findPlay(db, body.play_id)
  if (!isStaff(req, config)) {
    const done = await reserveAttempt(db, `store_code:${clientKey(req, config.secret)}`, CODE_ATTEMPTS)
    if (!done) return fail('too_many_attempts')
    if (!row) return fail('not_found')
    const today = taipeiToday()
    if (!safeEqual(dailyCode(today), text(body.code, 12))) return fail('bad_code')
    // 店休日不能用驗證碼核銷，避免客人在家誤按把券用掉
    if (!await isOpenDay(db, today)) return fail('store_closed')
    await done()
  }
  if (!row) return fail('not_found')
  const result = await rpc(db, 'store_gacha_redeem', { p_play_id: row.id })
  // 重複核銷要看得到第一次是什麼時候，店員才能判斷是手滑還是重複領
  if (result.error === 'already_redeemed') return { ...result, redeemed_at: (await findPlay(db, row.id))?.redeemed_at ?? null }
  return result
}

/** 關店核對用：今天各獎抽出幾個、核銷幾個（含之前抽到、今天來領的）。 */
async function dailyCounts(db: AdminClient, eventId: string, today: string) {
  const plays = () => db.from('store_plays').select('prize_id').eq('event_id', eventId)
  const [drawn, redeemed] = await Promise.all([
    plays().eq('played_on', today).eq('kind', 'draw'),
    plays().gte('redeemed_at', `${today}T00:00:00+08:00`),
  ])
  if (drawn.error || redeemed.error) throw drawn.error ?? redeemed.error
  const tally = (rows: Array<{ prize_id: string }>) => rows.reduce<Record<string, number>>((sum, r) => ({ ...sum, [r.prize_id]: (sum[r.prize_id] ?? 0) + 1 }), {})
  return { drawn: tally(drawn.data), redeemed: tally(redeemed.data) }
}

async function staffLogin({ req, res, body, config, db }: Context): Promise<Json> {
  const done = await reserveAttempt(db, `store_staff:${clientKey(req, config.secret)}`, LOGIN_ATTEMPTS)
  if (!done) return fail('too_many_attempts')
  if (typeof body.password !== 'string' || !safeEqual(body.password, config.staffPassword)) return fail('bad_password')
  await done()
  res.setHeader('Set-Cookie', staffCookie(config))
  return { ok: true }
}

async function staffLogout({ res }: Context): Promise<Json> {
  res.setHeader('Set-Cookie', clearStaffCookie())
  return { ok: true }
}

async function staffToday({ db }: Context): Promise<Json> {
  const row = await findEvent(db)
  const today = taipeiToday()
  if (!row) return fail('event_closed')
  // 店休日不給驗證碼，也不能抽獎
  if (!await isOpenDay(db, today)) return fail('store_closed')
  const result = await rpc(db, 'store_gacha_staff_today', { p_slug: EVENT_SLUG })
  if (result.ok) {
    return { ...result, code: await saveDailyCode(db, row.id, String(result.date)), phase: 'open', ...(await dailyCounts(db, row.id, today)) }
  }
  // 活動結束後還有獎要兌換，仍需要當天認證碼；這組碼不能抽獎，因為抽獎會另外檢查活動日期
  if (today <= row.ends_on || today > addDays(row.ends_on, REDEEM_GRACE_DAYS)) return result
  return { ok: true, phase: 'redeem_only', date: today, code: dailyCode(today), plays: 0, remaining: {}, ...(await dailyCounts(db, row.id, today)) }
}

async function passportAccount(req: Req, db: AdminClient): Promise<string | null> {
  const auth = /^Bearer (\S+)$/i.exec(String(req.headers.authorization || ''))
  if (!auth || auth[1].length > 4096) return null
  const { data, error } = await db.auth.getUser(auth[1])
  return !error && data.user && !data.user.is_anonymous ? data.user.id : null
}

async function passportPrizes({ req, body, db, config }: Context): Promise<Json> {
  const account = await passportAccount(req, db)
  if (!account) return fail('auth_required')
  const done = await reserveAttempt(db, 'store_prizes:' + clientKey(req, config.secret), 20)
  if (!done) return fail('too_many_attempts')
  if (body.request_id != null) {
    if (typeof body.request_id !== 'string' || !UUID.test(body.request_id)) return fail('bad_request')
    const claim = await rpc(db, 'store_claim_prize', { p_account: account, p_request: body.request_id })
    if (!claim.ok) return claim
  }
  if (body.line_access_token != null) {
    const lineId = await verifyStoreLineFriend(body.line_access_token)
    if (!lineId) return fail('line_friend_required')
    const result = await rpc(db, 'store_schedule_return', { p_account: account, p_line_id: lineId, p_slug: EVENT_SLUG })
    if (result.ok) await done()
    return result
  }
  await done()
  return { ok: true }
}

async function staffLineBonus({ body, db }: Context): Promise<Json> {
  const phone = normalizePhone(body.phone)
  if (!phone) return fail('bad_phone')
  if (body.checked !== true) return fail('confirm_required')
  if (!await acceptingVisitors(db)) return fail('store_closed')
  return fail('line_auto_only')
}

async function staffBirthday({ body, db }: Context): Promise<Json> {
  const phone = normalizePhone(body.phone)
  if (!await acceptingVisitors(db)) return fail('store_closed')
  return phone ? rpc(db, 'store_gacha_birthday', { p_slug: EVENT_SLUG, p_phone: phone }) : fail('bad_phone')
}

/** 兌換畫面遺失：姓名、手機、生日三項都對才列出。哪一項不對不說明。 */
async function staffRecover({ body, db }: Context): Promise<Json> {
  const phone = normalizePhone(body.phone)
  if (!phone) return fail('bad_phone')
  const row = await findEvent(db)
  const { data: member, error } = await db.from('store_members').select('id,name,birthday').eq('phone', phone).maybeSingle()
  if (error) throw error
  if (!row || !member || text(member.name, 51) !== text(body.name, 51) || member.birthday !== text(body.birthday)) return fail('no_match')
  const { data, error: playsError } = await db.from('store_plays').select(PLAY_COLUMNS)
    .eq('member_id', member.id).eq('event_id', row.id).order('played_on', { ascending: false }).limit(60)
  if (playsError) throw playsError
  return { ok: true, plays: data.filter((p) => p.redeem_from !== null && p.redeemed_at === null).map(ticket) }
}

function person(body: Json) {
  const phone = normalizePhone(body.phone)
  const name = text(body.name, 51)
  const birthday = text(body.birthday)
  const validDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) &&
    Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0,10) === s
  if (!phone || !name || name.length > 50 || !validDate(birthday) || birthday > taipeiToday()) return null
  return { phone, name, birthday }
}

async function pair({ db, body, req, config }: Context) {
  const p = person(body)
  const code = text(body.pair).toUpperCase()
  if (!p || body.checked !== true || !/^[0-9A-F]{12}$/.test(code)) return fail('no_match')
  const done = await reserveAttempt(db, 'store_pair:' + clientKey(req, config.secret), 10)
  if (!done) return fail('too_many_attempts')
  const result = await rpc(db,'store_pair_passport',{p_phone:p.phone,p_name:p.name,p_birth:p.birthday,p_code:code})
  if (result.ok) await done()
  return result
}

async function manager({ body, config, req, db }: Context) {
  const key = process.env.STORE_MANAGER_PASSWORD
  if (!key || key.length < 16 || key === config.staffPassword || key === config.secret) return fail('manager_disabled')
  const done = await reserveAttempt(db, 'store_manager:' + clientKey(req, config.secret), 5)
  if (!done) return fail('too_many_attempts')
  if (typeof body.manager !== 'string' || !safeEqual(body.manager, key)) return fail('bad_password')
  await done()
  const action = text(body.operation)
  if (action === 'makeup') {
    const p = person(body)
    const day = text(body.day)
    if (!p || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day)) ||
      new Date(day).toISOString().slice(0,10)!==day || !UUID.test(text(body.request_id))) return fail('bad_profile')
    if (body.checked !== true || body.consent !== true) return fail('consent_required')
    return rpc(db,'store_makeup',{p_slug:EVENT_SLUG,p_day:day,p_phone:p.phone,p_request_id:body.request_id,
      p_profile:{name:p.name,birthday:p.birthday,consent:true,guardian:body.guardian===true,
        consent_version:CONSENT_VERSION,marketing:false},p_line_bonus:body.line_bonus===true})
  }
  if (!['read','draw','contact','accepted','declined','claimed'].includes(action)) return fail('bad_request')
  if (action !== 'read' && body.checked !== true) return fail('confirm_required')
  const position = typeof body.position === 'number' && [1,2,3].includes(body.position) ? body.position : null
  if (!position && action!=='draw' && action!=='read') return fail('stale_winner')
  return rpc(db,'store_final',{p_slug:EVENT_SLUG,p_action:action,p_position:position})
}

const ROUTES: Record<string, { method: 'GET' | 'POST'; staff?: boolean; run: (ctx: Context) => Promise<Json> }> = {
  event: { method: 'GET', run: event },
  'passport-prizes': { method: 'POST', run: passportPrizes },
  draw: { method: 'POST', run: draw },
  play: { method: 'POST', run: play },
  redeem: { method: 'POST', run: redeem },
  'staff-pair': { method:'POST', staff:true, run:pair },
  'staff-manager': { method:'POST', staff:true, run:manager },
  'staff-login': { method: 'POST', run: staffLogin },
  'staff-logout': { method: 'POST', run: staffLogout },
  'staff-today': { method: 'POST', staff: true, run: staffToday },
  'staff-line-bonus': { method: 'POST', staff: true, run: staffLineBonus },
  'staff-birthday': { method: 'POST', staff: true, run: staffBirthday },
  'staff-recover': { method: 'POST', staff: true, run: staffRecover },
}

// Operational counts only. Do not copy request fields, cookies or voucher IDs.
async function auditOperation(ctx: Context, action: string, result: Json) {
  const signedIn = isStaff(ctx.req, ctx.config)
  const type = action === 'staff-login'
    ? result.ok ? 'store_staff_login' : result.error === 'bad_password' ? 'store_staff_login_failed' : null
    : !result.ok ? null
    : action === 'staff-logout' && signedIn ? 'store_staff_logout'
    : action === 'staff-pair' ? 'store_staff_pair'
    : action === 'staff-manager' ? 'store_manager_' + text(ctx.body.operation)
    : action === 'staff-line-bonus' ? 'store_staff_line_bonus'
    : action === 'staff-birthday' ? 'store_staff_birthday'
    : action === 'staff-recover' ? 'store_staff_lookup'
    : action === 'redeem' ? 'store_redeemed' : null
  if (!type) return
  try {
    const { error } = await ctx.db.rpc('insert_user_event_for_user', {
      p_user_id: null, p_event_type: type, p_site: 'gacha',
      p_metadata: action === 'redeem' ? { source: signedIn ? 'staff' : 'daily_code' } : {},
    }).abortSignal(AbortSignal.timeout(1500))
    if (error) throw error
  } catch {
    // A committed redemption must never become a failure because of telemetry.
    console.warn('[store] audit unavailable', type)
  }
}

export default async function handler(req: Req, res: ServerResponse): Promise<void> {
  const send = (status: number, body: Json) => {
    res.statusCode = status
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    if (!res.hasHeader('Cache-Control')) res.setHeader('Cache-Control', 'no-store')
    res.end(JSON.stringify(body))
  }
  const action = typeof req.query.action === 'string' ? req.query.action : ''
  const passportOrigin = action === 'passport-prizes' && req.headers.origin === 'https://passport.kiwimu.com'
  if (passportOrigin) {
    res.setHeader('Access-Control-Allow-Origin', 'https://passport.kiwimu.com')
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type')
    res.setHeader('Vary', 'Origin')
    if (req.method === 'OPTIONS') { res.statusCode = 204; res.end(); return }
  }
  const route = Object.hasOwn(ROUTES, action) ? ROUTES[action] : undefined
  if (!route) return send(404, fail('not_found'))
  if (req.method !== route.method) {
    res.setHeader('Allow', route.method)
    return send(405, fail('method_not_allowed'))
  }
  let body: Json = {}
  if (route.method === 'POST') {
    if (!passportOrigin && !isAllowedOrigin(req)) return send(403, fail('forbidden'))
    if (!String(req.headers['content-type'] || '').startsWith('application/json')) return send(415, fail('bad_request'))
    try {
      const parsed = req.body // Vercel 在讀取時才解析，格式錯會在這裡丟出
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return send(400, fail('bad_request'))
      body = parsed as Json
    } catch {
      return send(400, fail('bad_request'))
    }
  }
  try {
    const config = readConfig()
    if (route.staff && !isStaff(req, config)) return send(401, fail('staff_required'))
    const ctx = { req, res, body, config, db: createAdminClient(config) }
    const result = await route.run(ctx)
    await auditOperation(ctx, action, result)
    return send(200, result)
  } catch (err) {
    // 紀錄只留動作與錯誤代碼，不寫入手機、姓名或認證碼（資料庫錯誤的 details 可能帶出整列資料）
    const { code, message } = (err ?? {}) as { code?: string; message?: string }
    console.error('[store]', action, err instanceof ConfigError ? message : { code: code ?? 'unknown' })
    return send(503, fail(err instanceof ConfigError ? 'not_configured' : 'server_error'))
  }
}
