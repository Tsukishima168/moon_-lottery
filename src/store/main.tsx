import { getAuthClient, signInWithGoogle } from '../lib/auth'
import { PASSPORT_AUTH_COMPLETE_EVENT } from '../lib/authStorage'
import { Fragment, useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowRight, Moon, RotateCw } from 'lucide-react'
import {
  api,
  claimRequest,
  hasPending,
  pendingRequest,
  HOURS,
  instructions,
  StoreError,
  ticketUrl,
  today,
  type Campaign,
  type Ticket,
} from './api'
import { normalizePhone } from '../../api/_lib/store-phone'
import { BirthdayPicker } from './BirthdayPicker'
import { PrizeArt, prizeImage } from './PrizeArt'
import { Machine } from './Machine'
import { Staff } from './Staff'
import { Voucher } from './Voucher'
import { syncAttributionFromUrl } from '../lib/attribution'
import rules from './rules.json'
import './store.css'

const route = location.pathname.replace(/\/$/, '')
const lastKey = 'tsuki.draw.last'

// 店內 QR 掃進來先到這頁：把來源記到五站共用的 kw_attr，之後去菜單或商城下單才認得出是哪張 QR。
// 兌換頁與店員頁不記。只存行銷來源，不含客人資料；失敗時函式會自己略過，不影響抽獎。
if (route === '/store' || route === '/store/rules') syncAttributionFromUrl()

// 電話、日期＋星期、時間不在中間折行（只在渲染層處理，rules.json 文字不動）。
const NOWRAP = /\d{2,4}-\d{3}-\d{4}|(?:\d{4}\/)?\d{1,2}\/\d{1,2}(?:（.）)?(?:\s?\d{1,2}:\d{2}(?:–\d{1,2}:\d{2})?)?/g
const nowrap = (text: string): ReactNode[] => {
  const parts: ReactNode[] = []
  let last = 0
  for (const m of text.matchAll(NOWRAP)) {
    if (m.index > last) parts.push(text.slice(last, m.index))
    parts.push(
      <span className="nw" key={m.index}>
        {m[0]}
      </span>,
    )
    last = m.index + m[0].length
  }
  parts.push(text.slice(last))
  return parts.map((part, i) => <Fragment key={i}>{part}</Fragment>)
}

// 扭蛋漏斗（GA4）：只送步驟、獎項種類與錯誤代碼，不送姓名、手機、生日或兌換碼。
// 必須在網址換成兌換碼、停用 GA 之前送出。未載入 GA 的頁面（兌換、店員）不會送。
function trackStore(event: string, params: Record<string, string> = {}) {
  const { gtag } = window as { gtag?: (...args: unknown[]) => void }
  gtag?.('event', event, { site_id: 'gacha_store', ...params, transport_type: 'beacon' })
}

function Privacy() {
  return (
    <details>
      <summary>個人資料告知事項</summary>
      <ol>
        {rules.privacy.map((text) => (
          <li key={text}>{nowrap(text)}</li>
        ))}
      </ol>
    </details>
  )
}

// 「標題：說明」拆成兩層，文字本身仍以 rules.json 為準。
const split = (text: string) => {
  const at = text.indexOf('：')
  return at < 0 ? ['', text] : [text.slice(0, at), text.slice(at + 1)]
}

// 共用活動公告，實際抽獎資格仍依伺服器當下的活動狀態。
const closedDays = '每週一（2/8 除外）、1/21、1/22'
const extraHours = '2/8 13:00–18:00'
const shortDate = (day: string) => day.split('-').slice(1).map(Number).join('/')

const longDate = (day: string) => {
  const [y, m, d] = day.split('-').map(Number)
  return `${y}/${m}/${d}（${'日一二三四五六'[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]}）`
}

function Facts({ items }: { items: string[][] }) {
  return (
    <dl className="facts">
      {items.map(([title, text]) => (
        <div key={title}>
          <dt>{title}</dt>
          <dd>{nowrap(text)}</dd>
        </div>
      ))}
    </dl>
  )
}

