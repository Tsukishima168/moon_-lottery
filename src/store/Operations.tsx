import { useEffect, useRef, useState, type FormEvent } from 'react'
import { api, newRequestId, StoreError, ticketUrl, today, type Ticket } from './api'

type Final = {
  drawn: boolean
  tickets: number
  winners?: { rank: number; name: string; last: string }[]
  position?: number | null
  state?: 'waiting' | 'accepted' | 'claimed'
  contact?: string | null
}
const states = {
  waiting: '等待回覆',
  accepted: '已回覆，等待取貨',
  claimed: '已取貨',
}
const daysAgo = (days: number) =>
  new Date(Date.parse(today()) - days * 86400000).toISOString().slice(0, 10)

/** 店員：會員配對。店主：故障補抽、期末摸彩（每次都由伺服器核對店主密碼）。 */
export function Operations({ onExpire }: { onExpire: () => void }) {
  const [busy, setBusy] = useState(false)
  // 訊息顯示在剛才操作的那一段，手機上才看得到。
  const [message, setMessage] = useState({ at: '', text: '' })
  const [manager, setManager] = useState('')
  const [birthday, setBirthday] = useState('')
  const [ticket, setTicket] = useState<Ticket>()
  const [final, setFinal] = useState<Final>()
  const [checked, setChecked] = useState(false)
  // 斷線重試要沿用同一個編號，才會拿回同一個結果；換人或換日期就換新的。
  const attempt = useRef({ key: '', id: '' })

  const panel = useRef<HTMLDetailsElement>(null)
  const generation = useRef(0)
  function clearManager() {
    generation.current++
    panel.current?.querySelector('form')?.reset()
    setManager('')
    setBirthday('')
    setTicket(undefined)
    setFinal(undefined)
    setChecked(false)
    setMessage({ at: '', text: '' })
  }
  useEffect(() => {
    function lock() {
      if (panel.current?.open) {
        panel.current.open = false
        clearManager()
      }
    }
    window.addEventListener('pagehide', lock)
    return () => window.removeEventListener('pagehide', lock)
  }, [])

  async function run<T>(at: string, action: string, body: object) {
    if (busy) return
    setBusy(true)
    setMessage({ at: '', text: '' })
    try {
      const started = generation.current
      const result = await api<T>(action, body)
      if (action === 'staff-manager' && started !== generation.current) return
      return result
    } catch (err) {
      if (err instanceof StoreError && err.code === 'staff_required') onExpire()
      else if (at === 'final' && (err as StoreError).code === 'too_early')
        setMessage({ at, text: '還不能抽，2027/2/20 19:30 起才開放。' })
      else setMessage({ at, text: (err as Error).message })
    } finally {
      setBusy(false)
    }
  }
  async function pair(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const data = Object.fromEntries(new FormData(form))
    if (await run('pair', 'staff-pair', { ...data, checked: true })) {
      form.reset()
      setMessage({ at: 'pair', text: '已連結 Passport。' })
    }
  }
  async function makeup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const data = new FormData(form)
    const key = `${data.get('phone')}|${data.get('day')}`
    if (attempt.current.key !== key)
      attempt.current = { key, id: newRequestId() }
    setTicket(undefined)
    const result = await run<Ticket>('makeup', 'staff-manager', {
      operation: 'makeup',
      manager,
      request_id: attempt.current.id,
      day: data.get('day'),
      phone: data.get('phone'),
      name: data.get('name'),
      birthday,
      line_bonus: data.has('bonus'),
      guardian: data.has('guardian'),
      consent: data.has('consent'),
      checked: data.has('checked'),
    })
    if (!result) return
    attempt.current = { key: '', id: '' }
    form.reset()
    setBirthday('')
    setTicket(result)
  }
  async function finalDraw(operation: string) {
    const result = await run<Final>('final', 'staff-manager', {
      operation,
      manager,
      checked,
      position: final?.position,
    })
    setChecked(false)
    if (result) setFinal(result)
  }
  const step = (label: string, operation: string, primary = false) => (
    <button
      type="button"
      className={primary ? 'primary' : undefined}
      disabled={busy || !manager || (operation !== 'read' && !checked)}
      onClick={() => void finalDraw(operation)}
    >
      {label}
    </button>
  )
  const notice = (at: string) => (
    <p role="status">{message.at === at && message.text}</p>
  )
  const date = today()
  const minor = birthday > String(Number(date.slice(0, 4)) - 18) + date.slice(4)
  const person = (
    <>
      <label>
        手機號碼
        <input type="tel" name="phone" required maxLength={24} />
      </label>
      <label>
        姓名
        <input name="name" required maxLength={50} />
      </label>
    </>
  )
  return (
    <>
      <details>
        <summary>客人想連結 Passport 會員</summary>
        <form onSubmit={pair} autoComplete="off">
          <p>
            不連結也能抽獎，客人提起時再用。客人要參加過扭蛋，並同意行銷與跨站整合。請他打開
            Passport「我的跨站紀錄」，把配對碼給你，5 分鐘內有效。
          </p>
          <label>
            配對碼
            <input
              name="pair"
              required
              maxLength={12}
              pattern="[0-9A-Fa-f]{12}"
              title="12 碼英數字"
              autoCapitalize="characters"
              spellCheck={false}
            />
          </label>
          {person}
          <label>
            生日
            <input
              type="date"
              name="birthday"
              min="1900-01-01"
              max={date}
              required
            />
          </label>
          <label>
            <input type="checkbox" required />
            已當面核對本人
          </label>
          <button className="primary" disabled={busy}>
            確認連結
          </button>
          {notice('pair')}
        </form>
      </details>
      <details ref={panel} onToggle={event => {
        if (!event.currentTarget.open) clearManager()
      }}>
        <summary>店主專用：補抽、期末摸彩</summary>
        <p>需要店主密碼。用完請收起這一段，密碼會自動清掉。</p>
        <label>
          店主密碼
          <input
            type="password"
            autoComplete="off"
            value={manager}
            onChange={(e) => setManager(e.target.value)}
          />
        </label>
        <h3>故障補抽</h3>
        <p>當天系統壞掉、客人沒抽到時使用，3 天內要補。每人一天還是只能抽一次。</p>
        <form onSubmit={makeup} autoComplete="off">
          <label>
            故障日期
            <input
              type="date"
              name="day"
              min={daysAgo(3)}
              max={date}
              required
            />
          </label>
          {person}
          <label>
            生日
            <input
              type="date"
              min="1900-01-01"
              max={date}
              required
              value={birthday}
              onChange={(e) => setBirthday(e.target.value)}
            />
          </label>
          <label>
            <input type="checkbox" name="consent" required />
            客人已閱讀並同意《個人資料告知事項》
          </label>
          {minor && (
            <label>
              <input type="checkbox" name="guardian" required />
              客人已取得法定代理人同意
            </label>
          )}
          <label>
            <input type="checkbox" name="bonus" />
            第一次參加，且已確認加入 LINE@
          </label>
          <label>
            <input type="checkbox" name="checked" required />
            已核對當天的消費與故障登記
          </label>
          <button className="primary" disabled={busy || !manager}>
            補抽一次
          </button>
          {notice('makeup')}
        </form>
        {ticket && (
          <article className="ticket" role="status">
            <h1>{ticket.prize_label}</h1>
            {ticket.raffle_tickets > 0 && (
              <p>已登記期末摸彩券 {ticket.raffle_tickets} 張</p>
            )}
            <a
              href={ticketUrl(ticket.play_id)}
              target="_blank"
              rel="noreferrer"
            >
              開啟兌換頁給客人保存
            </a>
          </article>
        )}
        <h3>期末摸彩</h3>
        <p>2027/2/20 19:30 起才能抽。抽出後名單固定，不能重抽。</p>
        {step(final ? '更新進度' : '查看進度', 'read')}
        {notice('final')}
        {final && (
          <>
            <div className="row">
              摸彩券總數<b>{final.tickets} 張</b>
            </div>
            {final.winners?.map((w) => (
              <div className="row" key={w.rank}>
                <span>
                  {w.rank === 1 ? '正取' : `備取 ${w.rank - 1}`} · {w.name}
                  （末三碼 {w.last}）
                </span>
                <b>
                  {w.rank === final.position
                    ? states[final.state ?? 'waiting']
                    : final.position == null || w.rank < final.position
                      ? '已放棄'
                      : '候補'}
                </b>
              </div>
            ))}
            {final.drawn && final.position == null && (
              <p>正取與備取都已放棄。</p>
            )}
            {final.contact && (
              <a href={'tel:' + final.contact}>撥打 {final.contact}</a>
            )}
            {(!final.drawn ||
              (final.position != null && final.state !== 'claimed')) && (
              <>
                <label>
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) => setChecked(e.target.checked)}
                  />
                  我已確認，下一個動作會留下紀錄
                </label>
                {!final.drawn && step('抽出正取與備取', 'draw', true)}
                {final.drawn && (
                  <>
                    {step('顯示得獎者電話', 'contact')}
                    {final.state === 'waiting'
                      ? step('客人已回覆領獎', 'accepted', true)
                      : step('客人已取貨', 'claimed', true)}
                    {step('放棄或逾期，改由下一位遞補', 'declined')}
                  </>
                )}
              </>
            )}
          </>
        )}
      </details>
    </>
  )
}
