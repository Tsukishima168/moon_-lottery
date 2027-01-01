import { afterEach, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { nextOpenDay } from './api'
import { Voucher } from './Voucher'

afterEach(() => { vi.useRealTimers() })
function render(day: string, redeemed = false, prize = 'pudding', redeemFrom = '2027-01-01') {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(day))
  return renderToStaticMarkup(<Voucher id="fixture" initial={{
    play_id: 'fixture', prize_id: prize, prize_label: '測試', raffle_tickets: 1,
    redeem_from: redeemFrom, expires_on: '2027-01-30', redeemed,
  }}/>)
}
it('uses the Taipei day across midnight and a year boundary', () => {
  const early = render('2026-12-31T15:59:59Z')
  expect(early).toContain('明天起可兌換')
  expect(early).toContain('複製兌換連結')
  expect(early).not.toContain('領獎核銷')
  const active = render('2026-12-31T16:00:00Z')
  expect(active).toContain('現在可兌換')
  expect(active).toContain('領獎核銷')
})
it('respects future dates, expiry, reservations and prior redemptions', () => {
  expect(render('2026-12-25')).toContain('2027-01-01 起可兌換')
  expect(render('2027-01-31')).toContain('已過期')
  expect(render('2027-01-01', true)).toContain('已核銷')
  expect(render('2026-12-31', false, 'basque')).toContain('請提前 3 天預約取貨')
})
it('shows the next business day when the voucher would open on a closed day', () => {
  expect(nextOpenDay('2027-01-04')).toBe('2027-01-05')
  expect(nextOpenDay('2027-01-21')).toBe('2027-01-23')
  expect(nextOpenDay('2027-02-08')).toBe('2027-02-08')
  expect(nextOpenDay('2027-01-05')).toBe('2027-01-05')
  const sunday = render('2027-01-03T04:00:00Z', false, 'pudding', '2027-01-04')
  expect(sunday).toContain('2027-01-05 起可兌換')
  expect(sunday).not.toContain('明天起可兌換')
  const closedDay = render('2027-01-04T04:00:00Z', false, 'pudding', '2027-01-04')
  expect(closedDay).not.toContain('現在可兌換')
  expect(closedDay).not.toContain('領獎核銷')
})
it('tells blessing winners when the raffle is drawn', () => {
  expect(render('2027-01-02', false, 'blessing')).toContain('2027/2/20（六）19:30 起回到活動頁開獎')
})
it('shows neutral pickup guidance for mystery prize winners', () => {
  expect(render('2027-01-02', false, 'mystery')).toContain('款式依現場供應為準')
})
