package com.zjc.autoclick;

import android.content.Context;
import android.content.Intent;
import android.os.Handler;
import android.os.Looper;

import java.util.Locale;

/**
 * 一轮编排：等服务就绪 -> 拉起目标（靶子页或第三方 App）-> 让服务按绝对时刻开火。
 *
 * 冷启动时无障碍服务要几秒才连上，所以先等它，避免第一次点击落在错误的时刻。
 */
final class Runner {

    private static final long SERVICE_WAIT_MS = 10000;

    private Runner() {
    }

    /** 自测：打开靶子页，再让服务点它。 */
    static void launch(final Context ctx, final ClickService.Plan plan,
                       final int targetMode, final long fireInMs) {
        waitForService(ctx, plan, targetMode, fireInMs, 0);
    }

    /** 真实使用：拉起第三方 App，服务只负责在它前台时点。 */
    static void launchTarget(final Context ctx, final ClickService.Plan plan, final long fireInMs) {
        waitForService(ctx, plan, -1, fireInMs, 0);
    }

    private static void waitForService(final Context ctx, final ClickService.Plan plan,
                                       final int targetMode, final long fireInMs, final long waited) {
        if (ClickService.INSTANCE != null) {
            if (targetMode < 0) doLaunchTarget(ctx, plan, fireInMs);
            else doLaunchSelf(ctx, plan, targetMode, fireInMs);
            return;
        }
        if (waited >= SERVICE_WAIT_MS) {
            U.log(U.TAG_UI, "SVC_MISSING waited=" + waited);
            return;
        }
        if (waited == 0) U.log(U.TAG_UI, "WAIT_SERVICE");
        new Handler(Looper.getMainLooper()).postDelayed(new Runnable() {
            @Override
            public void run() {
                waitForService(ctx, plan, targetMode, fireInMs, waited + 200);
            }
        }, 200);
    }

    private static void doLaunchSelf(Context ctx, ClickService.Plan plan, int targetMode, long fireInMs) {
        final long fireAt = (long) U.nowMs() + Math.max(500, fireInMs);
        plan.clickAt = fireAt;

        Intent ti = new Intent(ctx, TargetActivity.class);
        ti.putExtra("mode", targetMode);
        ti.putExtra("fire_at_u", fireAt);
        ti.putExtra("tag", plan.tag);
        ti.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            ctx.startActivity(ti);
            U.log(U.TAG_UI, "SELF_LAUNCH ok tag=" + plan.tag + " mode=" + targetMode);
        } catch (Throwable t) {
            U.log(U.TAG_UI, "SELF_LAUNCH_FAILED " + t);
        }

        U.log(U.TAG_UI, String.format(Locale.US,
                "RUN tag=%s targetMode=%d fireAt=%d method=%d sel=%s xy=%d,%d "
                        + "repeats=%d interval=%d burst=%d[%d..%d] lead=%d autoLead=%s",
                plan.tag, targetMode, fireAt, plan.method, plan.selector, plan.x, plan.y,
                plan.repeats, plan.intervalMs, plan.burstCount, plan.burstStartMs,
                plan.burstEndMs, plan.leadMs, plan.autoLead));
        startServiceSoon(plan, 500);
    }

    private static void doLaunchTarget(final Context ctx, final ClickService.Plan plan, long fireInMs) {
        final long fireAt = (long) U.nowMs() + Math.max(500, fireInMs);
        plan.clickAt = fireAt;

        Intent li = ctx.getPackageManager().getLaunchIntentForPackage(plan.targetPkg);
        if (li == null) {
            U.log(U.TAG_UI, "LAUNCH_TARGET not-found " + plan.targetPkg);
        } else {
            li.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            try {
                ctx.startActivity(li);
                U.log(U.TAG_UI, "LAUNCH_TARGET ok " + plan.targetPkg);
            } catch (Throwable t) {
                // 后台启动活动可能被系统拦（BAL）；此时由用户自己把目标 App 切到前台
                U.log(U.TAG_UI, "LAUNCH_TARGET blocked " + t);
            }
        }

        U.log(U.TAG_UI, String.format(Locale.US,
                "RUN tag=%s target=%s fireAt=%d(%s) method=%d sel=%s viewId=%s burst=%d[%d..%d] "
                        + "lead=%d autoLead=%s",
                plan.tag, plan.targetPkg, fireAt, Countdown.clockOf(fireAt), plan.method,
                plan.selector, plan.viewId, plan.burstCount, plan.burstStartMs,
                plan.burstEndMs, plan.leadMs, plan.autoLead));
        startServiceSoon(plan, 900);
    }

    private static void startServiceSoon(final ClickService.Plan plan, long delayMs) {
        new Handler(Looper.getMainLooper()).postDelayed(new Runnable() {
            @Override
            public void run() {
                ClickService s = ClickService.INSTANCE;
                if (s == null) {
                    U.log(U.TAG_UI, "SVC_GONE");
                    return;
                }
                s.start(plan);
            }
        }, delayMs);
    }
}
