package com.creationation.clouduo;

import android.Manifest;
import android.app.Activity;
import android.app.PendingIntent;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.MediaStore;

import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.IntentSenderRequest;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.content.ContextCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * Galerie du téléphone : libérer de l'espace pour ce qui est déjà dans
 * BubuCloud.
 *
 * Règle absolue : on n'efface JAMAIS un fichier sans être certain qu'il est
 * dans le cloud, octet pour octet. Juste avant la demande d'effacement,
 * pour CHAQUE fichier :
 *   1. on relit le fichier du téléphone et on recalcule son empreinte
 *      SHA-256 : elle doit être exactement celle attendue ;
 *   2. on interroge le stockage du cloud : l'original doit exister et avoir
 *      exactement la même taille.
 * Un seul écart et le fichier est retiré de la liste. Ensuite c'est Android
 * qui affiche SA fenêtre de confirmation avec les fichiers exacts, et les
 * fichiers vont à la corbeille du téléphone (récupérables 30 jours), pas en
 * suppression définitive. Après coup, on relit chaque fichier pour vérifier
 * qu'il est bien passé à la corbeille.
 */
@CapacitorPlugin(name = "Gallery")
public class GalleryPlugin extends Plugin {

    private ActivityResultLauncher<IntentSenderRequest> trashLauncher;
    private ActivityResultLauncher<String[]> permLauncher;
    private PluginCall pendingTrash;
    private List<Uri> pendingUris;
    private JSArray pendingRejected;
    private PluginCall pendingPerm;

    @Override
    public void load() {
        trashLauncher = getBridge().registerForActivityResult(
                new ActivityResultContracts.StartIntentSenderForResult(),
                result -> onTrashResult(result.getResultCode() == Activity.RESULT_OK));
        permLauncher = getBridge().registerForActivityResult(
                new ActivityResultContracts.RequestMultiplePermissions(),
                result -> onPermResult(result));
    }

    // ---------------------------------------------------------------- accès

    private String[] mediaPermissions() {
        if (Build.VERSION.SDK_INT >= 33) {
            return new String[] {Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VIDEO};
        }
        return new String[] {Manifest.permission.READ_EXTERNAL_STORAGE};
    }

    private String access() {
        boolean all = true;
        for (String p : mediaPermissions()) {
            if (ContextCompat.checkSelfPermission(getContext(), p) != PackageManager.PERMISSION_GRANTED) all = false;
        }
        if (all) return "granted";
        if (Build.VERSION.SDK_INT >= 34 && ContextCompat.checkSelfPermission(
                getContext(), "android.permission.READ_MEDIA_VISUAL_USER_SELECTED") == PackageManager.PERMISSION_GRANTED) {
            return "partial";
        }
        return "denied";
    }

    @PluginMethod
    public void status(PluginCall call) {
        JSObject r = new JSObject();
        r.put("supported", Build.VERSION.SDK_INT >= Build.VERSION_CODES.R);
        r.put("access", access());
        call.resolve(r);
    }

    @PluginMethod
    public void requestAccess(PluginCall call) {
        if ("granted".equals(access())) {
            status(call);
            return;
        }
        pendingPerm = call;
        String[] perms = mediaPermissions();
        if (Build.VERSION.SDK_INT >= 34) {
            perms = new String[] {
                Manifest.permission.READ_MEDIA_IMAGES,
                Manifest.permission.READ_MEDIA_VIDEO,
                "android.permission.READ_MEDIA_VISUAL_USER_SELECTED"
            };
        }
        permLauncher.launch(perms);
    }

    private void onPermResult(Map<String, Boolean> result) {
        PluginCall call = pendingPerm;
        pendingPerm = null;
        if (call != null) status(call);
    }

    // ------------------------------------------------------------- inventaire

