/** 門市現場活動時段。加開日是否營業另由 business_settings 決定。 */
export function storeHours(now: Date) {
  const taipei = new Date(now.getTime() + 8 * 3600000)
  const weekday = taipei.getUTCDay()
  const hour = taipei.getUTCHours()
  const start = weekday === 0 || weekday === 6 ? 11 : 13
  const end = weekday === 6 ? 19 : 18
  return {
    day: taipei.toISOString().slice(0, 10),
    open: hour >= start && hour < end,
  }
}
