import path from 'path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

import type { Connect } from 'vite'

// /store/rules 要有自己的標題與分享預覽。LINE／IG 爬蟲不執行 JS，只讀伺服器回傳的原始 HTML，
// 所以在 build 時由 store.html 換掉 store-meta 區塊，另外輸出 store-rules.html（vercel.json 的 rewrite 指到它）。
// 文案只用規則頁既有事實，不寫日期（日期由 API 提供）。
const RULES_DESCRIPTION = '月島每日一抽玩法與規則：當天有消費或取貨，不限金額，每人每天一次。獎項與機率、期末抽獎、額外好禮和活動須知都在這裡。'
const RULES_TITLE = '玩法與規則｜月島每日一抽｜月島甜點'
const storeMetaBlock = /<!-- store-meta:start[\s\S]*?<!-- store-meta:end -->/
function toRulesHtml(html: string) {
  return html
    .replace(/<title>[^<]*<\/title>/, `<title>${RULES_TITLE}</title>`)
    .replace(/(<meta name="description" content=")[^"]*(">)/, `$1${RULES_DESCRIPTION}$2`)
    .replace(/(<meta property="og:url" content=")[^"]*(">)/, '$1https://gacha.kiwimu.com/store/rules$2')
    .replace(/(<meta property="og:title" content=")[^"]*(">)/, `$1${RULES_TITLE}$2`)
    .replace(/(<meta name="twitter:title" content=")[^"]*(">)/, `$1${RULES_TITLE}$2`)
    .replace(/(<meta property="og:description" content=")[^"]*(">)/, `$1${RULES_DESCRIPTION}$2`)
    .replace(/(<meta name="twitter:description" content=")[^"]*(">)/, `$1${RULES_DESCRIPTION}$2`)
}

const storeRoute: Connect.NextHandleFunction = (req, _res, next) => {
  if (/^\/store(?:\/(rules|staff|r))?\/?(?:\?|$)/.test(req.url ?? '')) req.url = '/store.html'
  next()
}

export default defineConfig(() => {
  return {
    server: {
      port: 3000,
      host: '0.0.0.0',
    },
    build: {
      // Vite 8 預設只支援 iOS 16.4 以上：會把 max-width 斷點改寫成 (width<=799px)，舊 iPhone 讀不懂，手機版面整段失效。
      target: ['es2020', 'chrome87', 'edge88', 'firefox78', 'safari14'],
      rollupOptions: {
        input: ['index.html', 'store.html'],
        output: {
          manualChunks(id) {
            if (!id.includes('node_modules')) return
            if (id.includes('@supabase')) return 'supabase'
            // @line/liff 不放進手動分組：分組會讓入口 chunk 靜態 import 它，SDK 就回到首屏。
            // 交給動態 import() 自然切出獨立 chunk（見 guard-liff-lazy-loading）。
            if (id.includes('framer-motion')) return 'motion'
            if (
              id.includes('/react/') ||
              id.includes('/react-dom/') ||
              id.includes('scheduler')
            ) {
              return 'react-vendor'
            }
            return undefined
          },
        },
      },
    },
    plugins: [
      {
        name: 'store-rules-html',
        transformIndexHtml: {
          order: 'post',
          handler(html, ctx) {
            // dev／preview：/store/rules 被改寫成 /store.html，用原始網址判斷。
            if (ctx.originalUrl && /^\/store\/rules\/?(?:\?|$)/.test(ctx.originalUrl)) return toRulesHtml(html)
            return html
          },
        },
        generateBundle: {
          // 等 Vite 自己的 html 外掛先把 store.html 放進 bundle。
          order: 'post',
          handler(_options, bundle) {
            const store = bundle['store.html']
            if (!store || store.type !== 'asset') this.error('找不到 store.html，無法產生 store-rules.html')
            const html = String(store.source)
            if (!storeMetaBlock.test(html)) this.error('store.html 缺少 store-meta 區塊')
            this.emitFile({ type: 'asset', fileName: 'store-rules.html', source: toRulesHtml(html) })
          },
        },
      },
      {
        name: 'store-pages',
        configureServer(server) { server.middlewares.use(storeRoute) },
        configurePreviewServer(server) { server.middlewares.use(storeRoute) },
      },
      tailwindcss(),
      react(),
      {
        name: 'guard-liff-lazy-loading',
        apply: 'build',
        generateBundle(_options, bundle) {
          // 每次 build 都檢查：從入口 chunk 靜態可達的 chunk 裡不能出現 LINE SDK。
          // manualChunks 的共用分組可能讓 SDK 悄悄回到首屏。
          const visited = new Set<string>();
          const visit = (fileName: string) => {
            if (visited.has(fileName)) return;
            visited.add(fileName);
            const chunk = bundle[fileName];
            if (!chunk || chunk.type !== 'chunk') return;
            if (chunk.code.includes('LIFF_STORE:')) {
              this.error(`LINE SDK must remain lazy: ${fileName}`);
            }
            chunk.imports.forEach(visit);
          };
          Object.values(bundle).forEach((chunk) => {
            if (chunk.type === 'chunk' && chunk.isEntry) visit(chunk.fileName);
          });
        },
      },
      VitePWA({
        registerType: 'prompt',
        injectRegister: false,
        // 圖示由 workbox.globPatterns（png）預快取一次；關掉外掛另外把 manifest 圖示、includeAssets 再加一次的行為，
        // 否則 precache 清單裡每張圖示會出現兩次（revision 相同，只是白白變大）。
        includeManifestIcons: false,
        manifest: {
          name: '月島・遊戲中心',
          short_name: '月島遊戲中心',
          description: '每天免費收下一份 Kiwimu 祝福，也可以用本機遊戲積分參與幸運轉盤。券與印章為預覽，實體兌換尚未開放。',
          theme_color: '#1F2F1F',
          background_color: '#F5F0E8',
          display: 'standalone',
          orientation: 'portrait',
          start_url: '/',
          scope: '/',
          lang: 'zh-TW',
          icons: [
            {
              src: '/icons/pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
            },
            {
              src: '/icons/pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
            },
            {
              src: '/icons/pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          clientsClaim: true,
          importScripts: ['/pwa-retire-member-cache.js'],
          navigateFallback: '/',
          navigateFallbackDenylist: [/^\/store(?:[/?]|$)/, /^\/api\//],
          globIgnores: ['store.html', 'store-rules.html'],
          globPatterns: ['**/*.{css,js,html,svg,png,jpg,ico,txt,woff2}'],
          runtimeCaching: [
            {
              urlPattern: /^https:\/\/.*\.supabase\.co\/.*/i,
              // 會員與驗證回應不使用跨帳號的離線快取。
              handler: 'NetworkOnly',
            },
            {
              urlPattern: /\.(?:png|jpg|jpeg|svg|gif|webp)$/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'image-cache',
                expiration: { maxEntries: 100, maxAgeSeconds: 86400 * 30 },
              },
            },
          ],
        },
        devOptions: {
          enabled: false,
        },
      }),
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src'),
      }
    }
  };
});