function Rules({ campaign }: { campaign: Campaign }) {
  return (
    <div className="rules">
      <h1>活動玩法</h1>
      <p className="lead">當天有消費或取貨，就能抽一次。不限金額，每人每天基本一抽。LINE@ 好友驗證後，下一營業日回訪可再抽一次。</p>
      <Facts
        items={[
          ['活動期間', `${longDate(campaign.starts_on)}至 ${longDate(campaign.ends_on)}`],
          ['營業時間', HOURS.replaceAll('、', '\n')],
          ['店休', closedDays],
          ['特別營業', extraHours],
        ]}
      />
      <small>其餘特別店休或營業異動以門市與 Instagram 公告為準。</small>

      <h2>怎麼玩</h2>
      <ol className="steps">
        {rules.steps.map(split).map(([title, text]) => (
          <li key={title}>
            <b>{title}</b>
            <span>{nowrap(text)}</span>
          </li>
        ))}
      </ol>

      <h2>獎項與機率</h2>
      {campaign.prizes.map((p) => (
        <div className="row prize-row" key={p.id}>
          <PrizeArt id={p.id} />
          <span>
            <strong>{p.label}</strong>
            <small>{p.hidden ? '抽中揭曉 · 當場領，缺貨時 30 天內領' : instructions[p.id]}</small>
            {p.limit && (
              <small>
                {(p.limit.per === 'week' ? '每週' : '每天') + '限量 ' + p.limit.max + ' 個'}
              </small>
            )}
          </span>
          <b>{p.percent}%</b>
        </div>
      ))}
      <p className="note">
        巴斯克、經典十勝低糖千層或神秘隱藏獎項達到數量上限後，再抽中會改為經典烤布丁。「每週」從週一算到週日。
      </p>

      <section className="final" aria-labelledby="final-title">
        <h2 id="final-title">期末抽獎</h2>
        <p className="final-date">
          {nowrap('2027/2/20（六）19:30')}
          <span>起開放，到活動頁自己開獎</span>
        </p>
        <p>
          摸彩券會自動登記，活動期間一直累積。時間到了，回到活動頁輸入手機和生日，轉一次扭蛋，就知道有沒有中獎。
        </p>
        <Facts items={rules.finalDraw.map(split)} />
      </section>

      <h2>額外好禮</h2>
      <Facts items={rules.extra.map(split)} />

      <details>
        <summary>活動須知</summary>
        <ol>
          {rules.notes.map((text) => (
            <li key={text}>{nowrap(text)}</li>
          ))}
        </ol>
      </details>
      <Privacy />
      <a className="primary" href="/store">
        回活動頁
      </a>
    </div>
  )
}

function DrawProgress({ step }: { step: 0 | 1 | 2 }) {
  return (
    <ol className="draw-progress" aria-label="參加進度">
      {['填寫資料', '到店驗證', '查看結果'].map((label, index) => (
        <li key={label} aria-current={index === step ? 'step' : undefined}>
          {label}
        </li>
      ))}
    </ol>
  )
}

