/** 今日驗證碼：台灣日期的月日倒過來寫，例如 2026-12-25 → 5221（2026-12-25 Penso 決定，好記就好）。 */
export const dailyCode = (day: string) => [...day.slice(5).replace('-', '')].reverse().join('')
