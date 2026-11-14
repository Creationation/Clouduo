package com.creationation.clouduo;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;

import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Pont entre l'app et TransferService.
 *
 * start / update : démarre le service (ou met à jour sa notification) avec
 * un titre, un texte et un pourcentage. stop : l'arrête.
 * status / openBatterySettings : savoir si Android peut encore « optimiser »
 * (couper) l'app en arrière-plan, et ouvrir le réglage qui l'en empêche.
 */
@CapacitorPlugin(name = "BackgroundWork")
public class BackgroundWorkPlugin extends Plugin {

    private boolean askedNotif = false;

    @PluginMethod
    public void start(PluginCall call) {
        askNotificationPermission();
        Context ctx = getContext();
        Intent i = new Intent(ctx, TransferService.class);
        i.putExtra("title", call.getString("title", "BubuCloud"));
        i.putExtra("text", call.getString("text", ""));
        i.putExtra("progress", call.getInt("progress", -1));
        i.putExtra("upload", call.getBoolean("upload", true));
        try {
            ContextCompat.startForegroundService(ctx, i);
            call.resolve();
        } catch (Exception e) {
            // Android 12+ refuse un démarrage depuis l'arrière-plan : l'app le
            // relancera dès qu'elle revient au premier plan.
            call.reject(e.getMessage() != null ? e.getMessage() : "service refusé");
        }
    }

    @PluginMethod
    public void update(PluginCall call) {
        start(call);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        Context ctx = getContext();
        Intent i = new Intent(ctx, TransferService.class);
        i.setAction(TransferService.ACTION_STOP);
        try {
            ctx.startService(i);
        } catch (Exception ignored) {
            ctx.stopService(new Intent(ctx, TransferService.class));
        }
        call.resolve();
    }

    @PluginMethod
    public void status(PluginCall call) {
        Context ctx = getContext();
        JSObject r = new JSObject();
        boolean unrestricted = true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
            unrestricted = pm != null && pm.isIgnoringBatteryOptimizations(ctx.getPackageName());
        }
        boolean notif = Build.VERSION.SDK_INT < 33
                || ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS)
                == PackageManager.PERMISSION_GRANTED;
        r.put("unrestricted", unrestricted);
        r.put("notifications", notif);
        call.resolve(r);
    }

    /** Ouvre la demande « ne pas optimiser la batterie » pour BubuCloud. */
    @PluginMethod
    public void openBatterySettings(PluginCall call) {
        Context ctx = getContext();
        try {
            Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
            i.setData(Uri.parse("package:" + ctx.getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(i);
        } catch (Exception e) {
            Intent i = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(i);
        }
        call.resolve();
    }

    private void askNotificationPermission() {
        if (askedNotif || Build.VERSION.SDK_INT < 33 || getActivity() == null) return;
        askedNotif = true;
        if (ContextCompat.checkSelfPermission(getContext(), Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(
                    getActivity(), new String[] {Manifest.permission.POST_NOTIFICATIONS}, 4243);
        }
    }
}
