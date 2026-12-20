import { useEffect, useState } from 'react'

type Props = {
  onTurn?: () => void
  onFinish?: () => void
  prize?: string
  busy?: boolean
}

export function Machine({ onTurn, onFinish, prize, busy }: Props) {
  const [opening, setOpening] = useState(false)
  const [landed, setLanded] = useState(false)
  useEffect(() => {
    if (!onFinish) return
    if (prize) {
      const art = new Image()
      art.src = prize
    }
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      onFinish()
      return
    }
    const land = window.setTimeout(() => setLanded(true), 1460)
    const fallback = window.setTimeout(onFinish, 8000)
    return () => {
      clearTimeout(land)
      clearTimeout(fallback)
    }
  }, [onFinish, prize])
  useEffect(() => {
    if (!opening || !onFinish) return
    const end = window.setTimeout(onFinish, 580)
    return () => clearTimeout(end)
  }, [opening, onFinish])
  return (
    <div className={onFinish ? 'machine rolling' : 'machine'}>
      <img
        width="1254"
        height="1254"
        src="/assets/gacha-green/moon-capsules.webp"
        alt="月島小白鳥守著森林裡的金色扭蛋機"
      />
      {onTurn ? (
        <button
          className="knob"
          type="button"
          aria-label="轉動金色旋鈕"
          onClick={onTurn}
          disabled={busy}
        />
      ) : (
        <span className="knob" />
      )}
      {onFinish && (
        <>
          <span
            className={opening ? 'aura burst' : 'aura'}
            aria-hidden="true"
          />
          <button
            className={opening ? 'capsule opening' : 'capsule'}
            type="button"
            disabled={!landed || opening}
            aria-label="打開扭蛋"
            onClick={() => setOpening(true)}
          />
          {opening && (
            <div className="sparks" aria-hidden="true">
              {Array.from({ length: 12 }, (_, i) => (
                <i key={i} style={{ rotate: i * 30 + 'deg' }} />
              ))}
            </div>
          )}
          <span role="status">
            {opening ? '揭曉中…' : landed ? '點一下，打開扭蛋' : '扭蛋出來了'}
          </span>
        </>
      )}
    </div>
  )
}
