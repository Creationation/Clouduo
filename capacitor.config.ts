import type { CapacitorConfig } from '@capacitor/cli'

/**
 * APK natif pointant sur l'app déployée (même principe que l'app bureau):
 * un déploiement Vercel met à jour le téléphone sans reconstruire l'APK.
 *
 * Comme la WebView charge directement l'URL distante, l'origine de la page
 * est celle du domaine de production. La CORS R2 déjà en place pour ce
 * domaine s'applique donc telle quelle, rien à ajouter côté Cloudflare.
 */
// Build d'essai seulement (émulateur) : CAP_DEV_URL=http://10.0.2.2:5174
// charge le site local au lieu de la production. Jamais utilisé pour l'APK
// livrée.
const devUrl = process.env.CAP_DEV_URL

const config: CapacitorConfig = {
  appId: 'com.creationation.clouduo',
  appName: 'BubuCloud',
  webDir: 'dist',
  server: {
    url: devUrl || 'https://clouduo-puce.vercel.app',
    cleartext: !!devUrl,
    androidScheme: 'https',
    // La navigation reste sur le domaine de l'app; le reste part dans le
    // navigateur du téléphone.
    allowNavigation: devUrl ? ['10.0.2.2'] : ['clouduo-puce.vercel.app'],
  },
  android: {
    // L'app gère elle-même ses zones sûres (safe-area) en CSS.
    adjustMarginsForEdgeToEdge: 'disable',
  },
}

export default config