// recover：目前不能抽獎，只用原手機號碼取回上次的結果，不需要驗證碼。
function Draw({ first, recover, back }: { first: boolean; recover: boolean; back: () => void }) {
  const [birthday, setBirthday] = useState('')
  const [birthdayError, setBirthdayError] = useState('')
  const [staff, setStaff] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [phoneError, setPhoneError] = useState('')
  const submitRef = useRef<HTMLButtonElement>(null)
  const [won, setWon] = useState<Ticket>()
  const [revealed, setRevealed] = useState(false)
  const [passportLoggedIn, setPassportLoggedIn] = useState(false)
  useEffect(() => {
    if (first) return
    let alive = true
    if (typeof document !== 'undefined' && /-auth-token(?:\.\d+)?=/.test(document.cookie)) {
      void getAuthClient()?.auth.getSession()
        .then((res) => { if (alive && res.data.session?.access_token) setPassportLoggedIn(true) })
        .catch(() => {})
    }
    const onAuthComplete = (event: Event) => {
      const detail = (event as CustomEvent<{ status?: string }>).detail
      if (alive && detail?.status === 'success') setPassportLoggedIn(true)
    }
    window.addEventListener(PASSPORT_AUTH_COMPLETE_EVENT, onAuthComplete)
    return () => {
      alive = false
      window.removeEventListener(PASSPORT_AUTH_COMPLETE_EVENT, onAuthComplete)
    }
  }, [first])
  // 前幾天抽成但斷線的結果：先給客人看，看完才抽今天的。
  const [earlier, setEarlier] = useState<{ day: string; ticket: Ticket; settle: () => void }>()
  const heading = useRef<HTMLHeadingElement>(null)
  const earlierHeading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    ;(earlierHeading.current ?? heading.current)?.focus({ preventScroll: true })
    window.scrollTo(0, 0)
  }, [staff, won, revealed, earlier])
  const finish = useCallback(() => setRevealed(true), [])
  const date = today()
  const minor = birthday > String(Number(date.slice(0, 4)) - 18) + date.slice(4)
  function reveal(result: Ticket, settle: () => void, originalRequest?: string) {
    if (originalRequest) { try { sessionStorage.setItem('tsuki.prize.claim.' + result.play_id, originalRequest) } catch { /* storage unavailable */ } }
    trackStore('store_draw_complete', {
      player_type: first ? 'first' : 'return',
      prize_id: result.prize_id,
    })
    try {
      sessionStorage.setItem(lastKey, result.play_id)
      settle()
    } catch {
      location.replace(ticketUrl(result.play_id))
      return
    }
    // 網址接下來會帶兌換碼：先停用這一頁的 GA，避免自動瀏覽事件把它送出去。
    Object.assign(window, { 'ga-disable-G-DM6F27KL8B': true })
    history.replaceState(null, '', ticketUrl(result.play_id))
    setWon(result)
    window.scrollTo(0, 0)
  }
  /**
   * 先處理這支手機還沒確認的抽獎。回傳 true＝停在這裡（有結果要看，或還不能確定）。
   * 前幾天的編號只取回、不抽；伺服器確定沒有那次抽獎，才清掉並往下走。
   */
  async function showUnconfirmed(phone: string): Promise<boolean> {
    try {
      for (;;) {
        const pending = pendingRequest(phone)
        if (!pending) {
          if (recover) setError('這支手機在這個分頁沒有等待確認的抽獎，請確認是不是抽獎時填的號碼。')
          return recover
        }
        // 營業中，今天的編號照一般抽獎送出，伺服器會回原本的結果。
        if (pending.isToday && !recover) return false
        try {
          const result = await api<Ticket>('draw', { recover: true, request_id: pending.id, phone })
          if (pending.isToday) reveal(result, pending.settle, pending.id)
          else {
            try { sessionStorage.setItem('tsuki.prize.claim.' + result.play_id, pending.id) } catch { /* storage unavailable */ }
            setEarlier({ day: pending.day, ticket: result, settle: pending.settle })
          }
          return true
        } catch (err) {
          if (!(err instanceof StoreError) || err.code !== 'no_draw' || pending.isToday) throw err
          pending.settle()
        }
      }
    } catch (err) {
      setError(err instanceof StoreError ? err.message : '請允許瀏覽器暫存後再試。')
      return true
    }
  }
  function leaveEarlier() {
    if (!earlier) return
    try {
      sessionStorage.setItem(lastKey, earlier.ticket.play_id)
      earlier.settle()
    } catch {
      /* 清不掉時，下次會再顯示同一個結果，不影響抽獎次數 */
    }
    setEarlier(undefined)
    if (recover && !hasPending()) back()
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setError('')
    const form = event.currentTarget
    const fields = new FormData(form)
    const phone = form.elements.namedItem('phone') as HTMLInputElement
    if (!normalizePhone(phone.value)) {
      setPhoneError(new StoreError('bad_phone').message)
      phone.focus()
      return
    }
    if (first && !staff && (!/^\d{4}-\d{2}-\d{2}$/.test(birthday) || birthday < '1900-01-01' || birthday > date)) {
      setBirthdayError('請填寫有效的出生年月日。')
      return
    }
    if (staff) (form.elements.namedItem('code') as HTMLInputElement).value = ''
    setBusy(true)
    if (await showUnconfirmed(phone.value)) return setBusy(false)
    if (!staff) {
      setBusy(false)
      setStaff(true)
      trackStore('store_draw_verify', { player_type: first ? 'first' : 'return' })
      return
    }
    let request: ReturnType<typeof claimRequest> | undefined
    try {
      // 保留未確認的請求編號。輸錯手機後仍能以原號碼重試。
      request = claimRequest(String(fields.get('phone')))
      const autoBonus = fields.has('auto_bonus')
      const session = await getAuthClient()?.auth.getSession()
      const token = session?.data.session?.access_token
      if (autoBonus && !token) throw new StoreError('auth_required')
      const result = await api<Ticket>('draw', {
        request_id: request.id,
        phone: fields.get('phone'),
        code: fields.get('code'),
        auto_bonus: autoBonus,
        bonus_code: fields.get('bonus_code') || undefined,
        profile: first
          ? {
              name: fields.get('name'),
              birthday,
              consent: fields.has('consent'),
              marketing: fields.has('marketing'),
              guardian: fields.has('guardian'),
            }
          : undefined,
      }, token)
      reveal(result, request.settle, request.id)
    } catch (err) {
      setBusy(false)
      trackStore('store_draw_error', { error_code: err instanceof StoreError ? err.code : 'storage' })
      // 全新的請求被明確拒絕＝沒抽成，不用留編號；接續斷線的請求則一律保留。
      if (request?.fresh && err instanceof StoreError && err.rejected)
        request.settle()
      setError(
        err instanceof StoreError ? err.message : '請允許瀏覽器暫存後再試。',
      )
      if (
        err instanceof StoreError &&
        [
          'profile_required',
          'bad_profile',
          'bad_phone',
          'guardian_required',
        ].includes(err.code)
      )
        setStaff(false)
    }
  }
  if (won && revealed)
    return (
      <>
        <DrawProgress step={2} />
        <Voucher id={won.play_id} initial={won} />

      </>
    )
  if (won)
    return (
      <>
        <Machine onFinish={finish} prize={prizeImage(won.prize_id)} />
        <button onClick={finish}>直接看結果</button>
      </>
    )
  return (
    <>
    {earlier && (
      <>
        <h1 ref={earlierHeading} tabIndex={-1}>{shortDate(earlier.day)} 抽中的結果</h1>
        <p>上次抽完斷線，這是當時抽中的獎。{earlier.ticket.redeem_from ? '離開前請先複製兌換連結保存。' : ''}</p>
        <Voucher id={earlier.ticket.play_id} initial={earlier.ticket} />
        <button className="primary" onClick={leaveEarlier}>
          {recover ? '看完了' : '看完了，繼續抽今天的'} <ArrowRight />
        </button>
      </>
    )}
    <form onSubmit={submit} autoComplete="off" hidden={Boolean(earlier)}>
      {!recover && <DrawProgress step={staff ? 1 : 0} />}
      <h1 ref={heading} tabIndex={-1}>{recover ? '取回抽獎結果' : staff ? '輸入今日驗證碼' : first ? '第一次參加' : '歡迎回來'}</h1>
      {recover && <p>輸入抽獎時填的手機號碼。這裡只是取回上次的結果，不會再抽一次，也不用驗證碼。</p>}
      <div hidden={staff}>
        <label>
          手機號碼
          <input
            name="phone"
            type="tel"
            autoComplete="tel"
            placeholder="0912 345 678"
            required
            maxLength={24}
            aria-invalid={phoneError ? true : undefined}
            aria-describedby={phoneError ? 'phone-error' : undefined}
            onChange={() => setPhoneError('')}
          />
        </label>
        {phoneError && <p role="alert" id="phone-error">{phoneError}</p>}
        {first && (
          <>
            <label>
              姓名
              <input name="name" required maxLength={50} />
            </label>
            <BirthdayPicker
              value={birthday}
              onChange={(next) => {
                setBirthday(next)
                setBirthdayError('')
              }}
              maxDate={date}
              required
              error={birthdayError}
            />
            <Privacy />
            <label>
              <input type="checkbox" name="consent" required />
              我已閱讀《個人資料告知事項》，同意月島甜點使用我的姓名、手機、生日與參加紀錄，辦理本次扭蛋、期末抽獎、生日禮與兌獎。
            </label>
            <label>
              <input type="checkbox" name="marketing" />
              （可不勾）我願意收到月島的新品、生日優惠與活動通知，並同意月島把我在月島各網站的訂單、測驗和瀏覽紀錄整合，用來了解我的喜好。可以隨時取消。
            </label>
            {minor && (
              <label>
                <input name="guardian" type="checkbox" required />
                我已取得法定代理人同意。
              </label>
            )}
            <a
              href="https://line.me/R/ti/p/@kiwimu"
              target="_blank"
              rel="noreferrer"
            >
              加入月島 LINE@（選填，隔日回訪加碼）
            </a>
            <p>先完成基本抽獎，再存入月島護照並驗證 LINE@ 好友，下一營業日自動取得回訪加碼資格。</p>
          </>
        )}
      </div>
      {staff && (
        <>
          <Machine
            busy={busy}
            onTurn={() => submitRef.current?.click()}
          />
          <p>跟店員拿今天的驗證碼，輸入後點金色旋鈕。已登入護照時，本次獎品會自動保存到會員帳號。</p>
          {!first && (
            <>
              <label><input type="checkbox" name="auto_bonus" />使用護照已發放的回訪加碼（先完成今日基本抽獎）</label>
              {passportLoggedIn ? (
                <p>已登入月島護照，可直接勾選回訪加碼。</p>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setError('')
                    void signInWithGoogle({
                      returnTo: window.location.href,
                      intent: 'store_return_bonus',
                      onComplete: () => {
                        setPassportLoggedIn(true)
                        setError('')
                      },
                      onError: (msg) => {
                        if (msg.message) setError(msg.message)
                      },
                    })
                  }}
                >
                  登入月島護照（登入後自動回到此頁）
                </button>
              )}
              <a href="https://passport.kiwimu.com/?screen=passport&tab=prizes">查看我的獎品與加碼資格</a>
              <details><summary>先前店員已發放的加碼碼</summary><label>8 碼加碼碼<input name="bonus_code" autoComplete="off" autoCapitalize="characters" maxLength={8} pattern="[0-9A-Fa-f]{8}" /></label></details>
            </>
          )}
          <label>
            今日驗證碼
            <input
              type="text"
              inputMode="numeric"
              pattern="[0-9]{4}"
              placeholder="4 位數字"
              autoComplete="off"
              name="code"
              required
              maxLength={4}
            />
          </label>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {/* 旋鈕也是按這顆；iOS 15 以下沒有 form.requestSubmit。 */}
      <button ref={submitRef} disabled={busy} className="primary">
        {busy ? '正在確認結果…' : recover ? '查看結果' : staff ? '轉扭蛋' : '下一步'}
        {staff ? <RotateCw /> : <ArrowRight />}
      </button>
      <button
        disabled={busy}
        type="button"
        onClick={() => {
          setError('')
          staff ? setStaff(false) : back()
        }}
      >
        上一步
      </button>
    </form>
    </>
  )
}

