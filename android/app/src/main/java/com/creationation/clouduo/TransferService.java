package com.creationation.clouduo;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

import androidx.core.app.NotificationCompat;

/**
 * Service au premier plan pendant les envois et enregistrements.
 *
 * Sans lui, une app quittée (bouton accueil, autre app, écran éteint) passe
 * en « cache » : Android gèle son processus au bout de quelques secondes,
 * puis le tue pour libérer de la mémoire. L'envoi en cours s'arrêtait net et
 * ne reprenait qu'à la réouverture.
 *
 * Avec ce service, le processus reste actif : le code de l'app (qui fait
 * réellement l'envoi) continue de tourner, une notification montre la
 * progression, un verrou processeur et un verrou wifi empêchent le
 * téléphone de couper le réseau ou de s'endormir au milieu d'un fichier.
 *
 * Il ne fait AUCUN transfert lui-même : il garde l'app en vie. Il démarre
 * dès qu'il y a du travail et s'arrête dès que la file est vide.
 */
public class TransferService extends Service {

    static final String CHANNEL = "transfers";
    static final int NOTIF_ID = 4242;
    static final String ACTION_STOP = "com.creationation.clouduo.TRANSFER_STOP";

    private PowerManager.WakeLock cpu;
    private WifiManager.WifiLock wifi;
    private boolean foreground = false;

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            shutdown();
            return START_NOT_STICKY;
        }
        String title = intent != null ? intent.getStringExtra("title") : null;
        String text = intent != null ? intent.getStringExtra("text") : null;
        int progress = intent != null ? intent.getIntExtra("progress", -1) : -1;
        boolean upload = intent == null || intent.getBooleanExtra("upload", true);

        Notification n = build(title, text, progress, upload);
        if (!foreground) {
            ensureChannel();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            } else {
                startForeground(NOTIF_ID, n);
            }
            foreground = true;
            acquireLocks();
        } else {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.notify(NOTIF_ID, n);
        }
        // Pas de redémarrage automatique si Android tue quand même le
        // processus : l'app reprend sa file proprement à la réouverture.
        return START_NOT_STICKY;
    }

    /**
     * App balayée depuis les applis récentes : l'écran de l'app (et donc le
     * code qui envoie) est détruit. On retire la notification au lieu de
     * laisser un « Envoi en cours » figé ; la file reprendra à la réouverture.
     */
    @Override
    public void onTaskRemoved(Intent rootIntent) {
        shutdown();
        super.onTaskRemoved(rootIntent);
    }

    /** Android 15 : un service « dataSync » est borné à 6 h par jour. */
    @Override
    public void onTimeout(int startId, int fgsType) {
        shutdown();
    }

    @Override
    public void onDestroy() {
        releaseLocks();
        super.onDestroy();
    }

    private void shutdown() {
        releaseLocks();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE);
        } else {
            stopForeground(true);
        }
        foreground = false;
        stopSelf();
    }

    private void ensureChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null || nm.getNotificationChannel(CHANNEL) != null) return;
        NotificationChannel ch = new NotificationChannel(
                CHANNEL, "Envois et enregistrements", NotificationManager.IMPORTANCE_LOW);
        ch.setDescription("Progression des transferts BubuCloud");
        ch.setShowBadge(false);
        nm.createNotificationChannel(ch);
    }

    private Notification build(String title, String text, int progress, boolean upload) {
        ensureChannel();
        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent pi = PendingIntent.getActivity(
                this, 0, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        NotificationCompat.Builder b = new NotificationCompat.Builder(this, CHANNEL)
                .setSmallIcon(upload ? android.R.drawable.stat_sys_upload : android.R.drawable.stat_sys_download)
                .setContentTitle(title != null ? title : "BubuCloud")
                .setContentText(text != null ? text : "Transfert en cours")
                .setStyle(new NotificationCompat.BigTextStyle().bigText(text != null ? text : ""))
                .setContentIntent(pi)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setSilent(true)
                .setCategory(NotificationCompat.CATEGORY_PROGRESS)
                .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE);
        if (progress >= 0) b.setProgress(100, Math.min(100, progress), false);
        else b.setProgress(0, 0, true);
        return b.build();
    }

    @SuppressWarnings("deprecation")
    private void acquireLocks() {
        try {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm != null && cpu == null) {
                cpu = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "BubuCloud:transfer");
                cpu.setReferenceCounted(false);
                // Garde-fou : jamais plus de 6 h, même si l'app oublie d'arrêter.
                cpu.acquire(6 * 3600 * 1000L);
            }
            WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            if (wm != null && wifi == null) {
                wifi = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "BubuCloud:transfer");
                wifi.setReferenceCounted(false);
                wifi.acquire();
            }
        } catch (Exception ignored) {
            // Un verrou refusé n'empêche pas le transfert, il le rend juste moins sûr.
        }
    }

    private void releaseLocks() {
        try {
            if (cpu != null && cpu.isHeld()) cpu.release();
        } catch (Exception ignored) {
        }
        try {
            if (wifi != null && wifi.isHeld()) wifi.release();
        } catch (Exception ignored) {
        }
        cpu = null;
        wifi = null;
    }
}
