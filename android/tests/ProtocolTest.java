package io.github.jimbosbagoftricks.basal;

import java.util.Arrays;
import java.util.GregorianCalendar;

public class ProtocolTest {
    static void check(boolean ok, String what) { if (!ok) throw new AssertionError(what); System.out.println("ok  " + what); }
    static byte[] hex(String s) {
        String[] p = s.split(" "); byte[] b = new byte[p.length];
        for (int i = 0; i < p.length; i++) b[i] = (byte) Integer.parseInt(p[i], 16);
        return b;
    }
    public static void main(String[] a) {
        long now = new GregorianCalendar(2026, 11, 26, 20, 30).getTimeInMillis();
        // Captured from a real unit whose display read 36.66 C.
        Protocol.Reading r = Protocol.parse(hex("26 fe 00 61 62 df 07 01 01 0c 03 01"), now);
        check(r.f == 97.98 && r.last && r.total == 1, "captured last record is 97.98 F");
        check(!r.clockOk && r.ts.equals("2015-01-01T12:03"), "unset clock is detected");
        r = Protocol.parse(hex("16 fe 00 61 62 df 07 01 01 0c 03 02"), now);
        check(!r.last && r.total == 2, "captured first-of-two record");
        r = Protocol.parse(hex("26 fe 00 62 22 ea 07 0c 1a 06 1e 01"), now);
        check(r.f == 98.34 && r.clockOk && r.ts.equals("2026-12-26T06:30"), "dated reading");
        check(!Protocol.parse(hex("26 fe 00 62 22 ea 07 0c 1b 06 1e 01"), now).clockOk, "future date is not trusted");
        check(!Protocol.parse(hex("26 fe 00 62 22 ea 07 0d 28 06 1e 01"), now).clockOk, "impossible date is not trusted");
        check(Protocol.parse(hex("26 fe 00 24 42 ea 07 0c 1a 06 1e 01"), now).f == 97.99, "Celsius is converted");
        check(Protocol.parse(hex("26 fe 00"), now) == null && Protocol.parse(new byte[12], now) == null, "junk is rejected");
        check(Arrays.equals(Protocol.request(), hex("5a 07 06 f2 55 ff ff ff fa")), "request bytes");
        check(Arrays.equals(Protocol.fahrenheit(), hex("5a 06 06 02 ff ff ff ff fa")), "Fahrenheit bytes");
        check(Arrays.equals(Protocol.clock(new GregorianCalendar(2026, 11, 26, 20, 14)), hex("5a 03 06 1a 0c 1a 14 0e fa")), "clock bytes");
        check(Protocol.replyStatus(hex("5a 07 06 02 f2 ff ff ff fa")) == 2 && !Protocol.accepted(2), "captured refusal");
        check(Protocol.replyStatus(hex("5a 07 06 50 fe ff ff ff fa")) == -1, "battery reply is ignored");
    }
}
