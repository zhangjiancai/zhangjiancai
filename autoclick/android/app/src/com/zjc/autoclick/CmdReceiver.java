package com.zjc.autoclick;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * 开发/自动化指令入口。
 *
 * <pre>
 * # 跨应用：在系统设置里点 "Battery"
 * adb shell am broadcast -n com.zjc.autoclick/.CmdReceiver -a com.zjc.autoclick.CMD \
 *   --es cmd run --es tag S1 --es target_pkg com.android.settings \
 *   --es selector "Battery" --ei method 1 --es countdown +4000
 *
 * # 自测校准（在靶子页上点 6 次，自动算 lead）
 * adb shell am broadcast -n com.zjc.autoclick/.CmdReceiver -a com.zjc.autoclick.CMD \
 *   --es cmd calibrate
 *
 * # 学习：之后手动点目标按钮，logcat/run.log 会出现 LEARN_CTL
 * adb shell am broadcast -n com.zjc.autoclick/.CmdReceiver -a com.zjc.autoclick.CMD \
 *   --es cmd learn
 *
 * # 随机窗口连点
 * adb shell am broadcast -n com.zjc.autoclick/.CmdReceiver -a com.zjc.autoclick.CMD \
 *   --es cmd run --es tag B1 --ei mode 0 --ei method 0 --ei tap_x 360 --ei tap_y 761 \
 *   --ei fire_in 6000 --ei burst_count 5 --ei burst_start 0 --ei burst_end 800 \
 *   --ei burst_min 60 --ei burst_max 180 --ez auto_lead true
 * </pre>
 *
 * v0 注意：该 receiver 是导出的，同机任何应用都能触发点击。正式版要加签名权限。
 */
public class CmdReceiver extends BroadcastReceiver {

    static final String ACTION = "com.zjc.autoclick.CMD";

    @Override
    public void onReceive(Context ctx, Intent it) {
        if (it == null) return;
        String cmd = it.getStringExtra("cmd");
        U.ensureLog(ctx);
        if (cmd == null) return;

        ClickService svc = ClickService.INSTANCE;

        if ("stop".equals(cmd)) {
            if (svc != null) svc.stop("remote");
            U.log(U.TAG_UI, "STOP remote");
            return;
        }

        if ("learn".equals(cmd)) {
            U.truncateLog(ctx);
            if (svc == null) {
                U.log(U.TAG_UI, "LEARN no-service");
                return;
            }
            svc.setLearn(true);
            U.log(U.TAG_UI, "LEARN on: tap the target control now");
            return;
        }

        if ("calib".equals(cmd)) {
            U.truncateLog(ctx);
            Intent ti = new Intent(ctx, TargetActivity.class);
            ti.putExtra("mode", 0);
            ti.putExtra("fire_at_u", 0L);
            ti.putExtra("tag", "CALIB");
            ti.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(ti);
            return;
        }

        if ("calibrate".equals(cmd)) {
            // 自测：打开靶子页，按文字找到按钮再手势点击 N 次，采样端到端延迟
            U.truncateLog(ctx);
            if (svc == null) {
                U.log(U.TAG_UI, "CALIBRATE no-service");
                return;
            }
            svc.resetSamples();
            ClickService.Plan p = new ClickService.Plan();
            p.tag = "CAL";
            p.method = ClickService.M_NODE_GESTURE;
            p.selector = "立即抢票";
            p.targetPkg = ctx.getPackageName();
            p.repeats = it.getIntExtra("rounds", 6);
            p.intervalMs = it.getIntExtra("interval", 400);
            p.autoLead = true;
            Runner.launch(ctx, p, 0, it.getIntExtra("fire_in", 4000));
            return;
        }

        if ("run".equals(cmd)) {
            U.truncateLog(ctx);
            ClickService.Plan p = new ClickService.Plan();
            p.tag = str(it, "tag", "R");
            p.method = it.getIntExtra("method", 0);
            p.x = it.getIntExtra("tap_x", -1);
            p.y = it.getIntExtra("tap_y", -1);
            p.targetPkg = str(it, "target_pkg", "");
            String sel = it.getStringExtra("selector");
            if (sel == null) sel = it.getStringExtra("kw");
            p.selector = sel;
            p.viewId = str(it, "view_id", "");
            p.repeats = Math.max(1, it.getIntExtra("repeats", 1));
            p.intervalMs = Math.max(0, it.getIntExtra("interval", 80));
            p.holdMs = Math.max(1, it.getIntExtra("hold", 40));
            p.smartTimeoutMs = Math.max(50, it.getIntExtra("smart_timeout", 6000));
            p.leadMs = Math.max(0, it.getIntExtra("lead", 0));
            p.autoLead = it.getBooleanExtra("auto_lead", false);
            p.burstCount = it.getIntExtra("burst_count", 0);
            p.burstStartMs = it.getIntExtra("burst_start", 0);
            p.burstEndMs = it.getIntExtra("burst_end", 800);
            p.burstMinGapMs = it.getIntExtra("burst_min", 60);
            p.burstMaxGapMs = it.getIntExtra("burst_max", 200);
            p.learn = it.getBooleanExtra("learn", false);

            int refreshIn = it.getIntExtra("refresh_in", 0);
            int refreshEvery = it.getIntExtra("refresh_every", 1000);
            int refreshTimes = it.getIntExtra("refresh_times", 0);
            if (refreshIn > 0 && refreshTimes > 0) {
                p.refreshAt = (long) U.nowMs() + refreshIn;
                p.refreshEveryMs = Math.max(50, refreshEvery);
                p.refreshTimes = refreshTimes;
            }

            long fireIn = it.getIntExtra("fire_in", 8000);
            String cd = it.getStringExtra("countdown");
            if (cd != null) {
                long d = Countdown.delayFrom(cd);
                if (d > 0) {
                    fireIn = d;
                    U.log(U.TAG_UI, "COUNTDOWN " + cd + " -> " + d + "ms");
                } else {
                    U.log(U.TAG_UI, "COUNTDOWN invalid: " + cd);
                }
            }

            int mode = it.getIntExtra("mode", -1);
            if (mode < 0) {
                mode = (p.method == ClickService.M_COORD) ? 0 : 1;
            }
            // 有外部目标应用时不打开靶子页
            if (!p.targetPkg.isEmpty() && !p.targetPkg.equals(ctx.getPackageName())) {
                Runner.launchTarget(ctx, p, fireIn);
            } else {
                Runner.launch(ctx, p, mode, fireIn);
            }
            return;
        }

        U.log(U.TAG_UI, "CMD unknown=" + cmd);
    }

    private static String str(Intent it, String key, String def) {
        String v = it.getStringExtra(key);
        return v == null ? def : v;
    }
}