    private Uri uriFor(int mediaType, long id) {
        Uri base = mediaType == MediaStore.Files.FileColumns.MEDIA_TYPE_VIDEO
                ? MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL)
                : MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL);
        return ContentUris.withAppendedId(base, id);
    }

    /** Photos et vidéos du téléphone, par pages, les plus récentes d'abord. */
    @PluginMethod
    public void list(PluginCall call) {
        final int offset = call.getInt("offset", 0);
        final int limit = call.getInt("limit", 500);
        new Thread(() -> {
            try {
                ContentResolver cr = getContext().getContentResolver();
                Uri files = MediaStore.Files.getContentUri(MediaStore.VOLUME_EXTERNAL);
                String[] proj = {
                    MediaStore.Files.FileColumns._ID,
                    MediaStore.Files.FileColumns.MEDIA_TYPE,
                    MediaStore.MediaColumns.DISPLAY_NAME,
                    MediaStore.MediaColumns.SIZE,
                    MediaStore.MediaColumns.MIME_TYPE,
                    MediaStore.MediaColumns.DATE_TAKEN,
                    MediaStore.MediaColumns.DATE_MODIFIED,
                    MediaStore.MediaColumns.RELATIVE_PATH,
                };
                String sel = MediaStore.Files.FileColumns.MEDIA_TYPE + " IN (?, ?)";
                String[] args = {
                    String.valueOf(MediaStore.Files.FileColumns.MEDIA_TYPE_IMAGE),
                    String.valueOf(MediaStore.Files.FileColumns.MEDIA_TYPE_VIDEO),
                };
                Bundle q = new Bundle();
                q.putString(ContentResolver.QUERY_ARG_SQL_SELECTION, sel);
                q.putStringArray(ContentResolver.QUERY_ARG_SQL_SELECTION_ARGS, args);
                q.putString(ContentResolver.QUERY_ARG_SQL_SORT_ORDER, MediaStore.Files.FileColumns._ID + " DESC");
                q.putInt(ContentResolver.QUERY_ARG_LIMIT, limit);
                q.putInt(ContentResolver.QUERY_ARG_OFFSET, offset);
                JSArray items = new JSArray();
                try (Cursor c = cr.query(files, proj, q, null)) {
                    if (c != null) {
                        while (c.moveToNext()) {
                            long id = c.getLong(0);
                            int type = c.getInt(1);
                            JSObject o = new JSObject();
                            o.put("uri", uriFor(type, id).toString());
                            o.put("id", id);
                            o.put("kind", type == MediaStore.Files.FileColumns.MEDIA_TYPE_VIDEO ? "video" : "photo");
                            o.put("name", c.getString(2));
                            o.put("size", c.getLong(3));
                            o.put("mime", c.getString(4));
                            o.put("taken", c.isNull(5) ? 0 : c.getLong(5));
                            o.put("modified", c.isNull(6) ? 0 : c.getLong(6) * 1000);
                            o.put("path", c.getString(7));
                            items.put(o);
                        }
                    }
                }
                JSObject r = new JSObject();
                r.put("items", items);
                call.resolve(r);
            } catch (Exception e) {
                call.reject(msg(e, "lecture de la galerie impossible"));
            }
        }).start();
    }

    /** Fichiers du téléphone portant ce nom et cette taille (après un envoi). */
    @PluginMethod
    public void findByNameSize(PluginCall call) {
        final JSArray wanted = call.getArray("items", new JSArray());
        new Thread(() -> {
            try {
                ContentResolver cr = getContext().getContentResolver();
                Uri files = MediaStore.Files.getContentUri(MediaStore.VOLUME_EXTERNAL);
                String[] proj = {MediaStore.Files.FileColumns._ID, MediaStore.Files.FileColumns.MEDIA_TYPE};
                JSArray out = new JSArray();
                for (int i = 0; i < wanted.length(); i++) {
                    JSONObject w = wanted.getJSONObject(i);
                    // Nom vide : recherche par taille seule (fichier renommé par
                    // le téléphone). L'empreinte tranchera de toute façon.
                    String name = w.optString("name", "");
                    String sel;
                    String[] args;
                    String types = MediaStore.Files.FileColumns.MEDIA_TYPE + " IN (?, ?)";
                    String img = String.valueOf(MediaStore.Files.FileColumns.MEDIA_TYPE_IMAGE);
                    String vid = String.valueOf(MediaStore.Files.FileColumns.MEDIA_TYPE_VIDEO);
                    if (name.isEmpty()) {
                        sel = MediaStore.MediaColumns.SIZE + " = ? AND " + types;
                        args = new String[] {String.valueOf(w.getLong("size")), img, vid};
                    } else {
                        sel = MediaStore.MediaColumns.DISPLAY_NAME + " = ? AND " + MediaStore.MediaColumns.SIZE + " = ? AND " + types;
                        args = new String[] {name, String.valueOf(w.getLong("size")), img, vid};
                    }
                    try (Cursor c = cr.query(files, proj, sel, args, null)) {
                        if (c == null) continue;
                        while (c.moveToNext()) {
                            JSObject o = new JSObject();
                            o.put("key", w.optString("key"));
                            o.put("uri", uriFor(c.getInt(1), c.getLong(0)).toString());
                            out.put(o);
                        }
                    }
                }
                JSObject r = new JSObject();
                r.put("items", out);
                call.resolve(r);
            } catch (Exception e) {
                call.reject(msg(e, "recherche impossible"));
            }
        }).start();
    }

    // -------------------------------------------------------------- empreinte

    private static class Digest {
        String hash;
        long size;
    }

    private Digest sha256(Uri uri) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        long n = 0;
        try (InputStream in = getContext().getContentResolver().openInputStream(uri)) {
            if (in == null) throw new Exception("fichier illisible");
            byte[] buf = new byte[1 << 20];
            int r;
            while ((r = in.read(buf)) > 0) {
                md.update(buf, 0, r);
                n += r;
            }
        }
        StringBuilder sb = new StringBuilder();
        for (byte b : md.digest()) sb.append(String.format("%02x", b));
        Digest d = new Digest();
        d.hash = sb.toString();
        d.size = n;
        return d;
    }

    /** Empreinte SHA-256 de fichiers du téléphone (même calcul que l'envoi). */
    @PluginMethod
    public void hash(PluginCall call) {
        final JSArray uris = call.getArray("uris", new JSArray());
        new Thread(() -> {
            JSArray out = new JSArray();
            for (int i = 0; i < uris.length(); i++) {
                JSObject o = new JSObject();
                try {
                    String u = uris.getString(i);
                    o.put("uri", u);
                    Digest d = sha256(Uri.parse(u));
                    o.put("hash", d.hash);
                    o.put("size", d.size);
                } catch (Exception e) {
                    o.put("error", msg(e, "illisible"));
                }
                out.put(o);
                JSObject p = new JSObject();
                p.put("done", i + 1);
                p.put("total", uris.length());
                notifyListeners("hashProgress", p);
            }
            JSObject r = new JSObject();
            r.put("items", out);
            call.resolve(r);
        }).start();
    }

    // ------------------------------------------------------------ effacement

    /** Taille de l'original dans le cloud (lecture d'un seul octet). */
    private long remoteSize(String url) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        try {
            c.setRequestProperty("Range", "bytes=0-0");
            c.setConnectTimeout(20_000);
            c.setReadTimeout(20_000);
            int code = c.getResponseCode();
            if (code == 206) {
                String cr = c.getHeaderField("Content-Range"); // bytes 0-0/12345
                if (cr != null && cr.contains("/")) return Long.parseLong(cr.substring(cr.lastIndexOf('/') + 1).trim());
            }
            if (code == 200) return c.getContentLengthLong();
            throw new Exception("cloud HTTP " + code);
        } finally {
            c.disconnect();
        }
    }

    /**
     * items : [{ uri, hash, size, cloudUrl }]
     * Vérifie chaque fichier (empreinte locale + original dans le cloud), puis
     * demande à Android de les mettre à la corbeille, avec sa confirmation.
     */
    @PluginMethod
    public void trash(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            call.reject("Android 11 ou plus récent requis");
            return;
        }
        if (pendingTrash != null) {
            call.reject("un effacement est déjà en cours");
            return;
        }
        final JSArray items = call.getArray("items", new JSArray());
        new Thread(() -> {
            List<Uri> ok = new ArrayList<>();
            JSArray rejected = new JSArray();
            for (int i = 0; i < items.length(); i++) {
                String uri = "";
                try {
                    JSONObject it = items.getJSONObject(i);
                    uri = it.getString("uri");
                    String expected = it.getString("hash");
                    long size = it.getLong("size");
                    Digest d = sha256(Uri.parse(uri));
                    if (!expected.equalsIgnoreCase(d.hash) || d.size != size) {
                        rejected.put(reject(uri, "le fichier du téléphone ne correspond plus à celui du cloud"));
                        continue;
                    }
                    long remote = remoteSize(it.getString("cloudUrl"));
                    if (remote != size) {
                        rejected.put(reject(uri, "original du cloud absent ou de taille différente"));
                        continue;
                    }
                    ok.add(Uri.parse(uri));
                } catch (Exception e) {
                    rejected.put(reject(uri, msg(e, "vérification impossible")));
                }
                JSObject p = new JSObject();
                p.put("done", i + 1);
                p.put("total", items.length());
                notifyListeners("verifyProgress", p);
            }
            if (ok.isEmpty()) {
                JSObject r = new JSObject();
                r.put("confirmed", false);
                r.put("trashed", new JSArray());
                r.put("rejected", rejected);
                r.put("missed", new JSArray());
                call.resolve(r);
                return;
            }
            getActivity().runOnUiThread(() -> {
                try {
                    PendingIntent pi = MediaStore.createTrashRequest(
                            getContext().getContentResolver(), ok, true);
                    pendingTrash = call;
                    pendingUris = ok;
                    pendingRejected = rejected;
                    trashLauncher.launch(new IntentSenderRequest.Builder(pi.getIntentSender()).build());
                } catch (Exception e) {
                    pendingTrash = null;
                    call.reject(msg(e, "demande d'effacement refusée"));
                }
            });
        }).start();
    }

    private JSObject reject(String uri, String why) {
        JSObject o = new JSObject();
        o.put("uri", uri);
        o.put("reason", why);
        return o;
    }

    /** Après la fenêtre d'Android : on vérifie fichier par fichier. */
    private void onTrashResult(boolean confirmed) {
        PluginCall call = pendingTrash;
        List<Uri> uris = pendingUris;
        JSArray rejected = pendingRejected;
        pendingTrash = null;
        pendingUris = null;
        pendingRejected = null;
        if (call == null) return;
        new Thread(() -> {
            JSArray trashed = new JSArray();
            JSArray missed = new JSArray();
            ContentResolver cr = getContext().getContentResolver();
            for (Uri u : uris) {
                boolean gone = false;
                Bundle q = new Bundle();
                q.putInt(MediaStore.QUERY_ARG_MATCH_TRASHED, MediaStore.MATCH_INCLUDE);
                try (Cursor c = cr.query(u, new String[] {MediaStore.MediaColumns.IS_TRASHED}, q, null)) {
                    if (c == null || !c.moveToFirst()) gone = true;
                    else gone = c.getInt(0) == 1;
                } catch (Exception e) {
                    gone = true;
                }
                if (gone) trashed.put(u.toString());
                else missed.put(u.toString());
            }
            JSObject r = new JSObject();
            r.put("confirmed", confirmed);
            r.put("trashed", trashed);
            r.put("missed", missed);
            r.put("rejected", rejected == null ? new JSArray() : rejected);
            call.resolve(r);
        }).start();
    }

    private static String msg(Exception e, String fallback) {
        return e.getMessage() != null ? e.getMessage() : fallback;
    }
}
