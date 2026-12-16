import { Gift, TicketPercent } from 'lucide-react'
import { useState } from 'react'

// 提拉米蘇、布丁＝Cloudinary 圖庫實拍（Nikon），巴斯克＝菜單圖（圖庫尚無實拍），祝福＝Kiwimu 插圖。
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
