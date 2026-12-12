import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.divaasso.app",
  appName: "DIVA Asso",
  webDir: "mobile-web",
  server: {
    url: "https://divaasso.com",
    cleartext: false,
    androidScheme: "https",
    iosScheme: "https",
    allowNavigation: [
      "divaasso.com",
      "*.divaasso.com",
      "*.supabase.co",
      "checkout.fapshi.com",
      "*.fapshi.com",
    ],
  },
  ios: {
    contentInset: "automatic",
    allowsLinkPreview: false,
    scrollEnabled: true,
    backgroundColor: "#003528",
  },
  android: {
    backgroundColor: "#003528",
    allowMixedContent: false,
    captureInput: true,
    webContentsDebuggingEnabled: false,
  },
  plugins: {
    PushNotifications: {
      presentationOptions: ["badge", "sound", "alert"],
    },
    SplashScreen: {
      launchShowDuration: 1200,
      launchAutoHide: true,
      backgroundColor: "#003528",
      showSpinner: false,
    },
    StatusBar: {
      style: "LIGHT",
      backgroundColor: "#003528",
      overlaysWebView: false,
    },
  },
};

export default config;
