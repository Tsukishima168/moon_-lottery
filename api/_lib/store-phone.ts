/**
 * 手機號碼規則，伺服器與活動頁共用這一份。
 * 0912-345-678、+886 912 345 678、全形數字都轉成 0912345678；不合格回空字串。
 */
export function normalizePhone(value: unknown): string {
  if (typeof value !== 'string') return ''
  const digits = value.normalize('NFKC').replace(/\p{Cc}/gu, '').trim().slice(0, 40)
    .replace(/[\s\-().]/g, '').replace(/^\+?886(?=9)/, '0')
  return /^09\d{8}$/.test(digits) ? digits : ''
}
