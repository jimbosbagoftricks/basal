package io.github.jimbosbagoftricks.basal;

import java.util.Calendar;
import java.util.GregorianCalendar;
import java.util.Locale;

/** Wire format of iKangtai-built EBT-300 thermometers (advertised as "ThermometerSensor…", firmware 10.x). No Android types, so it is unit tested on the desktop. */
final class Protocol {
    static final int FLAG_CURRENT = 6, FLAG_MORE = 22, FLAG_LAST = 38;

    static final class Reading {
        final double f; final String ts; final boolean clockOk; final boolean last; final int total;
        Reading(double f, String ts, boolean clockOk, boolean last, int total) {
            this.f = f; this.ts = ts; this.clockOk = clockOk; this.last = last; this.total = total;
        }
        String key() { return ts + "|" + f; }
    }

    private Protocol() {}

    static byte[] request() { return frame(0x07, 0xf2, 0x55); }
    /** Tells the thermometer how many records arrived; it may then forget them, so save first. */
    static byte[] acknowledge(int count) { return frame(0x07, 0xf2, count); }
    static byte[] fahrenheit() { return frame(0x06, 0x02, 0xff); }

    private static byte[] frame(int command, int a, int b) {
        return new byte[]{0x5a, (byte) command, 6, (byte) a, (byte) b, -1, -1, -1, (byte) 0xfa};
    }

    static byte[] clock(Calendar now) {
        return new byte[]{0x5a, 3, 6, (byte) (now.get(Calendar.YEAR) % 100), (byte) (now.get(Calendar.MONTH) + 1),
            (byte) now.get(Calendar.DAY_OF_MONTH), (byte) now.get(Calendar.HOUR_OF_DAY), (byte) now.get(Calendar.MINUTE), (byte) 0xfa};
    }

    /** Status byte of a reply to request/acknowledge on 3033, or -1 when the packet is something else. */
    static int replyStatus(byte[] b) {
        return b != null && b.length >= 5 && b[0] == 0x5a && u(b[4]) == 0xf2 ? u(b[3]) : -1;
    }
    static boolean accepted(int status) { return status == 1 || status == 3 || status == 4; }

    /** Returns null for anything that is not a plausible reading. */
    static Reading parse(byte[] b, long nowMillis) {
        if (b == null || b.length < 12) return null;
        int flag = u(b[0]);
        if (flag != FLAG_CURRENT && flag != FLAG_MORE && flag != FLAG_LAST) return null;
        // Whole and hundredths. Sent in Fahrenheit whatever the display shows; convert if a unit ever sends Celsius.
        int hundredths = u(b[3]) * 100 + u(b[4]);
        if (u(b[4]) > 99) return null;
        double f = hundredths >= 6000 ? hundredths / 100.0 : Math.round(hundredths * 1.8 + 3200) / 100.0;
        int year = u(b[5]) | u(b[6]) << 8, month = u(b[7]), day = u(b[8]), hour = u(b[9]), minute = u(b[10]);
        boolean clockOk = false;
        try {
            GregorianCalendar c = new GregorianCalendar(year, month - 1, day, hour, minute);
            c.setLenient(false);
            long t = c.getTimeInMillis();
            clockOk = year >= 2025 && t <= nowMillis + 10 * 60_000L;
        } catch (IllegalArgumentException ignored) { }
        String ts = String.format(Locale.US, "%04d-%02d-%02dT%02d:%02d", year, month, day, hour, minute);
        return new Reading(f, ts, clockOk, flag != FLAG_MORE, u(b[11]));
    }

    static boolean plausible(double f) { return f >= 93 && f <= 106; }
    private static int u(byte b) { return b & 255; }
}
