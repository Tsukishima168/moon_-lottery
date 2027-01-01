import { normalizePhone } from '../../api/_lib/store-phone'

export type Prize = {
  id: string
  label: string
  percent: number
  limit: { max: number; per: 'week' | 'day' } | null
  hidden?: boolean
}
export type Campaign = {
  status: 'unavailable' | 'upcoming' | 'open' | 'closed' | 'ended'
  starts_on: string
  ends_on: string
  prizes: Prize[]
}
export type Ticket = {
  play_id: string
  prize_id: string
  prize_label: string
  raffle_tickets: number
  redeem_from: string | null
  expires_on: string | null
  redeemed: boolean
  redeemed_at?: string
}
const messages: Record<string, string> = {
  manager_disabled: '店主功能尚未設定，請洽店主。',
  makeup_closed: '限活動營業日，最遲於故障日後三天內補抽。',
  no_entries: '目前沒有符合資格的摸彩券。',
  stale_winner: '領獎進度已更新，請重新查詢。',
  confirm_required: '請先勾選確認事項。',
  bad_phone: '手機號碼要 09 開頭、共 10 碼，例如 0912 345 678。',
  no_draw: '沒有找到結果，剛才應該沒有抽成。請在營業時間再抽一次。',
  bad_code: '驗證碼不對，請再跟店員確認一次。',
  bad_profile: '請確認姓名與生日。',
  profile_required: '請選第一次參加，填寫完整資料。',
  guardian_required: '請先取得法定代理人同意。',
  consent_required: '請先閱讀並同意活動資料使用。',
  already_played: '這支手機今天已完成基本抽獎。LINE@ 加碼請先由店員審核，再輸入加碼碼。',
  line_base_required: '請客人先完成今日基本抽獎，再申請 LINE@ 加碼。',
  line_bonus_required: '加碼碼未核准或不正確，請跟店員確認。',
  line_bonus_used: '這支手機今天的 LINE@ 加碼已使用。',
  auth_required: '請先登入月島護照，再回來使用隔日加碼。',
  return_not_available: '今天沒有可用的回訪加碼資格，請先完成今日基本抽獎並查看護照。',
  line_auto_only: 'LINE@ 回訪加碼已改為護照自動驗證與發放。',
  store_closed: '目前非營業時間，請於營業時間再來。',
  event_closed: '目前未開放抽獎。',
  too_many_attempts: '嘗試次數過多，請稍後再試或洽店員。',
  not_found: '找不到這張兌換券，請洽店員補發。',
  already_redeemed: '已經核銷。',
  too_early: '還沒到兌換日期。',
  expired: '已超過兌換期限。',
  nothing_to_redeem: '這次沒有需要核銷的獎品。',
  bad_password: '密碼有誤。',
  staff_required: '請先登入店員工作台。',
  no_member: '請先完成首次參加。',
  not_birthday_month: '本月不是生日月。',
  already_claimed: '本期生日禮已領取。',
  no_match: '資料不符，請重新核對。',
  not_configured: '活動尚未開始。',
}
export class StoreError extends Error {
  constructor(public code: string) {
    super(messages[code] ?? '連線暫時失敗，請留在本頁重試。')
  }
  /** 伺服器已明確拒絕，確定沒有抽成；斷線或系統錯誤則無法確定。 */
  get rejected() {
    return this.code in messages
  }
}
export async function api<T>(action: string, body?: object, accessToken?: string): Promise<T> {
  // iOS 15 以下沒有 AbortSignal.timeout，自己計時。讀完回應內容才清掉計時器。
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), 20000)
  try {
    const response = await fetch('/api/store/' + action, {
      method: body ? 'POST' : 'GET',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json', ...(accessToken ? { Authorization: 'Bearer ' + accessToken } : {}) },
      body: JSON.stringify(body),
      signal: abort.signal,
    })
    const result = await response.json()
    if (!response.ok || !result.ok) throw new StoreError(result.error)
    return result
  } catch (error) {
    if (error instanceof StoreError) throw error
    throw new StoreError('network')
  } finally {
    clearTimeout(timer)
  }
}
/** iOS 15.3 以下沒有 crypto.randomUUID，改用同樣安全的亂數自己組。 */
export function newRequestId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5')
}
export const today = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(
    new Date(),
  )
// 還沒確認結果的抽獎編號，依「台灣日期＋手機」分開存：換人或換日不共用，同一人斷線重試沿用原編號。
// 前幾天的編號留著，只用來取回當天的結果，不會再拿去抽。
// 只放在這個分頁（sessionStorage），關掉就清除；瀏覽器不准暫存時會丟出錯誤，由呼叫端處理。
const pendingKey = 'tsuki.draw.pending'
/** 手機寫法不同（空格、+886、全形）也要算同一人。 */
const pendingFor = (phone: string) => today() + '|' + normalizePhone(phone)
function readPending(): Record<string, string> {
  const raw = sessionStorage.getItem(pendingKey)
  try {
    return JSON.parse(raw || '{}') as Record<string, string>
  } catch {
    return {}
  }
}
export const hasPending = () => Object.keys(readPending()).length > 0
/** 結果已確定，只清掉這一筆編號。 */
function settle(key: string) {
  const { [key]: _done, ...rest } = readPending()
  if (Object.keys(rest).length) sessionStorage.setItem(pendingKey, JSON.stringify(rest))
  else sessionStorage.removeItem(pendingKey)
}
/** 今天抽獎用的編號：有還沒確認的就沿用，沒有才產生。 */
export function claimRequest(phone: string) {
  const key = pendingFor(phone)
  const all = readPending()
  const fresh = !all[key]
  const id = all[key] || newRequestId()
  sessionStorage.setItem(pendingKey, JSON.stringify({ ...all, [key]: id }))
  return { id, fresh, settle: () => settle(key) }
}
/** 這支手機還沒確認的編號，最早的先回；isToday 為 false 的只能取回，不能抽。 */
export function pendingRequest(phone: string) {
  const all = readPending()
  const key = Object.keys(all).filter((k) => k.endsWith('|' + normalizePhone(phone))).sort()[0]
  if (!key) return
  const day = key.split('|')[0]
  return { id: all[key], day, isToday: day === today(), settle: () => settle(key) }
}
const CLOSED_DATES = ['2027-01-21', '2027-01-22']
const EXTRA_OPEN_DATES = ['2027-02-08']
/** 從這天起算的第一個營業日。只用在顯示；能不能兌換仍由伺服器決定。日期與 main.tsx 的店休說明一致。 */
export function nextOpenDay(day: string): string {
  const date = new Date(day + 'T00:00:00Z')
  for (let i = 0; i < 14; i++) {
    const key = date.toISOString().slice(0, 10)
    if (EXTRA_OPEN_DATES.includes(key) || (!CLOSED_DATES.includes(key) && date.getUTCDay() !== 1)) return key
    date.setUTCDate(date.getUTCDate() + 1)
  }
  return day
}
export const ticketUrl = (id: string) => location.origin + '/store/r#' + id
export const HOURS = '週二至五 13:00–18:00、週六 11:00–19:00、週日 11:00–18:00'
export const instructions: Record<string, string> = {
  basque: '30 天內，取貨前 3 天預約',
  crepe: '當場領，缺貨時 30 天內領',
  mystery: '當場領，缺貨時 30 天內領',
  tiramisu: '當場領，缺貨時 30 天內領',
  pudding: '下次來店，30 天內',
  drink20: '下次來店，30 天內',
  blessing: '期末摸彩券 1 張，自動登記',
}
