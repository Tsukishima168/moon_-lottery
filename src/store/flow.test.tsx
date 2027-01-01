// @vitest-environment happy-dom
// 活動頁與店員頁的實際操作：舊 iPhone、斷線重試、換人換日、店員頁過夜。後端用假的 fetch 模擬。
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Body = Record<string, string>
const json = (body: object, status = 200) => new Response(JSON.stringify(body), { status })
let root: Root | undefined
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const wait = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms))
const page = () => document.body.textContent ?? ''
const button = (label: string) => {
  const found = [...document.querySelectorAll('button')].find((b) => b.textContent!.includes(label) || b.getAttribute('aria-label') === label)
  if (!found) throw new Error(`沒有「${label}」按鈕：${page()}`)
  return found
}
const press = async (label: string) => { await act(async () => button(label).click()); await wait() }
const fill = (name: string, value: string) => { (document.querySelector(`[name="${name}"]`) as HTMLInputElement).value = value }

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-25T14:00:00+08:00'))
  sessionStorage.clear()
  window.scrollTo = () => {}
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/** 模擬資料庫：同編號同手機回原結果；同編號不同手機＝23505，後端回 503。 */
function drawServer() {
  const plays: { id: string; phone: string; day: string }[] = []
  const state = { plays, ids: [] as string[], lose: false, down: false, status: 'open' }
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith('/event')) return json({ ok: true, status: state.status, starts_on: '2026-12-25', ends_on: '2027-02-16', prizes: [] })
    if (!url.endsWith('/draw')) return json({ ok: false, error: 'not_found' })
    const body = JSON.parse(String(init.body)) as Body
    const phone = body.phone.replace(/\D/g, '')
    const day = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10)
    state.ids.push(body.request_id)
    let play = plays.find((p) => p.id === body.request_id)
    if (play && play.phone !== phone) return json({ ok: false, error: 'server_error' }, 503)
    if (body.recover && !play) { if (state.down) throw new TypeError('Load failed'); return json({ ok: false, error: 'no_draw' }) }
    if (!play) {
      if (state.down) throw new TypeError('Load failed')
      if (state.status !== 'open') return json({ ok: false, error: 'store_closed' })
      if (plays.some((p) => p.phone === phone && p.day === day)) return json({ ok: false, error: 'already_played' })
      plays.push(play = { id: body.request_id, phone, day })
    }
    if (state.lose) throw new TypeError('Load failed')
    return json({ ok: true, play_id: 'play-' + phone + '-' + play.day, prize_id: 'blessing', prize_label: 'Kiwimu 祝福', raffle_tickets: 1, redeem_from: null, expires_on: null, redeemed: false })
  }))
  return state
}
async function openStore() {
  await act(async () => root?.unmount())
  vi.resetModules()
  ;(window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL('https://gacha.kiwimu.com/store')
  document.body.innerHTML = '<main id="store"></main>'
  await act(async () => { await import('./main') })
  await wait()
}
async function drawAs(phone: string, submit = '轉扭蛋') {
  await press('我參加過')
  fill('phone', phone)
  await press('下一步')
  fill('code', '5221')
  await press(submit)
}

describe('舊 iPhone（沒有 AbortSignal.timeout、crypto.randomUUID、requestSubmit）', () => {
  it('活動頁打得開', async () => {
    vi.stubGlobal('AbortSignal', class {})
    drawServer()
    await openStore()
    expect(page()).toContain('我參加過')
  })
  it('抽獎編號仍是合格的 UUID v4', async () => {
    vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) })
    const server = drawServer()
    await openStore()
    await drawAs('0912345678')
    expect(server.ids).toHaveLength(1)
    expect(server.ids[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  })
  it('金色旋鈕按了會抽', async () => {
    // happy-dom 按下送出鈕時，內部也走 requestSubmit(按鈕)；只擋頁面自己呼叫的無參數寫法。
    const native = HTMLFormElement.prototype.requestSubmit
    vi.spyOn(HTMLFormElement.prototype, 'requestSubmit').mockImplementation(function (this: HTMLFormElement, by) {
      if (!by) throw new TypeError('requestSubmit is not a function')
      native.call(this, by)
    })
    const server = drawServer()
    await openStore()
    await drawAs('0912345678', '轉動金色旋鈕')
    expect(server.plays).toHaveLength(1)
  })
  it('只收到標頭、內容卡住時 20 秒會放棄；正常完成會清掉計時器', async () => {
    const { api } = await import('./api')
    const idle = vi.getTimerCount()
    vi.stubGlobal('fetch', async (_: string, { signal }: RequestInit) => ({
      ok: true, json: () => new Promise((_ok, no) => signal!.addEventListener('abort', () => no(new Error('aborted')))),
    }))
    const slow = api('event').catch((err) => err.code)
    await wait(19_000)
    expect(await Promise.race([slow, 'waiting'])).toBe('waiting')
    await wait(1_000)
    expect(await Promise.race([slow, 'waiting'])).toBe('network')
    vi.stubGlobal('fetch', async () => json({ ok: true }))
    await api('event')
    expect(vi.getTimerCount()).toBe(idle)
  })
})

