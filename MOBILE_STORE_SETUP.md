# Guide de publication — Google Play & App Store (DIVA Asso)

Tout le code mobile (**Capacitor**, **Sign in with Apple**, **Google Sign-In natif**, **Notifications Push natives FCM/APNs**, **Face ID natif**, **Associated Domains `.well-known`** et **Politique de confidentialité**) est déjà prêt dans le projet.

---

## 1. Variables d'environnement à activer sur Vercel (quand vos comptes seront prêts)

| Variable Vercel | Usage | Valeur exemple |
|---|---|---|
| `APPLE_TEAM_ID` | Active Face ID / Universal Links (`/.well-known/apple-app-site-association`) | `ABCDE12345` (10 caractères) |
| `MOBILE_BUNDLE_ID` | Bundle ID iOS (défaut `com.divaasso.app`) | `com.divaasso.app` |
| `NEXT_PUBLIC_APPLE_SIGNIN_ENABLED` | Affiche aussi le bouton « Continuer avec Apple » sur le web | `true` |
| `NEXT_PUBLIC_APPLE_CLIENT_ID` | Services ID Apple | `com.divaasso.web` |
| `NEXT_PUBLIC_GOOGLE_WEB_CLIENT_ID` | OAuth Client ID Web (Google Cloud) | `xxx.apps.googleusercontent.com` |
| `NEXT_PUBLIC_GOOGLE_IOS_CLIENT_ID` | OAuth Client ID iOS (Google Cloud) | `yyy.apps.googleusercontent.com` |
| `ANDROID_PACKAGE_NAME` | Package Android (défaut `com.divaasso.app`) | `com.divaasso.app` |
| `ANDROID_SHA256_FINGERPRINTS` | Empreinte SHA-256 Play App Signing (`/.well-known/assetlinks.json`) | `AA:BB:CC:...` |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | Compte de service Firebase pour les Push natifs iOS & Android | JSON complet sur 1 ligne |

---

## 2. Configuration Supabase Dashboard (Authentication → Providers)

1. **Google** : ajouter `NEXT_PUBLIC_GOOGLE_IOS_CLIENT_ID` dans **Authorized Client IDs**.
2. **Apple** : activer le provider Apple avec votre **Services ID**, **Team ID**, **Key ID** et le secret généré depuis votre clé `.p8`.
3. **URL de redirection autorisée** : `https://divaasso.com/auth/callback`.

---

## 3. Compilation Android (sur votre PC Windows)

1. Installer **Android Studio** (gratuit) sur Windows.
2. Ajouter `google-services.json` (téléchargé depuis Firebase Console) dans `android/app/google-services.json`.
3. Exécuter :
   ```powershell
   npm run mobile:sync
   npm run mobile:android
   ```
4. Dans Android Studio : **Build → Generate Signed App Bundle / APK → Android App Bundle (`.aab`)**, puis téléverser le `.aab` sur **Google Play Console**.

---

## 4. Compilation iPhone (sans Mac, via Codemagic)

1. Créer un compte gratuit sur **codemagic.io** et connecter le dépôt GitHub `TDVP17/Diva-association`.
2. Ajouter `GoogleService-Info.plist` (depuis Firebase Console) dans `ios/App/App/`.
3. Connecter votre clé API **App Store Connect** dans Codemagic sous le nom `codemagic_asc`.
4. Lancer le workflow **`ios-release`** défini dans `codemagic.yaml` : il compile l'app sur un Mac cloud et l'envoie directement sur **TestFlight** puis **App Store Connect**.

---

## 5. Liens légaux prêts pour les fiches stores

- **Politique de confidentialité** : `https://divaasso.com/privacy-policy` (et alias `https://divaasso.com/confidentialite`)
- **Conditions d'utilisation** : `https://divaasso.com/terms-of-service`
- **Suppression de compte dans l'app** : intégrée dans **Profil → Supprimer mon compte** (conforme Apple 5.1.1(v) et Google Play).
