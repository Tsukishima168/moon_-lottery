import { Gift, TicketPercent } from 'lucide-react'
import { useState } from 'react'

// 巴斯克、提拉米蘇、布丁＝與商城同款商品相同的照片，祝福＝Kiwimu 插圖。
const photos = new Map([
  ['basque', 'basque'],
  ['tiramisu', 'tiramisu-clear'],
  ['pudding', 'pudding-shop'],
  ['blessing', 'blessing'],
])
export function prizeImage(id: string) {
  const file = photos.get(id)
  return file ? '/assets/gacha-green/prizes/' + file + '.webp' : undefined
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
