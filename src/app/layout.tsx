import type { Metadata } from "next";
import { cookies } from "next/headers";
import { Inter } from "next/font/google";
import "./globals.css";
import { RegisterServiceWorker } from "@/components/register-service-worker";
import { CookieConsent } from "@/components/cookie-consent";
import { getLang } from "@/lib/i18n/get-lang";
import { THEME_COOKIE } from "@/lib/theme";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
});

const APP_URL = process.env.NEXTAUTH_URL ?? "http://localhost:3000";
const SITE_TITLE = "DIVA Asso.";
const SITE_DESCRIPTION = "Automated, secure management for traditional tontine (cotisation) savings groups.";

export const metadata: Metadata = {
  metadataBase: new URL(APP_URL),
  title: { default: SITE_TITLE, template: `%s — ${SITE_TITLE}` },
  description: SITE_DESCRIPTION,
  applicationName: "DIVA Asso.",
  manifest: "/manifest.json",
  // iOS Safari's "Add to Home Screen" ignores manifest.json entirely — it
  // reads this meta tag for the label under the home-screen icon.
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "DIVA Asso.",
  },
  icons: {
    icon: [
      { url: "/favicon.ico?v=2", sizes: "any" },
      { url: "/icons/favicon-32.png?v=2", sizes: "32x32", type: "image/png" },
      { url: "/icons/favicon-16.png?v=2", sizes: "16x16", type: "image/png" },
    ],
    apple: "/icons/apple-touch-icon.png?v=2",
  },
  openGraph: {
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    url: "/",
    siteName: SITE_TITLE,
    type: "website",
    // Image itself comes from the opengraph-image.tsx file-convention route
    // at the app root — Next.js wires its <meta> tags in automatically.
  },
  twitter: {
    card: "summary_large_image",
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
  },
};

export default async function RootLayout({ children }: LayoutProps<"/">) {
  const lang = await getLang();
  let isDark = false;
  try {
    const store = await cookies();
    isDark = store.get(THEME_COOKIE)?.value === "dark";
  } catch {
    isDark = false;
  }
  return (
    <html
      lang={lang}
      suppressHydrationWarning
      className={`${inter.variable} h-full antialiased${isDark ? " dark" : ""}`}
    >
      <head>
        {/* Speeds up the icon-font fetch below (DNS+TLS ahead of the actual
            request) — without this, dozens of material-symbols-outlined
            spans across icon-heavy pages (e.g. the admin dashboard) all pop
            in from invisible to their real glyph in the same frame once the
            font finally arrives, forcing a single large layout recompute. */}
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        {/* eslint-disable-next-line @next/next/no-page-custom-font -- App Router layout is the single shared root, unlike pages/_app.js which this rule targets */}
        <link
          href="https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined:wght,FILL@100..700,0..1&display=block"
          rel="stylesheet"
        />
        <meta name="theme-color" content="#003528" />
        <meta name="mobile-web-app-capable" content="yes" />
        <meta name="application-name" content="DIVA Asso" />
        <link rel="apple-touch-icon" href="/icons/icon-192.png?v=2" />
        <script
          dangerouslySetInnerHTML={{
            __html: `
              (function() {
                try {
                  var m = localStorage.getItem('diva_theme');
                  if (m !== 'dark' && m !== 'light') {
                    var cm = document.cookie.match(/(?:^|;\\s*)diva_theme=(dark|light)/);
                    if (cm) m = cm[1];
                  }
                  if (m === 'dark') {
                    document.documentElement.classList.add('dark');
                    document.documentElement.style.colorScheme = 'dark';
                    document.cookie = 'diva_theme=dark; path=/; max-age=31536000; SameSite=Lax';
                  } else if (m === 'light') {
                    document.documentElement.classList.remove('dark');
                    document.documentElement.style.colorScheme = 'light';
                  }
                } catch (e) {}
              })();
              window.__deferredInstallPrompt = null;
              window.addEventListener('beforeinstallprompt', function(e) {
                e.preventDefault();
                window.__deferredInstallPrompt = e;
              });
            `,
          }}
        />
      </head>
      <body className="min-h-full flex flex-col">
        <RegisterServiceWorker />
        {children}
        <CookieConsent lang={lang} />
      </body>
    </html>
  );
}
