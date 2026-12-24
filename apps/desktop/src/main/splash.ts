export const SPLASH_WIDTH = 440;
export const SPLASH_HEIGHT = 320;
export const DEFAULT_SPLASH_MIN_MS = 700;

export interface SplashContent {
  appName: string;
  tagline: string;
  logoDataUrl: string;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Pure helper for the minimum time the splash stays up. The shorter override is
 * only honoured under ELS_TEST_MODE so real launches always avoid a quick flash.
 */
export function resolveSplashMinMs(env: Record<string, string | undefined>): number {
  if (env.ELS_TEST_MODE !== '1') return DEFAULT_SPLASH_MIN_MS;
  const raw = env.ELS_TEST_SPLASH_MS;
  if (raw === undefined || raw.trim() === '') return 0;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

/**
 * Self-contained splash page loaded from a data URL. It has no scripts and no
 * network access; the logo is the only embedded resource.
 */
export function buildSplashHtml(content: SplashContent): string {
  const name = escapeHtml(content.appName);
  const tagline = escapeHtml(content.tagline);
  const logo = content.logoDataUrl
    ? `<img class="mark__logo" src="${escapeHtml(content.logoDataUrl)}" alt="" draggable="false" />`
    : `<span class="mark__letter" aria-hidden="true">${name.slice(0, 1)}</span>`;
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${name}</title>
    <style>
      :root { color-scheme: light; }
      html, body { height: 100%; margin: 0; }
      body {
        font-family: 'Segoe UI Variable', 'Segoe UI', system-ui, -apple-system, sans-serif;
        color: #112f36;
        background:
          radial-gradient(circle at 50% 32%, rgba(112, 221, 205, 0.34), transparent 46%),
          linear-gradient(180deg, #f4fcfb 0%, #eff9f8 100%);
        display: flex;
        align-items: center;
        justify-content: center;
        overflow: hidden;
        user-select: none;
        cursor: default;
        -webkit-font-smoothing: antialiased;
      }
      .splash {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 10px;
        padding: 28px 32px;
        text-align: center;
      }
      .mark {
        width: 92px;
        height: 92px;
        border-radius: 28px;
        background: #ffffff;
        box-shadow: 0 18px 44px rgba(17, 47, 54, 0.14);
        display: flex;
        align-items: center;
        justify-content: center;
        margin-bottom: 6px;
        animation: pulse 2s ease-in-out infinite;
      }
      .mark__logo { width: 70px; height: 70px; }
      .mark__letter { font-size: 44px; font-weight: 700; color: #1c7573; letter-spacing: -0.04em; }
      h1 { margin: 0; font-size: 30px; line-height: 1.1; letter-spacing: -0.04em; font-weight: 700; }
      .tagline { margin: 0; font-size: 13px; color: #5b777d; }
      .progress {
        width: 160px;
        height: 4px;
        margin-top: 12px;
        border-radius: 999px;
        background: rgba(28, 117, 115, 0.14);
        overflow: hidden;
      }
      .progress span {
        display: block;
        width: 42%;
        height: 100%;
        border-radius: 999px;
        background: linear-gradient(90deg, #1c7573, #70ddcd);
        animation: slide 1.4s ease-in-out infinite;
      }
      .status { margin: 2px 0 0; font-size: 11.5px; color: #7f989d; }
      @keyframes pulse {
        0%, 100% { transform: scale(1); }
        50% { transform: scale(0.965); }
      }
      @keyframes slide {
        0% { transform: translateX(-130%); }
        100% { transform: translateX(340%); }
      }
      @media (prefers-reduced-motion: reduce) {
        .mark, .progress span { animation: none; }
      }
    </style>
  </head>
  <body>
    <main class="splash" data-testid="splash-screen" role="status" aria-label="${name} is opening">
      <div class="mark">${logo}</div>
      <h1>${name}</h1>
      <p class="tagline">${tagline}</p>
      <div class="progress" aria-hidden="true"><span></span></div>
      <p class="status">Opening your quiet vault…</p>
    </main>
  </body>
</html>
`;
}
