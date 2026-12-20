import { afterEach, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { Voucher } from './Voucher'

afterEach(() => { vi.useRealTimers() })
function render(day: string, redeemed = false, prize = 'pudding') {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(day))
  return renderToStaticMarkup(<Voucher id="fixture" initial={{
    play_id: 'fixture', prize_id: prize, prize_label: '測試', raffle_tickets: 1,
    redeem_from: '2027-01-01', expires_on: '2027-01-30', redeemed,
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
