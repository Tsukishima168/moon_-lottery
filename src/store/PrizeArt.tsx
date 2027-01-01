import { Gift, Sparkles, TicketPercent } from 'lucide-react'
import { useState } from 'react'

// 巴斯克、千層、布丁＝與商城同款商品相同的照片，祝福＝Kiwimu 插圖。
const photos = new Map([
  ['basque', 'basque'],
  ['crepe', 'crepe-shop'],
  ['tiramisu', 'tiramisu-clear'],
  ['pudding', 'pudding-shop'],
  ['blessing', 'blessing'],
])
export function prizeImage(id: string) {
  const file = photos.get(id)
  return file ? '/assets/gacha-green/prizes/' + file + '.webp' : undefined
}

export function PrizeArt({ id }: { id: string }) {
  const hidden = id === 'mystery'
  const [failed, setFailed] = useState('')
  const src = hidden ? undefined : prizeImage(id)
  return (
    <span className="prize-art" aria-hidden="true">
      {hidden ? (
        <span className="mystery">
          <Sparkles />
          <span>?</span>
        </span>
      ) : id === 'drink20' ? (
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