function Activity() {
  const [campaign, setCampaign] = useState<Campaign>()
  const [error, setError] = useState('')
  const [mode, setMode] = useState<'first' | 'return'>()
  useEffect(() => {
    api<Campaign>('event')
      .then(setCampaign)
      .catch((err) => setError(err.message))
  }, [])
  if (error)
    return (
      <>
        <p role="alert">{error}</p>
        <button onClick={() => location.reload()}>重新整理</button>
      </>
    )
  // 先放好標題與主圖的位置，活動資料回來時畫面才不會跳。
  if (!campaign && route !== '/store/rules')
    return (
      <section className="campaign">
        <Machine />
        <div className="intro">
          <h1>月島每日一抽</h1>
          <div className="dates">&nbsp;</div>
          <p role="status">讀取活動中…</p>
        </div>
      </section>
    )
  if (!campaign) return <p role="status">讀取活動中…</p>
  let last
  let pending = false
  try {
    last = sessionStorage.getItem(lastKey)
    pending = hasPending()
  } catch {
    /* submit handles blocked storage */
  }
  if (campaign.status === 'unavailable' && route === '/store/rules')
    return (
      <>
        <h1>來店扭蛋怎麼玩？</h1>
        <p>活動尚未開始。開放後，這裡會列出活動日期、獎項與機率。</p>
        <ol>
          {rules.steps.map((step) => (
            <li key={step}>{nowrap(step)}</li>
          ))}
        </ol>
        <h2>需要登入嗎？</h2>
        <p>不需要登入 Passport。是否加入 LINE 或同意行銷，都不影響一般抽獎資格。</p>
        <Privacy />
        <a className="primary" href="/store">回活動頁</a>
        <a href="https://map.kiwimu.com/menu?from=gacha_store">先看看甜點目錄</a>
      </>
    )
  if (campaign.status === 'unavailable')
    return (
      <section className="campaign">
        <Machine />
        <div className="intro">
          <h1>月島每日一抽</h1>
          <h2>活動尚未開始</h2>
          <p>活動開放後，這裡會公布日期、獎項和參加方式。</p>
          {last && <a href={ticketUrl(last)}>查看這次的抽獎結果</a>}
          <button onClick={() => location.reload()}>重新確認活動狀態</button>
        </div>
      </section>
    )
  if (route === '/store/rules') return <Rules campaign={campaign} />
  const start = (next: 'first' | 'return') => {
    trackStore('store_draw_start', { player_type: next })
    setMode(next)
  }
  if (mode)
    return <Draw first={mode === 'first'} recover={campaign.status !== 'open'} back={() => setMode(undefined)} />
  return (
    <>
      <section className="campaign">
        <Machine />
        <div className="intro">
          <h1>月島每日一抽</h1>
          <div className="dates">
            {campaign.starts_on.replaceAll('-', '/')} —{' '}
            {(campaign.starts_on.slice(0, 4) === campaign.ends_on.slice(0, 4)
              ? campaign.ends_on.slice(5)
              : campaign.ends_on).replaceAll('-', '/')}
          </div>
          {pending && (
            <p role="alert">
              {campaign.status === 'open'
                ? '上次抽獎尚未確認。請用原手機號碼繼續，先確認上次的結果。'
                : '上次抽獎尚未確認。現在不能抽獎，但可以用原手機號碼取回結果。'}
            </p>
          )}
          {campaign.status === 'open' ? (
            <>
              <p>
                當天消費或取貨，不限金額，每人每天基本一抽。LINE@ 好友驗證後，下一營業日回訪可再抽一次。
                <br />
                抽甜點、飲品優惠，還有機會帶走千層蛋糕。
              </p>
              <button className="primary" onClick={() => start('first')}>
                第一次參加（填姓名與生日） <ArrowRight />
              </button>
              <button onClick={() => start('return')}>
                我參加過（只輸手機）
              </button>
            </>
          ) : (
            <h2>
              {
                {
                  upcoming: `活動尚未開始，${shortDate(campaign.starts_on)} 開放`,
                  closed: '目前非營業時間',
                  ended: '本期抽獎已結束',
                }[campaign.status]
              }
            </h2>
          )}
          {/* 打烊前已抽成但斷線：仍可用原號碼取回結果，伺服器不會讓人重新抽。 */}
          {pending && campaign.status !== 'open' && (
            <button className="primary" onClick={() => start('return')}>
              查看上次的抽獎結果 <ArrowRight />
            </button>
          )}
          {campaign.status !== 'open' && campaign.status !== 'ended' && (
            <p>
              營業時間：
              {HOURS.split('、').map((line) => <span key={line} style={{ display: 'block' }}>{line}</span>)}
              店休　{closedDays}<br />
              特別營業　{extraHours}
            </p>
          )}
          {(campaign.status === 'upcoming' || campaign.status === 'closed') && (
            <button onClick={() => location.reload()}>重新確認活動狀態</button>
          )}
          {last && <a href={ticketUrl(last)}>查看這次的抽獎結果</a>}
          {import.meta.env.DEV && <Preview prizes={campaign.prizes} />}
        </div>
      </section>
    </>
  )
}
function Preview({ prizes }: { prizes: Campaign['prizes'] }) {
  const [selected, setSelected] = useState('pudding')
  const prize = prizes.find((p) => p.id === selected) ?? prizes[0]
  const dialog = useRef<HTMLDialogElement>(null)
  const [step, setStep] = useState<'idle' | 'ready' | 'rolling' | 'done'>(
    'idle',
  )
  const finish = useCallback(() => setStep('done'), [])
  function start() {
    setStep('ready')
    dialog.current?.showModal()
  }
  if (!prize) return null
  return (
    <>
      <button className="demo-link" onClick={start}>
        本機試玩動畫 · 日期與獎項為測試資料
      </button>
      <dialog
        ref={dialog}
        className="demo"
        aria-label="本機試玩"
        onClose={() => setStep('idle')}
      >
        {step === 'ready' && (
          <>
            <Machine onTurn={() => setStep('rolling')} />
            <label>
              預覽獎項
              <select
                value={prize.id}
                onChange={(e) => setSelected(e.target.value)}
              >
                {prizes.map((item) => (
                  <option value={item.id} key={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
            <button className="primary" onClick={() => setStep('rolling')}>
              轉扭蛋
            </button>
          </>
        )}
        {step === 'rolling' && (
          <Machine prize={prizeImage(prize.id)} onFinish={finish} />
        )}
        {step === 'done' && (
          <article className="ticket" role="status">
            <PrizeArt id={prize.id} />
            <small>試玩結果 · 僅供預覽</small>
            <h1>{prize.label}</h1>
            <p>{instructions[prize.id]}</p>
            <button
              className="primary"
              autoFocus
              onClick={() => setStep('ready')}
            >
              再玩一次
            </button>
          </article>
        )}
        <button onClick={() => dialog.current?.close()}>結束試玩</button>
      </dialog>
    </>
  )
}
// 其他站的入口。不放在店員頁；from= 讓各站知道客人是從扭蛋活動頁過去的。順序與名稱對齊五站共用導覽。
const siteLinks = [
  ['kiwimu', '人格測驗', 'https://kiwimu.com/'],
  ['map', '逛月島', 'https://map.kiwimu.com/'],
  ['shop', '直接購買', 'https://shop.kiwimu.com/'],
  ['passport', '我的護照', 'https://passport.kiwimu.com/'],
  ['canopy', '森林展覽', 'https://canopy.kiwimu.com/'],
] as const
function SiteLinks() {
  return (
    <footer>
      <nav aria-label="月島其他網站">
        {siteLinks.map(([site, label, url]) => (
          <a
            key={site}
            href={`${url}?from=gacha_store`}
            target={site === 'canopy' ? '_blank' : undefined}
            rel={site === 'canopy' ? 'noopener noreferrer' : undefined}
            onClick={() => trackStore('universe_nav_click', { source_site: 'gacha', target_site: site, surface: 'store_footer' })}
          >
            {label} ↗
          </a>
        ))}
      </nav>
    </footer>
  )
}
function App() {
  const [hash, setHash] = useState(location.hash)
  useEffect(() => {
    const update = () => setHash(location.hash)
    window.addEventListener('hashchange', update)
    return () => window.removeEventListener('hashchange', update)
  }, [])
  return (
    <>
      <header>
        <a href="/store">
          <Moon size={21} />
          月島甜點
        </a>
        {route === '/store/rules' ? (
          <a href="/store">回活動頁</a>
        ) : route !== '/store/staff' && <a href="/store/rules">玩法與規則</a>}
      </header>
      {route === '/store/staff' ? (
        <Staff />
      ) : route === '/store/r' ? (
        <Voucher key={hash} id={hash.slice(1)} />
      ) : (
        <Activity />
      )}
      {route !== '/store/staff' && <SiteLinks />}
    </>
  )
}
createRoot(document.getElementById('store')!).render(<App />)
