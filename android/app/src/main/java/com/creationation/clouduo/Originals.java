package com.creationation.clouduo;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.MediaStore;

import androidx.core.content.ContextCompat;

import java.io.InputStream;

/**
 * Lire une photo ou une vidéo OCTET POUR OCTET, position GPS comprise.
 *
 * Depuis Android 10, une app qui lit la galerie reçoit par défaut une copie
 * dont la position GPS est effacée (remplacée par des zéros, même taille).
 * Pour obtenir l'original il faut l'autorisation ACCESS_MEDIA_LOCATION ET
 * demander explicitement l'original (MediaStore.setRequireOriginal). Sans
 * ça, BubuCloud stockait des photos sans leur lieu.
 *
 * En cas de refus (autorisation absente, fournisseur qui ne le permet pas),
 * on retombe sur la lecture normale : l'envoi n'est jamais bloqué.
 */
final class Originals {
    private Originals() {}

    static boolean canReadLocation(Context ctx) {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                && ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_MEDIA_LOCATION)
                        == PackageManager.PERMISSION_GRANTED;
    }

    /** Vrai si l'URI vient de la galerie d'Android (MediaStore). */
    static boolean isMedia(Uri uri) {
        return uri != null && MediaStore.AUTHORITY.equals(uri.getAuthority());
    }

    /** Ouvre l'original si possible, sinon la lecture normale. */
    static InputStream open(Context ctx, Uri uri) throws Exception {
        if (isMedia(uri) && canReadLocation(ctx)) {
            try {
                InputStream in = ctx.getContentResolver().openInputStream(MediaStore.setRequireOriginal(uri));
                if (in != null) return in;
            } catch (Exception ignored) {
                // Original refusé : lecture normale ci-dessous.
            }
        }
        return ctx.getContentResolver().openInputStream(uri);
    }

    /** Ouvre l'original UNIQUEMENT (null si impossible). */
    static InputStream openOriginalOnly(Context ctx, Uri uri) {
        if (!isMedia(uri) || !canReadLocation(ctx)) return null;
        try {
            return ctx.getContentResolver().openInputStream(MediaStore.setRequireOriginal(uri));
        } catch (Exception e) {
            return null;
        }
    }
}
