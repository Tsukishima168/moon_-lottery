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
const closedText: Record<string, { title: string; text: string }> = {
  event_closed: {
    title: '活動還沒開放',
    text: '現在不能抽獎，所以沒有驗證碼。活動開放後，這裡會出現當天的 6 位數字。',
  },
  store_closed: {
    title: '今天店休',
    text: '今天不能抽獎，所以沒有驗證碼。下一個營業日會自動出現新的。',
  },
}
export function Staff() {
  const [logged, setLogged] = useState(false)
  const [daily, setDaily] = useState<Daily>()
  const [mode, setMode] = useState<'birthday' | 'recover'>()
  const [plays, setPlays] = useState<Ticket[]>([])
  const [message, setMessage] = useState('')
  const [closed, setClosed] = useState('')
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
      setClosed('')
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
        if (action !== 'birthday' && err.code in closedText) {
          setLogged(true)
          setClosed(err.code)
        } else setMessage(err.message)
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
    // 只清密碼；補發、生日禮打錯一碼時，其他欄位要留著改（成功後表單會自己關掉或保留供核對）。
    if (!logged) form.reset()
    void act(mode ?? 'login', data)
  }
  if (!ready) return <p>正在確認登入狀態…</p>
  const form = (!logged || mode) && (
    <form key={mode ?? 'login'} onSubmit={submit} autoComplete="off">
      {!logged ? (
        <label>
          店員密碼
          <input type="password" autoComplete="off" required name="password" />
        </label>
      ) : (
        <>
          <h3>{mode === 'recover' ? '找回客人的兌換頁' : '送生日布丁'}</h3>
          <p>
            {mode === 'recover'
              ? '請客人說出第一次參加時填的資料。三項都對，才會列出還沒領的獎品。'
              : '客人要參加過扭蛋，今天有消費，而且這個月生日。活動期間每人送一次。'}
          </p>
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
              看過生日證件，今天也有消費
            </label>
          )}
        </>
      )}
      <button className="primary" disabled={busy}>
        {!logged
          ? '登入'
          : mode === 'recover'
            ? '找獎品'
            : '登記，送出布丁'}
      </button>
      {logged && (
        <button type="button" disabled={busy} onClick={clear}>
          取消
        </button>
      )}
    </form>
  )
  const result = (
    <>
      <p role="status">{message}</p>
      {plays.length > 0 && <p>點開後，讓客人用自己的手機掃 QR code 存起來。</p>}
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
    </>
  )
  if (!logged)
    return (
      <>
        <h1>店員頁</h1>
        <p>登入後可以看今天的驗證碼、幫客人領獎。</p>
        {form}
        {result}
      </>
    )
  const open = daily?.phase === 'open'
  const prizes = daily
    ? Object.keys(names).filter(
        (id) => id in daily.drawn || id in daily.redeemed,
      )
    : []
  return (
    <div className="staff">
      <h1>店員頁</h1>
      {daily ? (
        <article className="counter">
          <span>{daily.date} 今日驗證碼</span>
          <strong>{daily.code}</strong>
          <span>
            {open
              ? '客人消費或取貨後，把這 6 碼告訴他，他就能抽獎。'
              : '抽獎已結束，這組碼只能用來領獎。'}
          </span>
        </article>
      ) : (
        closedText[closed] && (
          <article className="counter">
            <b>{closedText[closed].title}</b>
            <span>{closedText[closed].text}</span>
          </article>
        )
      )}
      <button
        disabled={busy}
        onClick={() => {
          clear()
          void act('today')
        }}
      >
        重新整理
      </button>
      {!daily && !mode && result}

      <h2>客人來領獎</h2>
      <ol>
        <li>請客人打開他的兌換頁。</li>
        <li>用這支手機的相機，掃他畫面上的 QR code。</li>
        <li>把獎品交給客人，再按「領獎核銷」。按了就不能復原。</li>
      </ol>
      <p>掃不到時，請客人在自己手機按「領獎核銷」，輸入今日驗證碼。</p>

      {daily && (
        <>
          <h2>今天的狀況</h2>
          {open && (
            <>
              <div className="row">
                抽獎次數<b>{daily.plays} 次</b>
              </div>
              <div className="row">
                巴斯克，本週還剩<b>{daily.remaining.basque} 個</b>
              </div>
              <div className="row">
                提拉米蘇，今天還剩<b>{daily.remaining.tiramisu} 個</b>
              </div>
            </>
          )}
          {prizes.length > 0 && (
            <table>
              <thead>
                <tr>
                  <th>獎品</th>
                  <th>今天抽中</th>
                  <th>今天領走</th>
                </tr>
              </thead>
              <tbody>
                {prizes.map((id) => (
                  <tr key={id}>
                    <td>{names[id]}</td>
                    <td>{daily.drawn[id] ?? 0}</td>
                    <td>{daily.redeemed[id] ?? 0}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}

      <h2>遇到這些情況再用</h2>
      {mode ? (
        <>
          {form}
          {result}
        </>
      ) : (
        <>
          {daily && result}
          <button
            disabled={busy}
            onClick={() => {
              clear()
              setMode('recover')
            }}
          >
            客人的兌換頁不見了
          </button>
          {open && (
            <button
              disabled={busy}
              onClick={() => {
                clear()
                setMode('birthday')
              }}
            >
              客人這個月生日，送布丁
            </button>
          )}
          <Operations
            onExpire={() => {
              clear()
              setLogged(false)
              setDaily(undefined)
            }}
          />
          <details>
            <summary>出現「嘗試次數過多」</summary>
            <p>
              先停 15 分鐘，或請客人改用行動網路。重試時留在原本的頁面，不要重開。
            </p>
          </details>
          <details>
            <summary>客人要改資料或刪除資料</summary>
            <p>請交給店主處理。不要把參加紀錄告訴其他人。</p>
          </details>
        </>
      )}
      <button disabled={busy} onClick={() => act('logout')}>
        登出
      </button>
    </div>
  )
}