it('活動資料還沒回來時，標題與主圖已經在版面上', async () => {
  vi.stubGlobal('fetch', () => new Promise(() => {}))
  await openStore()
  expect(document.querySelector('.campaign .machine img')).not.toBeNull()
})

describe('抽成但回應遺失', () => {
  it('換一支電話能正常抽；原本的人（寫法不同也算）仍拿回自己的結果', async () => {
    const server = drawServer()
    await openStore()
    server.lose = true
    await drawAs('0912345678')
    expect(page()).toContain('連線暫時失敗')
    server.lose = false
    await openStore()
    expect(page()).toContain('上次抽獎尚未確認')
    await drawAs('0922000000')
    expect(location.hash).toBe('#play-0922000000-2026-12-25')
    await openStore()
    await drawAs('0912-345 678')
    expect(location.hash).toBe('#play-0912345678-2026-12-25')
    expect(server.plays).toHaveLength(2)
    expect(server.ids[2]).toBe(server.ids[0])
    await openStore()
    expect(page()).not.toContain('上次抽獎尚未確認')
  })
  const tomorrow = () => vi.setSystemTime(new Date('2026-12-26T14:00:00+08:00'))
  const enter = async (phone: string) => { await press('我參加過'); fill('phone', phone); await press('下一步') }
  const turn = async () => { fill('code', '5221'); await press('轉扭蛋') }

  it('隔天先看昨天抽中的，看完再抽今天的，各一次', async () => {
    const server = drawServer()
    await openStore()
    server.lose = true
    await drawAs('0912345678')
    server.lose = false
    tomorrow()
    await openStore()
    await enter('0912-345-678')
    expect(page()).toContain('12/25 抽中的結果')
    expect(page()).toContain('Kiwimu 祝福')
    expect(server.plays).toHaveLength(1)
    await press('繼續抽今天的')
    await press('下一步')
    await turn()
    expect(location.hash).toBe('#play-0912345678-2026-12-26')
    expect(server.plays.map((p) => p.day)).toEqual(['2026-12-25', '2026-12-26'])
    await openStore()
    expect(page()).not.toContain('上次抽獎尚未確認')
  })
  it('隔天查無結果：清掉舊編號，用新編號抽今天的，只抽一次', async () => {
    const server = drawServer()
    await openStore()
    server.down = true
    await drawAs('0912345678')
    server.down = false
    tomorrow()
    await openStore()
    await enter('0912345678')
    expect(page()).not.toContain('抽中的結果')
    await turn()
    expect(location.hash).toBe('#play-0912345678-2026-12-26')
    expect(server.plays).toHaveLength(1)
    expect(server.plays[0].id).not.toBe(server.ids[0])
    await openStore()
    expect(page()).not.toContain('上次抽獎尚未確認')
  })
  it('停在驗證碼那一步過夜，直接送出也先看昨天的', async () => {
    const server = drawServer()
    await openStore()
    server.lose = true
    await drawAs('0912345678')
    server.lose = false
    tomorrow()
    await turn()
    expect(page()).toContain('12/25 抽中的結果')
    await press('繼續抽今天的')
    await turn()
    expect(server.plays.map((p) => p.day)).toEqual(['2026-12-25', '2026-12-26'])
  })
  it('連續斷線：隔天取回又斷、今天的抽獎也斷，都能拿回，不多抽', async () => {
    const server = drawServer()
    await openStore()
    server.lose = true
    await drawAs('0912345678')
    tomorrow()
    await openStore()
    await enter('0912345678')
    expect(page()).toContain('連線暫時失敗')
    expect(page()).not.toContain('今日驗證碼')
    server.lose = false
    await press('下一步')
    expect(page()).toContain('12/25 抽中的結果')
    // 還沒按繼續就重新整理，昨天的結果仍看得到
    await openStore()
    await enter('0912345678')
    expect(page()).toContain('12/25 抽中的結果')
    await press('繼續抽今天的')
    await press('下一步')
    server.lose = true
    await turn()
    await turn()
    server.lose = false
    await turn()
    expect(location.hash).toBe('#play-0912345678-2026-12-26')
    expect(server.plays.map((p) => p.day)).toEqual(['2026-12-25', '2026-12-26'])
  })
  it('隔天換另一支手機不會看到別人的結果，也不影響原本的人', async () => {
    const server = drawServer()
    await openStore()
    server.lose = true
    await drawAs('0912345678')
    server.lose = false
    tomorrow()
    await openStore()
    await drawAs('0922000000')
    expect(location.hash).toBe('#play-0922000000-2026-12-26')
    await openStore()
    await enter('0912345678')
    expect(page()).toContain('12/25 抽中的結果')
  })
  it('打烊後只要手機就能取回，不出現驗證碼', async () => {
    const server = drawServer()
    await openStore()
    server.lose = true
    await drawAs('0912345678')
    Object.assign(server, { lose: false, status: 'closed' })
    await openStore()
    await press('查看上次的抽獎結果')
    expect(page()).toContain('不會再抽一次')
    fill('phone', '0922000000')
    await press('查看結果')
    expect(page()).toContain('沒有等待確認的抽獎')
    fill('phone', '0912345678')
    await press('查看結果')
    expect(document.querySelector('[name="code"]')).toBeNull()
    expect(location.hash).toBe('#play-0912345678-2026-12-25')
    expect(server.plays).toHaveLength(1)
  })
  it('打烊後查無結果會說明，營業後同編號只抽一次', async () => {
    const server = drawServer()
    await openStore()
    server.down = true
    await drawAs('0912345678')
    Object.assign(server, { down: false, status: 'closed' })
    await openStore()
    await press('查看上次的抽獎結果')
    fill('phone', '0912345678')
    await press('查看結果')
    expect(page()).toContain('沒有找到結果')
    expect(server.plays).toHaveLength(0)
    server.status = 'open'
    await openStore()
    await drawAs('0912345678')
    expect(server.plays).toHaveLength(1)
  })
  it('一般抽獎的驗證碼仍是必填', async () => {
    drawServer()
    await openStore()
    await enter('0912345678')
    expect((document.querySelector('[name="code"]') as HTMLInputElement).required).toBe(true)
  })
  it('回訪加碼未登入護照時，可原頁開 SSO 並帶回跳網址，完成後即時更新登入狀態', async () => {
    drawServer()
    const opened: string[] = []
    const fakePopup = { closed: false, close: vi.fn(), focus: vi.fn() }
    vi.spyOn(window, 'open').mockImplementation((url) => {
      opened.push(String(url))
      return fakePopup as unknown as Window
    })
    await openStore()
    await enter('0912345678')
    await press('登入月島護照（登入後自動回到此頁）')
    expect(opened).toHaveLength(1)
    const loginUrl = new URL(opened[0])
    expect(loginUrl.origin).toBe('https://passport.kiwimu.com')
    expect(loginUrl.searchParams.get('redirect_to')).toBe('https://gacha.kiwimu.com/store')
    expect(loginUrl.searchParams.get('mode')).toBe('sso')
    expect(loginUrl.searchParams.get('intent')).toBe('store_return_bonus')
    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', {
        origin: 'https://passport.kiwimu.com',
        data: { type: 'kiwimu:sso:complete', status: 'success' },
      }))
    })
    expect(page()).toContain('已登入月島護照，可直接勾選回訪加碼')
    expect(fakePopup.close).toHaveBeenCalledOnce()
  })
})

