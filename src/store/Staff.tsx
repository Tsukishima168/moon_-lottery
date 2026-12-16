import { useEffect, useState, type FormEvent } from 'react'
import { Operations } from './Operations'
import { api, StoreError, ticketUrl, today, type Ticket } from './api'

type Counts = Record<string, number>
type Daily = {
  date: string
  code: string
  phase: 'open' | 'redeem_only'
  plays: number
  remaining: Counts
  drawn: Counts
  redeemed: Counts
}
const names: Record<string, string> = {
  basque: '巴斯克',
  tiramisu: '提拉米蘇',
  pudding: '烤布丁',
  drink20: '飲品折抵',
  blessing: '祝福',
  birthday_pudding: '生日禮',
}
export function Staff() {
  const [logged, setLogged] = useState(false)
  const [daily, setDaily] = useState<Daily>()
  const [mode, setMode] = useState<'birthday' | 'recover'>()
  const [plays, setPlays] = useState<Ticket[]>([])
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [ready, setReady] = useState(false)
  function clear() {
    setMode(undefined)
    setMessage('')
    setPlays([])
  }
  async function act(action: string, body: object = {}) {
    if (busy) return
    setBusy(true)
    setMessage('')
    setPlays([])
    try {
      if (action === 'logout') {
        await api('staff-logout', {})
        setLogged(false)
        setDaily(undefined)
        clear()
        return
      }
      if (action === 'login') await api('staff-login', body)
      if (action === 'recover') {
        const result = await api<{ plays: Ticket[] }>('staff-recover', body)
        const valid = result.plays.filter(
          (p) => p.expires_on && p.expires_on >= today(),
        )
        setPlays(valid)
        if (!valid.length) setMessage('目前沒有可補發的獎品。')
        return
      }
      if (action === 'birthday') {
        await api('staff-birthday', body)
        setMode(undefined)
        setMessage('生日禮已登記。')
      }
      setDaily(undefined)
      setDaily(await api<Daily>('staff-today', {}))
      setLogged(true)
    } catch (err) {
      if (err instanceof StoreError) {
        if (err.code === 'staff_required') {
          setLogged(false)
          setDaily(undefined)
          clear()
          return
        }
        if (['event_closed', 'store_closed'].includes(err.code)) setLogged(true)
        setMessage(err.message)
      }
    } finally {
      setBusy(false)
      setReady(true)
    }
  }
  useEffect(() => {
    void act('today')
  }, [])
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const data = Object.fromEntries(new FormData(form))
    form.reset()
    void act(mode ?? 'login', data)
  }
  if (!ready) return <p>正在確認登入狀態…</p>
  return (
    <>
      <h1>店員工作台</h1>
      <details>
        <summary>現場異常處理</summary>
        <p>
          共用 Wi-Fi 出現嘗試次數過多時，請暫停操作 15
          分鐘，或請客人切換行動網路。重試請保留原分頁。
        </p>
        <p>
          資料有誤或要求刪除時，先交由店主核對處理。請勿向他人透露參加紀錄。
        </p>
      </details>
      {logged && (
        <>
          {daily && (
            <>
              <article className="counter">
                <span>
                  {daily.date} ·{' '}
                  {daily.phase === 'open' ? '今日驗證碼，告訴客人' : '只限核銷'}
                </span>
                <strong>{daily.code}</strong>
                {daily.phase === 'open' && (
                  <span>
                    本週大獎剩 {daily.remaining.basque} 個 · 今日二獎剩{' '}
                    {daily.remaining.tiramisu} 個
                  </span>
                )}
              </article>
              <p>核銷請開啟客人的兌換連結，交付後再確認。</p>
              {daily.phase === 'open' && (
                <button
                  disabled={busy}
                  onClick={() => {
                    clear()
                    setMode('birthday')
                  }}
                >
                  發生日禮
                </button>
              )}
            </>
          )}
          <button
            disabled={busy}
            onClick={() => {
              clear()
              setMode('recover')
            }}
          >
            補發兌換券
          </button>
        </>
      )}
      {(!logged || mode) && (
        <form key={mode ?? 'login'} onSubmit={submit} autoComplete="off">
          {!logged ? (
            <label>
              店員密碼
              <input
                type="password"
                autoComplete="off"
                required
                name="password"
              />
            </label>
          ) : (
            <>
              <label>
                手機號碼
                <input type="tel" name="phone" required />
              </label>
              {mode === 'recover' ? (
                <>
                  <label>
                    姓名
                    <input name="name" required />
                  </label>
                  <label>
                    生日
                    <input type="date" name="birthday" required />
                  </label>
                </>
              ) : (
                <label>
                  <input type="checkbox" required />
                  已當面核對生日證件及消費資格
                </label>
              )}
            </>
          )}
          <button className="primary" disabled={busy}>
            {!logged
              ? '登入'
              : mode === 'recover'
                ? '查詢未兌換獎品'
                : '確認發放生日禮'}
          </button>
          {logged && (
            <button type="button" disabled={busy} onClick={clear}>
              關閉
            </button>
          )}
        </form>
      )}
      <p role="status">{message}</p>
      {plays.map((p) => (
        <a
          key={p.play_id}
          href={ticketUrl(p.play_id)}
          target="_blank"
          rel="noreferrer"
        >
          {p.prize_label} · 至 {p.expires_on}
        </a>
      ))}
      {logged && !mode && <Operations onExpire={() => { clear();setLogged(false);setDaily(undefined) }} />}
      {daily && (
        <details>
          <summary>今日核對 · 抽獎 {daily.plays} 次</summary>
          {Array.from(
            new Set([
              ...Object.keys(daily.drawn),
              ...Object.keys(daily.redeemed),
            ]),
          ).map((id) => (
            <div key={id} className="row">
              {names[id] ?? id}
              <span>
                抽出 {daily.drawn[id] ?? 0} ／ 核銷 {daily.redeemed[id] ?? 0}
              </span>
            </div>
          ))}
        </details>
      )}
      {logged && (
        <>
          <button
            disabled={busy}
            onClick={() => {
              clear()
              void act('today')
            }}
          >
            更新今日資料
          </button>
          <button disabled={busy} onClick={() => act('logout')}>
            登出
          </button>
        </>
      )}
    </>
  )
}
