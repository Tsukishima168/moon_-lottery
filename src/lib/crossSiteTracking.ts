// Cross-site attribution for gacha (月島・遊戲中心).
// Mirrors map/passport: tags GA4 events with site_id, preserves inbound utm via
// window.__GACHA_INITIAL_SEARCH__ (set by the index.html scrub before it strips
// the visible URL), and fires outbound_click (source_site/target_site) on
// navigations to the rest of the Kiwimu ecosystem.

export const SITE_ID = 'gacha' as const;
export const DEFAULT_UTM_SOURCE = 'gacha';

export type UtmParams = {
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_content?: string;
  utm_term?: string;
};

declare global {
  interface Window {
    __GACHA_INITIAL_SEARCH__?: string;
  }
}

const TARGET_SITE_BY_HOST: Record<string, string> = {
  'kiwimu.com': 'mbti_lab',
  'kiwimu-mbti.vercel.app': 'mbti_lab',
  'map.kiwimu.com': 'moon_map',
  'passport.kiwimu.com': 'passport',
  'shop.kiwimu.com': 'dessert_booking',
};

function compactUtmParams(params: UtmParams): Record<string, string> {
  const cleaned: Record<string, string> = {};
  Object.entries(params).forEach(([key, value]) => {
    if (value) cleaned[key] = value;
  });
  return cleaned;
}

export function getUtmParamsFromUrl(input?: string): UtmParams {
  if (typeof window === 'undefined') return {};
  try {
    const search = !input
      ? window.location.search
      : input.startsWith('?')
        ? input
        : new URL(input).search;
    const params = new URLSearchParams(search);
    return {
      utm_source: params.get('utm_source') || undefined,
      utm_medium: params.get('utm_medium') || undefined,
      utm_campaign: params.get('utm_campaign') || undefined,
      utm_content: params.get('utm_content') || undefined,
      utm_term: params.get('utm_term') || undefined,
    };
  } catch {
    return {};
  }
}

// GA4 會把事件裡名為 source／medium／campaign／campaign_id／term／content 的參數當成「流量來源」，
// 一送出就把客人原本的來源（LINE、IG…）改成 hub、gacha 這類站內名稱（2026-12-18 追蹤審查）。
// 所以送出前一律改名成 trigger_*。kiwimu 的 utils/analytics.ts 用同一套對照。
const RESERVED_TRAFFIC_KEYS: Record<string, string> = {
  source: 'trigger_source',
  medium: 'trigger_medium',
  campaign: 'trigger_campaign',
  campaign_id: 'trigger_campaign_id',
  term: 'trigger_term',
  content: 'trigger_content',
};

export function safeGaParams<T extends Record<string, any>>(params: T = {} as T): Record<string, any> {
  const safe: Record<string, any> = {};
  Object.entries(params || {}).forEach(([key, value]) => {
    safe[RESERVED_TRAFFIC_KEYS[key] ?? key] = value;
  });
  return safe;
}

export function trackEvent(eventName: string, params: Record<string, unknown> = {}) {
  if (typeof window === 'undefined' || typeof (window as any).gtag === 'undefined') {
    return;
  }
  (window as any).gtag('event', eventName, {
    site_id: SITE_ID,
    ...safeGaParams(params),
  });
}

export function trackUtmLanding(input?: string) {
  const initialSearch =
    input || (typeof window !== 'undefined' ? window.__GACHA_INITIAL_SEARCH__ : undefined);
  const utmParams = getUtmParamsFromUrl(initialSearch);
  if (!Object.values(utmParams).some(Boolean)) return;
  trackEvent('utm_landing', compactUtmParams(utmParams));
}

export function buildUtmUrl(
  baseUrl: string,
  options: {
    source?: string;
    medium: string;
    campaign?: string;
    content?: string;
    term?: string;
    additionalParams?: Record<string, string>;
  }
) {
  const url = new URL(baseUrl);
  url.searchParams.set('utm_source', options.source || DEFAULT_UTM_SOURCE);
  url.searchParams.set('utm_medium', options.medium);
  if (options.campaign) url.searchParams.set('utm_campaign', options.campaign);
  if (options.content) url.searchParams.set('utm_content', options.content);
  if (options.term) url.searchParams.set('utm_term', options.term);
  if (options.additionalParams) {
    Object.entries(options.additionalParams).forEach(([key, value]) => {
      url.searchParams.set(key, value);
    });
  }
  return url.toString();
}

// R3: 站內跨站連結（指向其他 *.kiwimu.com 站）不用 utm_*，改用單一參數
// from=<來源站>_<位置>（只小寫英數與底線）。
const FROM_PARAM_PATTERN = /^[a-z0-9_]+$/;

export function buildFromUrl(
  baseUrl: string,
  from: string,
  additionalParams?: Record<string, string>,
): string {
  const url = new URL(baseUrl);

  if (FROM_PARAM_PATTERN.test(from)) {
    url.searchParams.set('from', from);
  }

  if (additionalParams) {
    Object.entries(additionalParams).forEach(([key, value]) => {
      url.searchParams.set(key, value);
    });
  }

  return url.toString();
}

/**
 * R5: outbound_click 參數固定帶 target_site、link_name、entry_surface、destination_type，
 * transport_type: 'beacon'（跨站點擊常常立刻跳頁，beacon 確保事件送得出去）。
 * `label` 沿用作 link_name，維持既有呼叫端相容；options 為新增選填參數。
 */
export function trackOutboundClick(
  url: string,
  label: string,
  options?: { entrySurface?: string; destinationType?: string; extra?: Record<string, unknown> },
) {
  let targetSite = 'external';
  try {
    targetSite = TARGET_SITE_BY_HOST[new URL(url).hostname] || 'external';
  } catch {
    targetSite = 'external';
  }
  const destinationType = options?.destinationType || (targetSite === 'external' ? 'external' : 'internal');

  trackEvent('outbound_click', {
    source_site: SITE_ID,
    target_site: targetSite,
    link_name: label,
    entry_surface: options?.entrySurface,
    destination_type: destinationType,
    label,
    url,
    ...compactUtmParams(getUtmParamsFromUrl(url)),
    ...(options?.extra || {}),
    transport_type: 'beacon',
  });
}
