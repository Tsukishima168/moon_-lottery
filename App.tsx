import { useMemberBalance } from "./src/lib/useMemberBalance";
import React, { useState, useEffect, useRef } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { ArrowRight, ArrowUpRight, Coins, LogOut, MessageCircle, RefreshCw, Sparkles } from 'lucide-react';
import { getDeviceId, getPointsBalance, addPoints, buildPassportSyncUrl, consumePassportSyncAck, getPendingPassportSync, PointAction } from './pointsSystem';
import { hasSupabaseEnv, supabase } from './src/lib/supabase';
import LuckyWheel from './src/components/LuckyWheel';
import { GreenDialog } from './src/components/gacha/GreenDialog';
import { FORTUNES, JACKPOT_FORTUNE, findSavedFortune, type Fortune } from './src/data/fortunes';
import { sharePullToLine } from './src/lib/liffShare';
import { trackUserEvent } from './src/lib/eventTracker';
import {
  openPassportLogin,
  PASSPORT_AUTH_COMPLETE_EVENT,
  PASSPORT_LOGIN_POPUP_BLOCKED_MESSAGE,
  PASSPORT_LOGIN_POPUP_CLOSED_MESSAGE,
} from './src/lib/authStorage';
import { trackUtmLanding, trackOutboundClick, buildFromUrl, safeGaParams } from './src/lib/crossSiteTracking';
import { resolveEntryFrom, syncAttributionFromUrl } from './src/lib/attribution';
import { KiwimuToaster, kiwimuToast } from '@/components/kiwimu';

// 幸運轉盤先收起來（2026-12-24）：每次花 30 積分、平均拿回約 15，券與印章也還不能用。
// 會員點數開放兌換時（規劃 2027 年 3 月）改回 true，並把 index.html、public/llms.txt、metadata.json、vite.config.ts 的介紹一起補回。
const WHEEL_OPEN: boolean = false;

const trackGtagEvent = (eventName: string, params: Record<string, unknown> = {}) => {
  if (typeof window !== 'undefined' && (window as any).gtag) {
    (window as any).gtag('event', eventName, { site_id: 'gacha', ...safeGaParams(params) });
  }
};

const safeStorageGet = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch (error) {
    console.error(`Failed to read localStorage key: ${key}`, error);
    return null;
  }
};

const safeStorageSet = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch (error) {
    console.error(`Failed to write localStorage key: ${key}`, error);
  }
};

const safeStorageRemove = (key: string) => {
  try {
    localStorage.removeItem(key);
  } catch (error) {
    console.error(`Failed to remove localStorage key: ${key}`, error);
  }
};

const ASSETS = {
  passportUrl: 'https://passport.kiwimu.com',
  heroDesktop: '/assets/gacha-green/hero-desktop-9278df2b7c.webp',
  heroMobile: '/assets/gacha-green/hero-mobile-d7578411bf.webp',
  wheel: '/assets/gacha-green/wheel-800-c8161dc08c.webp',
  blessing: '/assets/gacha-green/blessing-480-a13a3c9d07.webp',
};
const MEMBER_JOURNEY_URL = buildFromUrl(ASSETS.passportUrl, 'gacha_member_return', {
  screen: 'passport', tab: 'journey', journey_mode: 'online',
});
const MEMBER_HOME_URL = buildFromUrl(ASSETS.passportUrl, 'gacha_header', { screen: 'passport', tab: 'hub' });

const POINT_PRIZES = [
  { id: 'bronze', label: '銅球', points: 5, weight: 45, color: 'bg-[#C9A46A]', border: 'border-[#111111]', glow: 'shadow-stone-300' },
  { id: 'silver', label: '銀球', points: 10, weight: 30, color: 'bg-[#E5E5E5]', border: 'border-[#111111]', glow: 'shadow-stone-300' },
  { id: 'gold', label: '金球', points: 25, weight: 15, color: 'bg-[#D4AF37]', border: 'border-[#111111]', glow: 'shadow-stone-300' },
  { id: 'rainbow', label: '青球', points: 50, weight: 5, color: 'bg-[#2A9D8F]', border: 'border-[#111111]', glow: 'shadow-stone-300' },
  { id: 'lucky', label: '黑球', points: 100, weight: 3, color: 'bg-[#111111]', border: 'border-[#D7C678]', glow: 'shadow-amber-200/40' },
  { id: 'jackpot', label: '月光球', points: 200, weight: 2, color: 'bg-[#D7C678]', border: 'border-[#111111]', glow: 'shadow-amber-200/40' },
];


