/**
 * 來店扭蛋後端的共用防護：來源檢查、店員登入 cookie、錯誤次數限制。
 * 底線開頭的資料夾不會被 Vercel 當成 API 路徑。
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { createClient } from '@supabase/supabase-js'

export class ConfigError extends Error {}

const SESSION_HOURS = 12
// __Host- 前綴：瀏覽器只接受 Secure、Path=/、不含 Domain 的 cookie，其他 kiwimu.com 子網域無法覆寫
const COOKIE = '__Host-store_staff'

export interface StoreConfig {
  supabaseUrl: string
  serviceKey: string
  staffPassword: string
  secret: string
}

/** 設定不完整就整組停用，不要帶著弱密碼或空金鑰上線。 */
export function readConfig(env: NodeJS.ProcessEnv = process.env): StoreConfig {
  const supabaseUrl = env.SUPABASE_URL || env.VITE_SUPABASE_URL || ''
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY || ''
  const staffPassword = env.STORE_STAFF_PASSWORD || ''
  const secret = env.STORE_SESSION_SECRET || ''
  const problems = [
    !supabaseUrl && 'SUPABASE_URL',
    !serviceKey && 'SUPABASE_SERVICE_ROLE_KEY',
    staffPassword.length < 8 && 'STORE_STAFF_PASSWORD（至少 8 碼）',
    secret.length < 32 && 'STORE_SESSION_SECRET（至少 32 碼）',
  ].filter(Boolean)
  if (problems.length) throw new ConfigError(`缺少或不合格的設定：${problems.join('、')}`)
  return { supabaseUrl, serviceKey, staffPassword, secret }
}

export const createAdminClient = (config: StoreConfig) =>
  createClient(config.supabaseUrl, config.serviceKey, { auth: { persistSession: false, autoRefreshToken: false } })
export type AdminClient = ReturnType<typeof createAdminClient>

const sign = (secret: string, text: string) => createHmac('sha256', secret).update(text).digest('base64url')
const sha = (text: string) => createHash('sha256').update(text).digest()
/** 先雜湊成固定長度再比對，回應時間不會洩漏內容或長度。 */
export const safeEqual = (a: string, b: string) => timingSafeEqual(sha(a), sha(b))

/** 只認固定清單與 Vercel 提供的部署網址，不從請求標頭推導。 */
export function isAllowedOrigin(req: IncomingMessage, env: NodeJS.ProcessEnv = process.env): boolean {
  const origin = req.headers.origin
  if (typeof origin !== 'string') return false
  const allowed = ['https://gacha.kiwimu.com']
  if (env.VERCEL_ENV !== 'production') {
    for (const host of [env.VERCEL_URL, env.VERCEL_BRANCH_URL]) if (host) allowed.push(`https://${host}`)
    if (!env.VERCEL && /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)) return true
  }
  return allowed.includes(origin)
}

/** 來源代號：IP 加密後才寫進資料庫，不留原始 IP。x-real-ip 由 Vercel 填入，客人無法偽造。 */
export function clientKey(req: IncomingMessage, secret: string): string {
  const header = req.headers['x-real-ip']
  const ip = (typeof header === 'string' && header) || req.socket?.remoteAddress || 'unknown'
  return sign(secret, `ip:${ip}`).slice(0, 32)
}

// 簽章包含密碼：換密碼後，所有已登入的裝置都要重新登入
const sessionSignature = (config: StoreConfig, expires: string) =>
  sign(config.secret, `staff:${expires}:${config.staffPassword}`)

export function staffCookie(config: StoreConfig, now = Date.now()): string {
  const expires = String(now + SESSION_HOURS * 3600_000)
  return `${COOKIE}=${expires}.${sessionSignature(config, expires)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_HOURS * 3600}`
}
export const clearStaffCookie = () => `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`

export function isStaff(req: IncomingMessage, config: StoreConfig, now = Date.now()): boolean {
  const raw = (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1)
  const [expires, signature, extra] = (raw || '').split('.')
  if (!expires || !signature || extra !== undefined || !/^\d+$/.test(expires)) return false
  return safeEqual(signature, sessionSignature(config, expires)) && Number(expires) > now
}

/**
 * 錯誤次數限制。
 * 先確認是否已在鎖定期（避免鎖定中重試不斷寫入新時間戳、無限延長 15 分鐘）；
 * 未達上限才先寫入一筆「失敗」再計數，同時大量送出也繞不過（超額那筆立刻刪除）；驗證通過才把那筆改成成功。
 * 回傳 null＝已達上限。
 */
export async function reserveAttempt(db: AdminClient, bucket: string, limit: number): Promise<(() => Promise<void>) | null> {
  const since = new Date(Date.now() - 15 * 60_000).toISOString()
  const { count: existing, error: preError } = await db.from('staff_auth_attempts')
    .select('id', { count: 'exact', head: true })
    .eq('bucket_key', bucket).eq('success', false).gt('attempted_at', since)
  if (preError || existing === null) throw preError ?? new Error('attempt count unavailable')
  if (existing >= limit) return null

  const { data, error } = await db.from('staff_auth_attempts').insert({ bucket_key: bucket, success: false }).select('id').single()
  if (error) throw error
  const { count, error: countError } = await db.from('staff_auth_attempts')
    .select('id', { count: 'exact', head: true })
    .eq('bucket_key', bucket).eq('success', false).gt('attempted_at', since)
  if (countError || count === null) throw countError ?? new Error('attempt count unavailable')
  if (count > limit) {
    await db.from('staff_auth_attempts').delete().eq('id', data.id)
    return null
  }
  return async () => {
    const { error: updateError } = await db.from('staff_auth_attempts').update({ success: true }).eq('id', data.id)
    if (updateError) throw updateError
  }
}
