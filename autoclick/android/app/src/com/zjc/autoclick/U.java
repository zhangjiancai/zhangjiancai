package com.zjc.autoclick;

import android.content.Context;
import android.util.Log;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Locale;

/**
 * 共享工具：单调高精度墙钟 + 统一日志。
 *
 * 计时约定：全进程（控制台 / 靶子 / 无障碍服务同进程）统一用 {@link #nowMs()}，
 * 它是 BASE_WALL + 自启动以来的单调纳秒，分辨率亚毫秒，不受系统改时间影响。
 * 计划时刻与实际时刻都用这一基准，因此可以直接相减得到真实偏差。
 */
final class U {

    static final String TAG_SVC = "AutoclickSvc";
    static final String TAG_TGT = "AutoclickTarget";
    static final String TAG_UI = "AutoclickUI";

    private static final long BASE_WALL = System.currentTimeMillis();
    private static final long BASE_NANO = System.nanoTime();

    private static final Object LOCK = new Object();
    private static File logFile;
    private static FileOutputStream logStream;

    private U() {
    }

    /** 单调高精度墙钟（毫秒，亚毫秒分辨率），全进程一致。 */
    static double nowMs() {
        return BASE_WALL + (System.nanoTime() - BASE_NANO) / 1_000_000.0;
    }

    static String f1(double v) {
        return String.format(Locale.US, "%.1f", v);
    }

    static String fmt(String pattern, Object... args) {
        return String.format(Locale.US, pattern, args);
    }

    static void setLogFile(Context ctx) {
        synchronized (LOCK) {
            closeStream();
            try {
                File dir = ctx.getExternalFilesDir(null);
                if (dir == null) dir = ctx.getFilesDir();
                logFile = new File(dir, "run.log");
            } catch (Throwable t) {
                Log.w(TAG_UI, "setLogFile: " + t);
            }
        }
    }

    private static void closeStream() {
        if (logStream != null) {
            try {
                logStream.close();
            } catch (IOException ignored) {
            }
            logStream = null;
        }
    }

    /** 只在还没有日志目标时初始化，避免服务连接时把已有日志截断。 */
    static void ensureLog(Context ctx) {
        synchronized (LOCK) {
            if (logFile == null) setLogFile(ctx);
        }
    }

    static void truncateLog(Context ctx) {
        setLogFile(ctx);
        synchronized (LOCK) {
            try {
                logStream = new FileOutputStream(logFile, false);
                logStream.write(new byte[0]);
                logStream.flush();
            } catch (Throwable e) {
                Log.w(TAG_UI, "truncateLog: " + e);
            }
        }
        log("META", "==== run start ====");
    }

    static void log(String tag, String msg) {
        Log.i(tag, msg);
        synchronized (LOCK) {
            if (logFile == null) return;
            try {
                if (logStream == null) logStream = new FileOutputStream(logFile, true);
                logStream.write((f1(nowMs()) + " " + tag + " " + msg + "\n").getBytes(StandardCharsets.UTF_8));
                logStream.flush();
            } catch (IOException e) {
                Log.w(TAG_UI, "log write: " + e);
                closeStream();
            }
        }
    }
}
