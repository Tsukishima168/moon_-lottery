import { useEffect, useState, type FormEvent } from 'react'
import { PrizeArt } from './PrizeArt'
import {
  api,
  instructions,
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
  const expired = ticket.expires_on && today() > ticket.expires_on
  const early = ticket.redeem_from && today() < ticket.redeem_from
  return (
    <>
      <article className="ticket">
        <PrizeArt id={ticket.prize_id} />
        <h1>{ticket.prize_label}</h1>
        {ticket.prize_id === 'blessing' && (
          <p>願你今天的日子，像剛出爐的甜點一樣溫暖。</p>
        )}
        {ticket.raffle_tickets > 0 && (
          <p>已登記期末摸彩券 {ticket.raffle_tickets} 張</p>
        )}
        {ticket.redeem_from && (
          <>
            <p>{instructions[ticket.prize_id]}</p>
            <small>兌換期限</small>
            <b>
              {ticket.redeem_from} ～ {ticket.expires_on}
            </b>
            <h2 aria-live="polite">
              {ticket.redeemed
                ? '已核銷'
                : expired
                  ? '已過期'
                  : early
                    ? '尚未開放兌換'
                    : '可兌換'}
            </h2>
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
        <>
          <ClaimQR key={id} id={id} />
          <p>請妥善保存兌換連結，勿轉傳。遺失時請洽店員補發。</p>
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
          {!confirming && (
            <button disabled={busy} onClick={async () => {
              setBusy(true)
              setTicket(undefined)
              try { await refresh() } finally { setBusy(false) }
            }}>重新確認兌換狀態</button>
          )}
          {!early &&
            (confirming ? (
              <form onSubmit={redeem}>
                <p>拿到獎品後再按。核銷後不能復原。</p>
                <label>
                  今日驗證碼（已登入店員可留空）
                  <input
                    type="password"
                    name="code"
                    inputMode="numeric"
                    autoComplete="off"
                    maxLength={6}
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
            ))}
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <a href="/store">回活動頁</a>
    </>
  )
}