function EventModal({ prize, fortune, totalPoints, onClose, onGoToStore, onShareResult, returnFocusRef }: {
  prize: typeof POINT_PRIZES[0]; fortune: Fortune; totalPoints: number;
  onClose: () => void; onGoToStore: () => void; onShareResult: (message: string) => void;
  returnFocusRef: React.RefObject<HTMLButtonElement | null>;
}) {
  useEffect(() => {
    trackGtagEvent('result_viewed', {
      prize_id: prize.id,
      prize_label: prize.label,
      prize_points: prize.points,
    });
  }, [prize.id, prize.label, prize.points]);
  const [sharing, setSharing] = useState(false);
  const share = async () => {
    if (sharing) return;
    setSharing(true);
    try {
      const result = await sharePullToLine(prize.label, prize.points);
      onShareResult(result.message);
    } catch { onShareResult('暫時無法分享，請稍後再試。'); }
    finally { setSharing(false); }
  };
  return (
    <GreenDialog open onClose={onClose} title="今天的好運" description="這份祝福，今天隨時都能回來看。" returnFocusRef={returnFocusRef}>
      <div className="gacha-fortune">
        <img src={ASSETS.blessing} alt="" width="84" height="100" className="gacha-fortune-mascot" />
        <span className="gacha-tag">{fortune.level} · {prize.label}</span>
        <h3>{fortune.text}</h3>
        <div className="gacha-small-story"><p className="gacha-eyebrow">像這樣的一天</p><p>{fortune.example}</p></div>
        <div className="gacha-small-action"><Sparkles size={18} aria-hidden="true" /><div><strong>今天，試著做一件小事</strong><p>{fortune.action}</p></div></div>
        <div className="gacha-reward-line"><span>今日收下 <strong>+{prize.points} P</strong></span><span>本機餘額 <strong>{totalPoints} P</strong></span></div>
        <p className="gacha-fine-print">積分存在這個裝置，按「查看護照紀錄」可以帶到會員護照，上限請看遊戲說明。</p>
        <div className="gacha-fortune-primary">
          <button type="button" className="gacha-button gacha-button-green" onClick={onClose}>收下今天的祝福 <ArrowRight size={18} aria-hidden="true" /></button>
        </div>
        <div className="gacha-dialog-actions">
          <button type="button" className="gacha-button gacha-button-outline" onClick={share} disabled={sharing}><MessageCircle size={18} aria-hidden="true" />{sharing ? '準備分享中…' : '分享給 LINE 好友'}</button>
          <button type="button" className="gacha-text-button" onClick={onGoToStore}>查看護照紀錄 <ArrowUpRight size={16} aria-hidden="true" /></button>
        </div>
      </div>
    </GreenDialog>
  );
}