describe('第一步檢查手機格式', () => {
  it.each(['12', '0812345678', '091234567', '09123456789'])('「%s」留在第一步並說清楚', async (bad) => {
    drawServer()
    await openStore()
    await press('我參加過')
    fill('phone', bad)
    await press('下一步')
    expect(page()).not.toContain('輸入今日驗證碼')
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('手機號碼要 09 開頭、共 10 碼，例如 0912 345 678。')
  })
  it.each(['0912 345 678', '0912-345-678', '+886 912 345 678', '０９１２３４５６７８'])('伺服器收的寫法「%s」可以繼續', async (good) => {
    drawServer()
    await openStore()
    await press('我參加過')
    fill('phone', good)
    await press('下一步')
    expect(page()).toContain('輸入今日驗證碼')
  })
})

describe('店員頁過夜', () => {
  const server = { day: '2026-12-25', mode: 'ok' as 'ok' | 'offline' | 'expired', calls: 0, plays: 3 }
  async function openStaff() {
    Object.assign(server, { day: '2026-12-25', mode: 'ok', calls: 0 })
    vi.stubGlobal('fetch', async (url: string) => {
      if (!url.endsWith('/staff-today')) return json({ ok: true })
      server.calls++
      if (server.mode === 'offline') throw new TypeError('Load failed')
      if (server.mode === 'expired') return json({ ok: false, error: 'staff_required' }, 401)
      return json({ ok: true, date: server.day, code: server.day === '2026-12-25' ? '5221' : '6221', phase: 'open', plays: server.plays, remaining: { basque: 1, crepe: 2, mystery: 3 }, drawn: {}, redeemed: {} })
    })
    document.body.innerHTML = '<main></main>'
    const { Staff } = await import('./Staff')
    root = createRoot(document.querySelector('main')!)
    await act(async () => root!.render(<Staff />))
    await wait()
    expect(page()).toContain('5221')
  }
  const front = () => act(async () => {
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('pageshow'))
    window.dispatchEvent(new Event('focus'))
    await vi.advanceTimersByTimeAsync(0)
  })
  const nextDay = () => { server.day = '2026-12-26'; vi.setSystemTime(new Date('2026-12-26T12:50:00+08:00')) }

  it('一天抽滿 40 次才提醒核對', async () => {
    server.plays = 39
    await openStaff()
    expect(page()).not.toContain('抽獎次數偏多')
    await act(async () => root!.unmount())
    server.plays = 40
    await openStaff()
    expect(page()).toContain('抽獎次數偏多')
    server.plays = 3
  })

  it('回到前景就換成今天的碼，只抓一次，填到一半的表單還在', async () => {
    await openStaff()
    await press('客人的兌換頁不見了')
    fill('phone', '0912345678')
    nextDay()
    await front()
    expect(page()).toContain('6221')
    expect(page()).not.toContain('5221')
    expect(server.calls).toBe(2)
    expect((document.querySelector('[name="phone"]') as HTMLInputElement).value).toBe('0912345678')
  })
  it('畫面一直亮著，過午夜也會自己換', async () => {
    await openStaff()
    vi.setSystemTime(new Date('2026-12-25T23:59:50+08:00'))
    server.day = '2026-12-26'
    await wait(30_000)
    expect(page()).toContain('6221')
    await wait(300_000)
    expect(server.calls).toBe(2)
  })
  it('斷線時不顯示昨天的碼，說明原因，可重試且保留表單', async () => {
    await openStaff()
    await press('客人的兌換頁不見了')
    fill('phone', '0912345678')
    nextDay()
    server.mode = 'offline'
    await front()
    expect(page()).not.toContain('5221')
    expect(page()).toContain('還沒拿到今天的驗證碼')
    server.mode = 'ok'
    await press('再試一次')
    expect(page()).toContain('6221')
    expect((document.querySelector('[name="phone"]') as HTMLInputElement).value).toBe('0912345678')
  })
  it('登入過期時回到登入畫面並說明', async () => {
    await openStaff()
    nextDay()
    server.mode = 'expired'
    await front()
    expect(page()).not.toContain('5221')
    expect(page()).toContain('登入已過期')
  })
})

