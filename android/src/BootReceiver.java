package io.github.jimbosbagoftricks.basal;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import java.util.Calendar;

/** Resumes listening after a restart, an app update, or at the evening check. */
public final class BootReceiver extends BroadcastReceiver {
    static final String EVENING = "io.github.jimbosbagoftricks.basal.EVENING";
    private static final int EVENING_HOUR = 21;

    /** One check a day, before bed: restarts listening if Android stopped it and repeats any warning. */
    static void scheduleEvening(Context context) {
        Calendar next = Calendar.getInstance();
        next.set(Calendar.HOUR_OF_DAY, EVENING_HOUR); next.set(Calendar.MINUTE, 0); next.set(Calendar.SECOND, 0);
        if (next.getTimeInMillis() <= System.currentTimeMillis() + 60_000) next.add(Calendar.DAY_OF_MONTH, 1);
        PendingIntent check = PendingIntent.getBroadcast(context, 1, new Intent(context, BootReceiver.class).setAction(EVENING),
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        context.getSystemService(AlarmManager.class).setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, next.getTimeInMillis(), check);
    }

    @Override public void onReceive(Context context, Intent intent) {
        String action = intent.getAction();
        if (Intent.ACTION_BOOT_COMPLETED.equals(action) || Intent.ACTION_MY_PACKAGE_REPLACED.equals(action) || EVENING.equals(action)) ThermometerService.startIfEnabled(context);
    }
}
