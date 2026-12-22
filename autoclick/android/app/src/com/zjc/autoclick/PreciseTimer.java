package com.zjc.autoclick;

/**
 * 精确点火器。
 *
 * 思路：先按"目标时刻 - 8ms"粗睡，最后约 8ms 用自旋对齐到目标时刻，
 * 避免 Handler/Looper 的排队抖动。所有时间都用 {@link U#nowMs()} 这个
 * 全进程一致的单调基准，计划值与实际值可直接相减。
 */
final class PreciseTimer {

    private static final double SPIN_MARGIN_MS = 8.0;

    interface Fire {
        void onFire(long plannedU, double actualU);
    }

    private PreciseTimer() {
    }

    static Thread fireAt(final long plannedU, final Fire fire) {
        Thread t = new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    double now = U.nowMs();
                    while (now < plannedU - SPIN_MARGIN_MS) {
                        long sl = (long) (plannedU - now - SPIN_MARGIN_MS + 2);
                        if (sl > 0) Thread.sleep(sl);
                        now = U.nowMs();
                    }
                    while (U.nowMs() < plannedU) {
                        // 最后几毫秒空转，保证点火时刻贴近计划时刻
                    }
                    fire.onFire(plannedU, U.nowMs());
                } catch (InterruptedException ie) {
                    Thread.currentThread().interrupt();
                }
            }
        }, "fire@" + plannedU);
        t.setDaemon(true);
        t.setPriority(Thread.MAX_PRIORITY);
        t.start();
        return t;
    }

    static void sleepQuiet(long ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException ie) {
            Thread.currentThread().interrupt();
        }
    }
}
