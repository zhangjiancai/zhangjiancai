package com.zjc.autoclick;

import java.util.Calendar;
import java.util.Locale;

/**
 * 自定义倒数时间解析。
 *
 * 支持三种写法：
 *   HH:mm:ss.SSS   /  HH:mm:ss  /  HH:mm   -> 下一个该时刻（今天过了就明天）
 *   +N            -> N 秒后
 *   纯数字         -> N 毫秒后
 *
 * 返回距离现在的毫秒数；无法解析返回 -1。
 */
final class Countdown {

    private Countdown() {
    }

    static long delayFrom(String raw) {
        if (raw == null) return -1;
        String s = raw.trim();
        if (s.isEmpty()) return -1;

        if (s.startsWith("+")) {
            try {
                return (long) (Double.parseDouble(s.substring(1)) * 1000);
            } catch (Throwable t) {
                return -1;
            }
        }

        if (s.matches("\\d{1,2}:\\d{1,2}(:\\d{1,2}(\\.\\d{1,3})?)?")) {
            return delayToTimeOfDay(s);
        }

        try {
            return Long.parseLong(s);
        } catch (Throwable t) {
            return -1;
        }
    }

    private static long delayToTimeOfDay(String s) {
        try {
            String[] parts = s.split(":");
            int h = Integer.parseInt(parts[0]);
            int m = Integer.parseInt(parts[1]);
            int sec = 0;
            int ms = 0;
            if (parts.length > 2) {
                String[] sp = parts[2].split("\\.");
                sec = Integer.parseInt(sp[0]);
                if (sp.length > 1) {
                    String frac = (sp[1] + "000").substring(0, 3);
                    ms = Integer.parseInt(frac);
                }
            }
            Calendar c = Calendar.getInstance();
            c.set(Calendar.HOUR_OF_DAY, h);
            c.set(Calendar.MINUTE, m);
            c.set(Calendar.SECOND, sec);
            c.set(Calendar.MILLISECOND, ms);
            long target = c.getTimeInMillis();
            long now = System.currentTimeMillis();
            if (target <= now + 300) target += 24L * 3600L * 1000L;
            return target - now;
        } catch (Throwable t) {
            return -1;
        }
    }

    /** 把 U 基准时刻格式化成 HH:mm:ss.SSS，给界面显示用。 */
    static String clockOf(long uAt) {
        long wall = System.currentTimeMillis() + (uAt - (long) U.nowMs());
        Calendar c = Calendar.getInstance();
        c.setTimeInMillis(wall);
        return String.format(Locale.US, "%02d:%02d:%02d.%03d",
                c.get(Calendar.HOUR_OF_DAY), c.get(Calendar.MINUTE),
                c.get(Calendar.SECOND), c.get(Calendar.MILLISECOND));
    }
}
