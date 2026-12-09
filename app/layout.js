import './cw.css';
import './cw-live.css';
import './hr.css';
import './issue-drawer.css';
import './issue-cards.css';
import './mobile.css';
import './analytics-v2.css';
import './redesign.css';
import './redesign-pages.css';
import './tracker-drawer.css';
import AppHeader from '../components/AppHeader';
import ReportTabs from '../components/ReportTabs';
import PageMotion from '../components/PageMotion';
import InstallApp from '../components/InstallApp';
import WebVitals from '../components/WebVitals';
import { sprite } from '../components/cw/chartlib';
import { Analytics } from '@vercel/analytics/next';
import localFont from 'next/font/local';

const inter = localFont({
  src: './fonts/inter-latin-wght-normal.woff2',
  weight: '400 800',
  style: 'normal',
  variable: '--font-inter',
  display: 'swap',
});

const jetBrainsMono = localFont({
  src: './fonts/jetbrains-mono-latin-wght-normal.woff2',
  weight: '500 600',
  style: 'normal',
  variable: '--font-jetbrains-mono',
  display: 'swap',
});

export const metadata = {
  title: 'CarryBee Issue Escalation Tracker',
  description: 'KAM/MX escalation tracker with zone hub sheets, dashboards and performance analytics',
  icons: {
    icon: [
      { url: '/favicon.ico', sizes: '16x16 32x32 48x48 64x64' },
      { url: '/icons/tab-icon-32.png', sizes: '32x32', type: 'image/png' },
      { url: '/icons/tab-icon-192.png', sizes: '192x192', type: 'image/png' },
    ],
    apple: '/icons/tab-icon-180.png',
  },
  appleWebApp: { capable: true, title: 'CB Tracker', statusBarStyle: 'black-translucent' },
};

export const viewport = { width: 'device-width', initialScale: 1, viewportFit: 'cover', themeColor: '#FFCC00' };

// Registers the service worker that lets Chrome install the tracker as an app.
const swScript = "if('serviceWorker' in navigator){window.addEventListener('load',function(){navigator.serviceWorker.register('/sw.js').catch(function(){});});}";

// Applies the saved theme before first paint. Light is the default; a saved choice (cb-theme) overrides it.
const themeScript = "try{document.documentElement.dataset.theme=localStorage.getItem('cb-theme')==='dark'?'dark':'light'}catch(e){document.documentElement.dataset.theme='light'}";

export default function RootLayout({ children }) {
  return (
    <html lang="en" data-theme="light" className={`${inter.variable} ${jetBrainsMono.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body>
        <WebVitals />
        <Analytics />
        <div dangerouslySetInnerHTML={{ __html: sprite() }} />
        <div className="shell">
          <AppHeader />
          <main className="sheet"><ReportTabs /><PageMotion>{children}</PageMotion></main>
          <footer className="note site-foot">
            <span>CarryBee · Issue ID is the sync key (CB-DD-MM-XXXX) · Times in Asia/Dhaka · Never hard-delete (use Not possible)</span>
            <InstallApp />
          </footer>
        </div>
        <script dangerouslySetInnerHTML={{ __html: swScript }} />
      </body>
    </html>
  );
}
