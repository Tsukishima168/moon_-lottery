import { Gift, TicketPercent } from 'lucide-react'
import { useState } from 'react'

// Shop 與 Map 共用的北海道經典、經典提拉米蘇、乾濕分離烤布丁原圖。
const photos = new Set(['basque', 'tiramisu', 'pudding', 'blessing'])
export function prizeImage(id: string) {
  return photos.has(id)
    ? '/assets/gacha-green/prizes/' + id + '.webp'
    : undefined
}

export function PrizeArt({ id }: { id: string }) {
  const [failed, setFailed] = useState('')
  const src = prizeImage(id)
  return (
    <span className="prize-art" aria-hidden="true">
      {id === 'drink20' ? (
        <span className="discount">
          <TicketPercent />
          $20
        </span>
      ) : src && failed !== src ? (
        <img src={src} alt="" onError={() => setFailed(src)} />
      ) : (
        <Gift />
      )}
    </span>
  )
}