describe('第一次參加生日快速選擇器', () => {
  function setField(selector: string, value: string) {
    const el = document.querySelector(selector) as HTMLInputElement | HTMLSelectElement
    const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!
    setter.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
  }

  it('可用 ±10 年快速切換（預設基準 1995）、支援全形數字並組出正確 YYYY-MM-DD', async () => {
    let submitted: Record<string, unknown> | undefined
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/event')) return json({ ok: true, status: 'open', starts_on: '2026-12-25', ends_on: '2027-02-16', prizes: [] })
      if (url.endsWith('/draw')) {
        submitted = JSON.parse(String(init?.body))
        return json({ ok: true, play_id: 'play-bday', prize_id: 'blessing', prize_label: 'Kiwimu 祝福', raffle_tickets: 1, redeem_from: null, expires_on: null, redeemed: false })
      }
      return json({ ok: false, error: 'not_found' })
    }))
    await openStore()
    await press('第一次參加')
    // 基準 1995 按一次 -10 年 -> 1985，再按 +10 年 -> 1995
    await press('-10 年')
    expect((document.querySelector('[name="birthday_year"]') as HTMLInputElement).value).toBe('1985')
    await press('+10 年')
    expect((document.querySelector('[name="birthday_year"]') as HTMLInputElement).value).toBe('1995')
    // 全形數字自動轉半形並於 2 月自動限制日數（非閏年 28 天）
    await act(async () => {
      setField('[name="birthday_year"]', '１９９５')
      setField('[name="birthday_month"]', '01')
      setField('[name="birthday_day"]', '31')
      setField('[name="birthday_month"]', '02')
    })
    // 超過當月天數的日期清空重選，不默默改成別天
    expect((document.querySelector('[name="birthday_day"]') as HTMLSelectElement).value).toBe('')
    await act(async () => setField('[name="birthday_day"]', '28'))
    await act(async () => {
      setField('[name="phone"]', '0912345678')
      setField('[name="name"]', '王小明')
      const consent = document.querySelector('[name="consent"]') as HTMLInputElement
      consent.checked = true
      consent.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await press('下一步')
    expect(page()).toContain('輸入今日驗證碼')
    fill('code', '5221')
    await press('轉扭蛋')
    expect((submitted?.profile as { birthday?: string })?.birthday).toBe('1995-02-28')
  })

  it.each([
    ['年份退一格', '199'],
    ['年份超出範圍', '1895'],
  ])('%s時保留已選的月、日與已打的年份', async (_name, year) => {
    drawServer()
    await openStore()
    await press('第一次參加')
    const value = (name: string) => (document.querySelector(`[name="birthday_${name}"]`) as HTMLInputElement).value
    await act(async () => setField('[name="birthday_year"]', '1995'))
    await act(async () => setField('[name="birthday_month"]', '05'))
    await act(async () => setField('[name="birthday_day"]', '20'))
    await act(async () => setField('[name="birthday_year"]', year))
    expect([value('year'), value('month'), value('day')]).toEqual([year, '05', '20'])
    expect(page().includes('之間的西元年')).toBe(year.length === 4)
    // 不合法時父層拿到空值：未成年同意框不出現；改回正確年份即恢復
    expect(page()).not.toContain('法定代理人同意。')
    await act(async () => setField('[name="birthday_year"]', '2015'))
    expect([value('month'), value('day')]).toEqual(['05', '20'])
    expect(page()).toContain('我已取得法定代理人同意')
  })

  it('未滿 18 歲生日會立即出現法定代理人同意核取框', async () => {
    drawServer()
    await openStore()
    await press('第一次參加')
    await act(async () => {
      setField('[name="birthday_year"]', '2015')
      setField('[name="birthday_month"]', '05')
      setField('[name="birthday_day"]', '10')
    })
    expect(page()).toContain('我已取得法定代理人同意')
  })
})
