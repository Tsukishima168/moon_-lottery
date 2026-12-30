// The Passport LIFF app's public LINE Login channel ID, verified against the deployed bundle.
// The access token stays in the request body; no LINE credential is stored or logged.
const PASSPORT_LINE_CHANNEL = '2009156462'
export async function verifyStoreLineFriend(token: unknown, fetcher: typeof fetch = fetch): Promise<string | null> {
  if (typeof token !== 'string' || !token || token.length > 4096) return null
  const url = new URL('https://api.line.me/oauth2/v2.1/verify')
  url.searchParams.set('access_token', token)
  const response = await fetcher(url, { signal: AbortSignal.timeout(8000), cache: 'no-store' })
  if (!response.ok) return null
  const verified = await response.json()
  if (verified.client_id !== PASSPORT_LINE_CHANNEL || !(verified.expires_in > 0) ||
      !String(verified.scope).split(' ').includes('profile')) return null
  const options = { headers: { Authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(8000), cache: 'no-store' as const }
  const [profileRes, friendRes] = await Promise.all([
    fetcher('https://api.line.me/v2/profile', options), fetcher('https://api.line.me/friendship/v1/status', options),
  ])
  if (!profileRes.ok || !friendRes.ok) return null
  const [profile, friend] = await Promise.all([profileRes.json(), friendRes.json()])
  return friend.friendFlag === true && typeof profile.userId === 'string' && /^U[0-9A-Za-z]{32}$/.test(profile.userId)
    ? profile.userId : null
}
