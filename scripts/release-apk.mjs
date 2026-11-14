// Publie l'APK construite sur le site, pour la mise a jour depuis l'app.
//
//   npm run build && npx cap sync android
//   (cd android && ./gradlew assembleRelease)
//   node scripts/release-apk.mjs "Notes de version"
//
// Copie android/app/build/outputs/apk/release/app-release.apk vers
// public/app/BubuCloud-<version>.apk (en retirant les anciennes) et ecrit
// public/app/version.json avec l'empreinte SHA-256 : l'app refuse un
// fichier dont l'empreinte ne correspond pas.
import { createHash } from 'crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'

const gradle = readFileSync('android/app/build.gradle', 'utf8')
const versionCode = Number(gradle.match(/versionCode\s+(\d+)/)?.[1])
const versionName = gradle.match(/versionName\s+"([^"]+)"/)?.[1]
const src = 'android/app/build/outputs/apk/release/app-release.apk'
if (!versionCode || !versionName || !existsSync(src)) {
  console.error('APK ou version introuvable')
  process.exit(1)
}
mkdirSync('public/app', { recursive: true })
for (const f of readdirSync('public/app')) if (f.endsWith('.apk')) rmSync(`public/app/${f}`)
const name = `BubuCloud-${versionName}.apk`
copyFileSync(src, `public/app/${name}`)
const sha256 = createHash('sha256').update(readFileSync(src)).digest('hex')
const notes = process.argv[2] || ''
writeFileSync(
  'public/app/version.json',
  JSON.stringify({ versionCode, versionName, apk: `/app/${name}`, sha256, notes }, null, 2) + '\n',
)
console.log(`publie: ${name} (versionCode ${versionCode}) ${sha256.slice(0, 12)}`)
