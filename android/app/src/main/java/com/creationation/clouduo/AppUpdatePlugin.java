package com.creationation.clouduo;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Arrays;

/**
 * Mise à jour de l'application depuis l'application elle-même.
 *
 * Plus besoin de copier un fichier .apk à la main : l'app télécharge la
 * nouvelle version publiée avec le site, vérifie qu'elle est intacte
 * (empreinte SHA-256 annoncée) et qu'elle est signée par la MÊME clé que
 * l'app installée, puis ouvre l'installateur d'Android (un toucher sur
 * « Installer » : Android l'exige toujours pour une app hors Play Store).
 */
@CapacitorPlugin(name = "AppUpdate")
public class AppUpdatePlugin extends Plugin {

    @PluginMethod
    public void info(PluginCall call) {
        try {
            Context ctx = getContext();
            PackageInfo pi = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
            JSObject r = new JSObject();
            r.put("versionCode", Build.VERSION.SDK_INT >= 28 ? pi.getLongVersionCode() : pi.versionCode);
            r.put("versionName", pi.versionName);
            r.put("canInstall", Build.VERSION.SDK_INT < 26 || ctx.getPackageManager().canRequestPackageInstalls());
            call.resolve(r);
        } catch (Exception e) {
            call.reject(e.getMessage());
        }
    }

    /** Ouvre le réglage « Installer des applis inconnues » pour BubuCloud. */
    @PluginMethod
    public void openInstallSettings(PluginCall call) {
        Context ctx = getContext();
        try {
            Intent i = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + ctx.getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(i);
        } catch (Exception ignored) {
        }
        call.resolve();
    }

    @PluginMethod
    public void downloadAndInstall(PluginCall call) {
        final String url = call.getString("url");
        final String sha = call.getString("sha256", "");
        if (url == null || url.isEmpty()) {
            call.reject("adresse manquante");
            return;
        }
        new Thread(() -> {
            Context ctx = getContext();
            File dir = new File(ctx.getCacheDir(), "update");
            dir.mkdirs();
            File apk = new File(dir, "bubucloud.apk");
            HttpURLConnection c = null;
            try {
                c = (HttpURLConnection) new URL(url).openConnection();
                c.setConnectTimeout(30_000);
                c.setReadTimeout(60_000);
                c.setRequestProperty("Cache-Control", "no-cache");
                if (c.getResponseCode() != 200) throw new Exception("téléchargement HTTP " + c.getResponseCode());
                long total = c.getContentLengthLong();
                MessageDigest md = MessageDigest.getInstance("SHA-256");
                try (InputStream in = c.getInputStream(); FileOutputStream out = new FileOutputStream(apk)) {
                    byte[] buf = new byte[256 * 1024];
                    long done = 0;
                    long last = 0;
                    int n;
                    while ((n = in.read(buf)) > 0) {
                        out.write(buf, 0, n);
                        md.update(buf, 0, n);
                        done += n;
                        long now = System.currentTimeMillis();
                        if (now - last > 250) {
                            last = now;
                            JSObject p = new JSObject();
                            p.put("loaded", done);
                            p.put("total", total);
                            notifyListeners("progress", p);
                        }
                    }
                }
                // 1. Fichier intact : l'empreinte doit être celle annoncée.
                StringBuilder sb = new StringBuilder();
                for (byte b : md.digest()) sb.append(String.format("%02x", b));
                if (!sha.isEmpty() && !sha.equalsIgnoreCase(sb.toString())) {
                    apk.delete();
                    throw new Exception("fichier de mise à jour abîmé (empreinte différente)");
                }
                // 2. Même éditeur : la signature doit être celle de l'app installée.
                if (!sameSigner(ctx, apk)) {
                    apk.delete();
                    throw new Exception("mise à jour refusée : signature différente");
                }
                // 3. L'installateur d'Android prend le relais.
                Uri uri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", apk);
                Intent i = new Intent(Intent.ACTION_VIEW);
                i.setDataAndType(uri, "application/vnd.android.package-archive");
                i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                getActivity().runOnUiThread(() -> {
                    try {
                        getActivity().startActivity(i);
                        call.resolve();
                    } catch (Exception e) {
                        call.reject(e.getMessage() != null ? e.getMessage() : "installateur indisponible");
                    }
                });
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "mise à jour impossible");
            } finally {
                if (c != null) c.disconnect();
            }
        }).start();
    }

    @SuppressWarnings("deprecation")
    private boolean sameSigner(Context ctx, File apk) {
        try {
            PackageManager pm = ctx.getPackageManager();
            int flag = Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
            PackageInfo mine = pm.getPackageInfo(ctx.getPackageName(), flag);
            PackageInfo theirs = pm.getPackageArchiveInfo(apk.getAbsolutePath(), flag);
            if (theirs == null || !ctx.getPackageName().equals(theirs.packageName)) return false;
            Signature[] a;
            Signature[] b;
            if (Build.VERSION.SDK_INT >= 28) {
                if (mine.signingInfo == null || theirs.signingInfo == null) return false;
                a = mine.signingInfo.getApkContentsSigners();
                b = theirs.signingInfo.getApkContentsSigners();
            } else {
                a = mine.signatures;
                b = theirs.signatures;
            }
            return a != null && b != null && a.length > 0 && Arrays.equals(a, b);
        } catch (Exception e) {
            return false;
        }
    }
}