export default function App() {
  // Auth State
  const [authUser, setAuthUser] = useState<any>(null);
  const memberBalance = useMemberBalance(supabase, authUser?.id);
  const [authReady, setAuthReady] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);

  useEffect(() => {
    if (!supabase) {
      setAuthUser(null);
      setAuthReady(true);
      return;
    }
    const sb = supabase;

    // 讀取 .kiwimu.com cookie session（跨網域共享）
    sb.auth.getSession().then(({ data: { session }, error }) => {
      if (error) throw error;
      setAuthUser(session?.user ?? null);
      setAuthReady(true);
      if (session?.user) {
        sb.rpc('update_last_seen', { p_site: 'gacha' }).then(() => {});
        trackUserEvent('site_visited', {
          site_id: 'gacha',
          source: 'initial_session',
          path: window.location.pathname,
        });
      }
    }).catch(() => { setAuthReady(true); showTransientToast('暫時無法確認會員狀態，請重新登入。'); });
    const { data: { subscription } } = sb.auth.onAuthStateChange((event, session) => {
      setAuthReady(true);
      setAuthUser(session?.user ?? null);
      if (session?.user && event === 'SIGNED_IN') {
        sb.rpc('update_last_seen', { p_site: 'gacha' }).then(() => {});
        trackUserEvent('site_visited', {
          site_id: 'gacha',
          source: 'auth_session',
          path: window.location.pathname,
        });
      }
    });

    const handlePassportAuthComplete = () => {
      void sb.auth.getSession().then(({ data: { session }, error }) => {
        if (error) throw error;
        setAuthUser(session?.user ?? null);
        if (session?.user) {
          sb.rpc('update_last_seen', { p_site: 'gacha' }).then(() => {});
          trackUserEvent('site_visited', {
            site_id: 'gacha',
            source: 'passport_popup',
            path: window.location.pathname,
          });
        }
      }).catch(() => showTransientToast('會員狀態尚未同步，請再試一次登入。'));
    };
    window.addEventListener(PASSPORT_AUTH_COMPLETE_EVENT, handlePassportAuthComplete);

    return () => {
      window.removeEventListener(PASSPORT_AUTH_COMPLETE_EVENT, handlePassportAuthComplete);
      subscription.unsubscribe();
    };
  }, []);

  const handlePassportLogin = () => {
    if (!authReady || authBusy) return;
    setAuthBusy(true);
    trackOutboundClick('https://passport.kiwimu.com', 'passport_login', {
      entrySurface: 'gacha_header',
      destinationType: 'internal',
    });
    openPassportLogin({
      intent: 'gacha_login',
      onComplete: () => setAuthBusy(false),
      onError: (detail) => {
        setAuthBusy(false);
        console.warn('Passport login did not complete:', detail.message);
        // Only the popup-blocked path actually redirects (authStorage falls back
        // to a full-page login). Broker errors also carry redirectTo, so it can't
        // be used to decide whether to say "going to login".
        showTransientToast(detail.message === PASSPORT_LOGIN_POPUP_BLOCKED_MESSAGE
          ? '正在前往會員中心登入…'
          : detail.message === PASSPORT_LOGIN_POPUP_CLOSED_MESSAGE
            ? PASSPORT_LOGIN_POPUP_CLOSED_MESSAGE
            : '登入尚未完成，請稍後再試一次。');
      },
    });
  };
  const handleSignOut = async () => {
    if (authBusy) return;
    if (!supabase) {
      setAuthUser(null);
      return;
    }

    setAuthBusy(true);
    try {
      const { error } = await supabase.auth.signOut();
      if (error) throw error;
      setAuthUser(null);
      showTransientToast('已登出。');
    } catch (error) {
      console.error('Sign out failed', error);
      showTransientToast('登出尚未完成，請確認網路後再試一次。');
    } finally {
      setAuthBusy(false);
    }
  };

  const [showRules, setShowRules] = useState(false);
  const dailyButtonRef = useRef<HTMLButtonElement>(null);
  const wheelButtonRef = useRef<HTMLButtonElement>(null);
  const rulesButtonRef = useRef<HTMLButtonElement>(null);
  const reduceMotion = useReducedMotion();

  // Wheel State
  const [showWheelModal, setShowWheelModal] = useState(false);

  // Gacha State
  const [showEventModal, setShowEventModal] = useState(false);
  const [isSpinning, setIsSpinning] = useState(false);
  const [resultPrize, setResultPrize] = useState<typeof POINT_PRIZES[0] | null>(null);
  const [resultFortune, setResultFortune] = useState<typeof FORTUNES[0] | null>(null);
  const [isPlayedToday, setIsPlayedToday] = useState(false);
  const [todayResultUnavailable, setTodayResultUnavailable] = useState(false);
  const [totalPoints, setTotalPoints] = useState(0);

  const showTransientToast = (message: string) => {
    kiwimuToast(message);
  };

  // Load state
  useEffect(() => {
    // entry_from：這次著陸的站內入口（原始 query 的 from，或 30 分鐘內的 kw_attr.from）；沒有就不帶。
    // 同樣要讀 __GACHA_INITIAL_SEARCH__，window.location.search 的 from 此時已被拔掉。
    const entryFrom = resolveEntryFrom(window.__GACHA_INITIAL_SEARCH__ ?? window.location.search);
    trackGtagEvent('page_view', {
      page_path: window.location.pathname,
      page_title: document.title,
      ...(entryFrom ? { entry_from: entryFrom } : {}),
    });
    trackUtmLanding();
    // R4: 同步 kw_attr 第一接觸歸因 cookie（from／utm_source），供其他站建單時讀取。
    // 修 BLOCKER：index.html 的 inline script 在 React 掛載前就已經把 from/utm_* 從
    // window.location.search 清掉了，這裡必須讀 __GACHA_INITIAL_SEARCH__（inline script
    // 清除前存下的原始 query string），否則 cookie 永遠寫不進去。
    syncAttributionFromUrl(window.__GACHA_INITIAL_SEARCH__ ?? window.location.search);

    // GA4 duration tracking
    const startTime = Date.now();
    const timer = setInterval(() => {
      const elapsed = Math.floor((Date.now() - startTime) / 1000);
      if ([10, 30, 60, 120, 300].includes(elapsed)) {
        trackGtagEvent('time_on_page', {
          event_category: 'Engagement',
          value: elapsed,
          event_label: `${elapsed}_seconds`,
        });
      }
    }, 1000);

    // Initialize device ID
    getDeviceId();

    // Load points balance
    setTotalPoints(getPointsBalance());

    // Check if played today (use Asia/Taipei YYYY-MM-DD, fallback to legacy locale date so existing same-day spins stay locked)
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(new Date());
    const legacyToday = new Date().toLocaleDateString();
    const lastPlayed = safeStorageGet('moonmoon_gacha_last_played');

    if (lastPlayed === today || lastPlayed === legacyToday) {
      setIsPlayedToday(true);
      setTodayResultUnavailable(false);
      const savedResult = safeStorageGet('moonmoon_gacha_today_result');
      if (savedResult) {
        try {
          const parsed = JSON.parse(savedResult);
          if (parsed.prizeId && parsed.fortuneId) {
            const prize = POINT_PRIZES.find(p => p.id === parsed.prizeId);
            const fortune = findSavedFortune(parsed.fortuneId, parsed.prizeId);
            if (prize && fortune) {
              setResultPrize(prize);
              setResultFortune(fortune);
            } else {
              setTodayResultUnavailable(true);
            }
          } else {
            safeStorageRemove('moonmoon_gacha_today_result');
            setTodayResultUnavailable(true);
          }
        } catch (e) {
          console.warn('Failed to parse saved result, clearing corrupted cache.', e);
          safeStorageRemove('moonmoon_gacha_today_result');
          setTodayResultUnavailable(true);
        }
      } else {
        setTodayResultUnavailable(true);
      }
    }

    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    const processPassportSyncAck = () => {
      const ackTimestamp = consumePassportSyncAck();
      if (ackTimestamp) {
        showTransientToast('會員中心已接收遊戲紀錄；實體兌換尚未開放。');
      }
    };

    processPassportSyncAck();

    const handleFocus = () => processPassportSyncAck();
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        processPassportSyncAck();
      }
    };

    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  const handleGachaClick = () => {
    if (isSpinning) return;

    if (isPlayedToday) {
      if (resultPrize && resultFortune) {
        trackGtagEvent('view_today_result', {
          event_category: 'Interaction',
          event_label: 'View Today\'s Result',
        });
        setShowEventModal(true);
        return;
      }

      if (todayResultUnavailable) {
        showTransientToast('今天已抽過，但今日結果讀取失敗；請重新整理後再查看。');
        return;
      }
    }

    // Start spin
    setIsSpinning(true);
    trackGtagEvent('spin_gacha', {
      event_category: 'Interaction',
      event_label: 'Start Spin',
    });

    // Weighted random selection
    const totalWeight = POINT_PRIZES.reduce((sum, prize) => sum + prize.weight, 0);
    let randomVal = Math.random() * totalWeight;
    let selectedPrize = POINT_PRIZES[0];

    for (const prize of POINT_PRIZES) {
      if (randomVal < prize.weight) {
        selectedPrize = prize;
        break;
      }
      randomVal -= prize.weight;
    }

    // Random fortune
    let randomFortune = FORTUNES[Math.floor(Math.random() * FORTUNES.length)];

    // Jackpot override
    if (selectedPrize.id === 'jackpot') {
      randomFortune = JACKPOT_FORTUNE;
    }

    setResultPrize(selectedPrize);
    setResultFortune(randomFortune);

    // Wait for animation, then show result
    setTimeout(() => {
      setIsSpinning(false);
      setShowEventModal(true);
      setIsPlayedToday(true);
      setTodayResultUnavailable(false);

      // GA4: gacha_drawn — 結果揭曉
      trackGtagEvent('gacha_drawn', {
        prize_id: selectedPrize.id,
        prize_points: selectedPrize.points,
        prize_label: selectedPrize.label,
      });
      trackUserEvent('gacha_played', {
        prize_id: selectedPrize.id,
        prize_label: selectedPrize.label,
        points_earned: selectedPrize.points,
      });

      // Award points
      const newBalance = addPoints(selectedPrize.points, 'gacha_earn', `扭蛋獲得 ${selectedPrize.label}`);
      setTotalPoints(newBalance);
      trackGtagEvent('reward_claimed', {
        reward_name: selectedPrize.label,
      });

      // LIFF-4：廣播積分事件給 Passport（跨站同步）
      document.dispatchEvent(new CustomEvent('kiwimu:points_earned', {
        detail: {
          points: selectedPrize.points,
          action: 'gacha_earn' as PointAction,
          description: `扭蛋獲得 ${selectedPrize.label} +${selectedPrize.points} 積分`,
          source: 'gacha',
        },
        bubbles: true,
      }));

      // GA4 track
      trackGtagEvent('points_earned', {
        event_category: 'Points',
        value: selectedPrize.points,
        event_label: selectedPrize.label,
      });

      // Save today's result using Asia/Taipei date key
      const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(new Date());
      safeStorageSet('moonmoon_gacha_last_played', today);
      safeStorageSet('moonmoon_gacha_today_result', JSON.stringify({
        prizeId: selectedPrize.id,
        fortuneId: randomFortune.id
      }));

    }, 2500);
  };

  const openPassportStore = (label: "Event Modal" | "Bottom Bar") => {
    trackGtagEvent('go_to_passport_store', {
      event_category: 'Conversion',
      event_label: label,
    });

    const pendingSync = getPendingPassportSync();
    const syncUrl = pendingSync
      ? buildPassportSyncUrl(ASSETS.passportUrl, pendingSync.amount, 'gacha', pendingSync.latestTimestamp)
      : ASSETS.passportUrl;
    // R3: 站內跨站連結不用 utm_*，改用單一參數 from=<來源站>_<位置>。
    const url = buildFromUrl(syncUrl, 'gacha_store');

    trackOutboundClick(url, `passport_store:${label}`, {
      entrySurface: 'gacha_store',
      destinationType: 'internal',
    });

    if (pendingSync) {
      showTransientToast('帶你前往會員中心查看遊戲紀錄；實體兌換尚未開放。');
    } else {
      showTransientToast('帶你前往會員中心查看紀錄。');
    }

    // 不能用 'noopener' 特徵：帶它時 window.open 一律回傳 null（規格如此），
    // 就分不出「新分頁開成功」與「被瀏覽器擋下」，結果每次都會同時開新分頁又把目前分頁導走。
    // 改成開啟後把 opener 設為 null；只有真的被擋（回傳 null）才在本頁跳轉。
    const passportWindow = window.open(url, '_blank');
    if (passportWindow) {
      try {
        passportWindow.opener = null;
      } catch {
        // 切斷 opener 只是額外保護，失敗不影響開啟
      }
    } else {
      window.location.href = url;
    }
  };

  const handleGoToStore = () => {
    openPassportStore("Event Modal");
  };

  const handleGoToStoreFromBar = () => {
    openPassportStore("Bottom Bar");
  };

  return (
    <div className="gacha-page">
      <a className="gacha-skip" href="#gacha-main">跳到遊戲內容</a>
      <header className="gacha-local-header gacha-shell">
        <a href="/" className="gacha-wordmark" aria-label="月島遊戲中心首頁">月島<span>・</span>遊戲中心</a>
        <nav aria-label="遊戲中心導覽" className="gacha-local-nav">
          <button type="button" ref={rulesButtonRef} onClick={() => setShowRules(true)}>遊戲說明</button>
          <a href={MEMBER_HOME_URL} onClick={() => trackOutboundClick(MEMBER_HOME_URL, 'member_center', { entrySurface: 'gacha_header', destinationType: 'internal' })}>會員中心</a>
        </nav>
        <div className="gacha-account-tools">
          {authUser && <a className="gacha-balance" href="https://passport.kiwimu.com/?screen=passport&from=gacha_wallet">會員點數 {memberBalance === null ? "查看護照" : `${memberBalance} P`} ↗</a>}
          <div className="gacha-balance" aria-label={`本機遊戲積分 ${totalPoints}`}><Coins size={17} aria-hidden="true" /><span>本機遊戲積分</span><strong>{totalPoints.toLocaleString()}</strong></div>
          {authUser ? <button type="button" className="gacha-auth-button" disabled={authBusy} onClick={handleSignOut} aria-label={authBusy ? '登出中' : '登出'}><LogOut size={16} aria-hidden="true" /><span>{authBusy ? '登出中…' : '登出'}</span></button> : hasSupabaseEnv ? <button type="button" className="gacha-auth-button" disabled={!authReady || authBusy} onClick={handlePassportLogin}>{!authReady ? '確認中…' : authBusy ? '登入中…' : '登入'}</button> : null}
        </div>
      </header>

      <main id="gacha-main" className="gacha-shell" tabIndex={-1}>
        <section className="gacha-hero" aria-labelledby="gacha-title" aria-busy={isSpinning}>
          <motion.picture className="gacha-hero-art" animate={isSpinning && !reduceMotion ? { scale: [1, 1.012, 1], rotate: [0, 0.3, -0.3, 0] } : { scale: 1, rotate: 0 }} transition={{ duration: 1.2, repeat: isSpinning && !reduceMotion ? Infinity : 0 }}>
            <source media="(max-width: 900px)" srcSet={ASSETS.heroMobile} />
            <img src={ASSETS.heroDesktop} width="1942" height="809" fetchPriority="high" alt="深綠搖珠機與 Kiwimu，坐在柔和窗光裡。" />
          </motion.picture>
          <div className="gacha-hero-copy">
            <p className="gacha-eyebrow">每日免費 · 不必登入</p>
            <h1 id="gacha-title">轉出今天的好運。</h1>
            <p className="gacha-hero-description">每天轉一次，收下一份祝福。<br />再帶走一件今天做得到的小事。</p>
            <button type="button" ref={dailyButtonRef} className="gacha-button gacha-button-gold gacha-daily-button" disabled={isSpinning} onClick={handleGachaClick}>
              {isSpinning ? <><RefreshCw size={20} aria-hidden="true" className="gacha-spinner" />好運正在路上…</> : <>{isPlayedToday ? todayResultUnavailable ? '查看今日紀錄' : '看看今天的祝福' : '免費轉一次'}<ArrowRight size={22} aria-hidden="true" /></>}
            </button>
            <p className="gacha-hero-note" role="status">{isSpinning ? '請稍候，搖珠完成後會顯示結果。' : isPlayedToday ? todayResultUnavailable ? '今天已搖過，紀錄暫時無法讀取。' : '今天已收下祝福，明天再來轉一次。' : '今天的祝福與遊戲積分，保留在這個裝置。'}</p>
            {todayResultUnavailable && <button type="button" className="gacha-hero-retry" onClick={() => window.location.reload()}>重新整理紀錄</button>}
          </div>
        </section>

        {Date.now() < Date.parse('2027-02-17T00:00:00+08:00') && <section className="gacha-store-banner" aria-label="門市現場扭蛋活動">
          <img src="/assets/gacha-green/prizes/capsule.webp" alt="" width="64" height="64" loading="lazy" />
          <div>
            <p className="gacha-eyebrow">門市現場活動 · 2026/12/25 至 2027/2/16</p>
            <h2>到安南區門市消費或取貨就能抽甜點</h2>
            <p>跟店員拿今日 4 位驗證碼即可參加（線上搖珠為純祝福，不會抽出實體獎品）。</p>
          </div>
          <a className="gacha-button gacha-button-green" href="/store?from=gacha_home" onClick={() => trackOutboundClick(`${location.origin}/store`, 'store_gacha', { entrySurface: 'gacha_home', destinationType: 'store_gacha' })}>
            前往門市扭蛋 <ArrowRight size={18} aria-hidden="true" />
          </a>
        </section>}

        <section className="gacha-discover" aria-label="再逛一下遊戲中心">
          {WHEEL_OPEN && <div className="gacha-wheel-teaser">
            <img src={ASSETS.wheel} alt="" width="160" height="160" loading="lazy" />
            <div><p className="gacha-eyebrow">想多玩一回時</p><h2>幸運轉盤</h2><p className="gacha-teaser-note">30 本機積分／次 · 券與印章為預覽</p><button type="button" ref={wheelButtonRef} className="gacha-button gacha-button-outline" onClick={() => setShowWheelModal(true)}>先看看轉盤 <ArrowRight size={18} aria-hidden="true" /></button></div>
          </div>}
          <div className="gacha-little-note"><div><p className="gacha-eyebrow">你的月島日常</p><h2>回會員中心</h2><p>查看集章進度，挑下一件想做的小事。</p><a className="gacha-member-return" href={MEMBER_JOURNEY_URL} onClick={() => trackOutboundClick(MEMBER_JOURNEY_URL, 'member_journey', { entrySurface: 'gacha_member_return', destinationType: 'member_journey' })}>查看我的集章 <ArrowUpRight size={16} aria-hidden="true" /></a></div><img src={ASSETS.blessing} alt="" width="90" height="110" loading="lazy" /></div>
        </section>
      </main>

      <footer className="gacha-footer gacha-shell">
        <p>遊戲積分餘額以這個裝置為準，不等於會員護照的積分；實體兌換尚未開放。</p>
        <span className="gacha-footer-brand">MOON ISLAND · KIWIMU</span>
      </footer>

      <GreenDialog open={showRules} onClose={() => setShowRules(false)} title="遊戲說明" description={WHEEL_OPEN ? '先收一份祝福，再決定要不要多玩一回。' : '每天搖一次，收下一份祝福。'} returnFocusRef={rulesButtonRef}>
        <div className="gacha-rules">
          <section><span className="gacha-tag">每日免費</span><h3>今天先收一份祝福</h3><p>不必登入，每天可以免費搖一次。結果包含一份祝福、生活例子、小行動，以及 5–200 本機遊戲積分。</p><p>例如抽到「留一點空白」，可以試著在行程裡留十五分鐘散步。當天再按一次會重看同一份結果，不會再抽或加分。</p><p>每日次數與積分保留在這個瀏覽器；清除紀錄或換裝置後，無法從其他裝置找回。</p></section>
          {WHEEL_OPEN && <section><span className="gacha-tag">每次 30P</span><h3>還想玩，再開轉盤</h3><p>先查看獎品與機率，按下「轉一次」才會使用 30 本機遊戲積分。積分不足時，可以先玩每日免費搖珠；抽到免費機會，下一次便不扣積分。</p><p>券與印章目前為預覽，尚不能折抵、兌換或完成會員集章。</p></section>}
          <details className="gacha-daily-prizes"><summary>查看每日搖珠的機率 <span>6 種小球</span></summary><div className="gacha-prize-list">{POINT_PRIZES.map((prize) => <div key={prize.id}><span>{prize.label}<small>+{prize.points} P</small></span><strong>{prize.weight}%</strong></div>)}</div></details>
          <aside className="gacha-small-action"><Coins size={18} aria-hidden="true" /><div><strong>兩種積分，各自累計</strong><p>這裡顯示的是本機遊戲積分，存在這個瀏覽器；清除瀏覽器資料或換裝置後就找不回來（月島會留一份異動紀錄，但不能用來找回餘額）。按「查看護照紀錄」時，每日搖珠的積分會帶到會員護照（單次最多 400、24 小時內最多 600，超過的部分會作廢），幸運轉盤的積分不會{WHEEL_OPEN ? '' : '（轉盤目前休息中）'}。實體兌換尚未開放，不能將本機餘額當成到店兌換憑證。</p></div></aside>
          <button type="button" className="gacha-button gacha-button-outline" onClick={handleGoToStoreFromBar}>查看護照紀錄 <ArrowUpRight size={18} aria-hidden="true" /></button>
          <button type="button" className="gacha-button gacha-button-green" onClick={() => setShowRules(false)}>我知道了，回到遊戲</button>
        </div>
      </GreenDialog>
      {showEventModal && resultPrize && resultFortune && <EventModal prize={resultPrize} fortune={resultFortune} totalPoints={totalPoints} onClose={() => setShowEventModal(false)} onGoToStore={handleGoToStore} onShareResult={showTransientToast} returnFocusRef={dailyButtonRef} />}
      {WHEEL_OPEN && showWheelModal && <LuckyWheel onClose={() => setShowWheelModal(false)} onPointsChange={setTotalPoints} onToast={showTransientToast} returnFocusRef={wheelButtonRef} dailyButtonRef={dailyButtonRef} onGoToDaily={() => { setShowWheelModal(false); dailyButtonRef.current?.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' }); }} />}
      <KiwimuToaster />
    </div>
  );
}
