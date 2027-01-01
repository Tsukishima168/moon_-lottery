import { useEffect, useState, type FormEvent } from 'react'
import { PrizeArt } from './PrizeArt'
import {
  api,
  instructions,
  nextOpenDay,
  StoreError,
  ticketUrl,
  today,
  type Ticket,
} from './api'

function ClaimQR({ id }: { id:string }) {
  const [url,setUrl] = useState('')
  useEffect(() => {
    let active = true
    void import('qrcode').then(qr => qr.toDataURL(ticketUrl(id), {width:360, margin:4, errorCorrectionLevel:'M'}))
      .then(src => { if (active) setUrl(src) }).catch(() => {})
    return () => { active = false }
  }, [id])
  return url ? <figure style={{textAlign:'center',margin:'16px auto'}}>
    <img src={url} width="200" height="200" alt="店員掃描開啟兌換頁" />
    <figcaption>掃碼後仍須店員確認。請勿公開或轉傳。</figcaption>
  </figure> : null
}

export function Voucher({ id, initial }: { id: string; initial?: Ticket }) {
  const [ticket, setTicket] = useState<Ticket | undefined>(initial)
  const [error, setError] = useState('')
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState('')
  const claim = (() => { try { return sessionStorage.getItem('tsuki.prize.claim.' + id) } catch { return null } })()
  async function refresh() {
    setError('')
    try {
      setTicket(await api<Ticket>('play', { play_id: id }))
    } catch (err) {
      setError((err as Error).message)
    }
  }
  useEffect(() => {
    if (!initial || initial.redeemed) void refresh()
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) {
        setConfirming(false)
        setTicket(undefined)
        void refresh()
      }
    }
    window.addEventListener('pageshow', restore)
    return () => window.removeEventListener('pageshow', restore)
  }, [id, initial])
  async function redeem(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const form = event.currentTarget
    const code = new FormData(form).get('code')
    form.reset()
    setBusy(true)
    setError('')
    try {
      await api('redeem', { play_id: id, code })
      setConfirming(false)
      setTicket(undefined)
      await refresh()
    } catch (err) {
      if (err instanceof StoreError && err.code === 'already_redeemed')
        await refresh()
      else setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }
  if (!ticket)
    return error ? (
      <>
        <p role="alert">{error}</p>
        <button onClick={refresh}>重新查詢</button>
      </>
    ) : (
      <p role="status">正在確認獎項…</p>
    )
  const day = today()
  const expired = ticket.expires_on && day > ticket.expires_on
  const early = ticket.redeem_from && day < ticket.redeem_from
  const closedToday = nextOpenDay(day) !== day
  // 可兌換日遇到店休時，顯示下一個營業日，避免客人白跑。
  const opensOn = ticket.redeem_from && nextOpenDay(ticket.redeem_from)
  const startsTomorrow = opensOn && Date.parse(opensOn) - Date.parse(day) === 86_400_000
  return (
    <>
      <article className="ticket">
        <PrizeArt id={ticket.prize_id} />
        <h1>{ticket.prize_label}</h1>
        {ticket.prize_id === 'blessing' && (
          <p>願你今天的日子，像剛出爐的甜點一樣溫暖。</p>
        )}
        {ticket.raffle_tickets > 0 && (
          <>
            <p>已登記期末摸彩券 {ticket.raffle_tickets} 張</p>
            <p>不用另外領。2027/2/20（六）19:30 起回到活動頁開獎，看看有沒有抽中 9 吋千層蛋糕。</p>
          </>
        )}
        {ticket.redeem_from && (
          <>
            <p>{instructions[ticket.prize_id]}</p>
            <small>兌換期限</small>
            <b>
              {opensOn} ～ {ticket.expires_on}
            </b>
            <h2 aria-live="polite">
              {ticket.redeemed
                ? '已核銷'
                : expired
                  ? '已過期'
                  : ticket.prize_id === 'basque'
                    ? '請提前 3 天預約取貨'
                    : early
                      ? (startsTomorrow ? '明天起可兌換' : `${opensOn} 起可兌換`)
                      : closedToday
                        ? `今天店休，${nextOpenDay(day)} 起可兌換`
                        : '現在可兌換'}
            </h2>
            {ticket.prize_id === 'basque' && !ticket.redeemed && !expired && (
              <>
                <p>預約請用 LINE@ 或電話：</p>
                <a href="https://line.me/R/ti/p/@kiwimu" target="_blank" rel="noreferrer">
                  LINE@ @kiwimu
                </a>
                <br />
                <a href="tel:+88662475468">06-247-5468</a>
              </>
            )}
            {ticket.prize_id === 'tiramisu' && !ticket.redeemed && !expired && (
              <p>部分口味含酒。未滿 18 歲或不方便喝酒，請跟店員說，改換不含酒的口味。</p>
            )}
            {ticket.prize_id === 'mystery' && !ticket.redeemed && !expired && (
              <p>請向店員出示這張券領取，款式依現場供應為準。</p>
            )}
            {ticket.redeemed_at && (
              <p>
                {new Date(ticket.redeemed_at).toLocaleString('zh-TW', {
                  timeZone: 'Asia/Taipei',
                })}
              </p>
            )}
          </>
        )}
      </article>
      {ticket.redeem_from && !ticket.redeemed && !expired && (
        (early || closedToday) ? (
          <>
            <p>
              下次來店使用，請於 {ticket.expires_on} 前（含當日）兌換。關閉頁面前，請先複製兌換連結存到 LINE 或記事本，勿轉傳。
            </p>
            <button
              className="primary"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(ticketUrl(id))
                  setSaved('已複製！請貼到 LINE 一人社團或私人記事本保存。')
                } catch {
                  setSaved('請從瀏覽器複製完整網址保存。')
                }
              }}
            >
              複製兌換連結（存起來下次用）
            </button>
            <span role="status">{saved}</span>
            <details>
              <summary>改用另一支手機掃碼保存</summary>
              <ClaimQR key={id} id={id} />
            </details>
            <p>連結遺失時，下次來店告訴店員姓名、手機和生日即可補發。</p>
          </>
        ) : (
          <>
            <p>請把下方 QR code 給店員掃碼核銷；若暫時不領，請先複製連結保存。</p>
            <ClaimQR key={id} id={id} />
            {confirming ? (
              <form onSubmit={redeem}>
                <p role="alert"><b>還沒拿到獎品，請先不要按。</b>核銷後這張券就用掉了，不能復原。</p>
                <label>
                  <input type="checkbox" required />
                  獎品已經交付
                </label>
                <label>
                  今日驗證碼（已登入店員可留空）
                  <input
                    type="password"
                    name="code"
                    inputMode="numeric"
                    autoComplete="off"
                    maxLength={4}
                  />
                </label>
                <button className="primary" disabled={busy}>
                  獎品已交付，完成核銷
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirming(false)}
                >
                  取消
                </button>
              </form>
            ) : (
              <button className="primary" onClick={() => setConfirming(true)}>
                領獎核銷
              </button>
            )}
            {!confirming && (
              <button disabled={busy} onClick={async () => {
                setBusy(true)
                setTicket(undefined)
                try { await refresh() } finally { setBusy(false) }
              }}>重新確認兌換狀態</button>
            )}
            <button
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(ticketUrl(id))
                  setSaved('已複製，請貼到私人記事本保存。')
                } catch {
                  setSaved('請從瀏覽器複製完整網址。')
                }
              }}
            >
              複製兌換連結
            </button>
            <span role="status">{saved}</span>
          </>
        )
      )}
      {error && <p role="alert">{error}</p>}
      {claim && <section><h2>存入會員護照</h2><p>登入後可查看本次獎品，LINE@ 好友驗證後下一營業日自動發放回訪加碼。</p><a className="primary" href={'https://passport.kiwimu.com/?screen=passport&tab=prizes#store_claim=' + claim}>存入我的獎品・LINE@ 回訪加碼</a><button type="button" onClick={async () => { try { await navigator.clipboard.writeText(claim); setSaved('已複製獎品保存碼') } catch { setSaved('請使用上方護照連結。') } }}>複製獎品保存碼</button></section>}
      <details>
        <summary>選用：把紀錄連結到 Passport 會員護照</summary>
        <p>
          若剛才已勾選同意行銷與跨站整合，可到 Passport「我的跨站紀錄」產生 5 分鐘配對碼請店員核對。不連結也不影響領獎。
        </p>
        <a
          href="https://passport.kiwimu.com/?tab=hub&from=store_gacha_voucher"
          target="_blank"
          rel="noreferrer"
        >
          開啟 Passport
        </a>
      </details>
      <a href="/store">回活動頁</a>
    </>
  )
}
