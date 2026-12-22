export type Prize = {
  id: string
  label: string
  percent: number
  limit: { max: number; per: 'week' | 'day' } | null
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
  bad_phone: '請確認手機號碼。',
  bad_code: '驗證碼不對，請再跟店員確認一次。',
  bad_profile: '請確認姓名與生日。',
  profile_required: '請選第一次參加，填寫完整資料。',
  guardian_required: '請先取得法定代理人同意。',
  consent_required: '請先閱讀並同意活動資料使用。',
  already_played: '這支手機今天已參加。',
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
export async function api<T>(action: string, body?: object): Promise<T> {
  try {
    const response = await fetch('/api/store/' + action, {
      method: body ? 'POST' : 'GET',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    })
    const result = await response.json()
    if (!response.ok || !result.ok) throw new StoreError(result.error)
    return result
  } catch (error) {
    if (error instanceof StoreError) throw error
    throw new StoreError('network')
  }
}
export const today = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(
    new Date(),
  )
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
  tiramisu: '當場領，缺貨時 30 天內領',
  pudding: '下次來店，30 天內',
  drink20: '下次來店，30 天內',
  blessing: '期末摸彩券 1 張，自動登記',
}
