package com.zjc.autoclick;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.AccessibilityServiceInfo;
import android.accessibilityservice.GestureDescription;
import android.content.Intent;
import android.graphics.Path;
import android.graphics.Rect;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Random;
import java.util.regex.Pattern;

/**
 * 自动点击核心。
 *
 * v0.2 相比 v0 多了四件事：
 *   1) 跨应用：只认 targetPkg，按 selector / viewId 找控件，找不到才退坐标；
 *   2) 自动补偿：监听 TYPE_VIEW_CLICKED，用 event.eventTime - 注入时刻 得到
 *      "注入→目标应用真正响应" 的端到端延迟，滚动中位数直接当 lead 用；
 *   3) 倒数：clickAt 是绝对时刻，由上层（自定义倒数）算好传进来；
 *   4) 随机窗口连点：开拍后 [burstStart, burstEnd] 内生成 count 个随机间隔时间点。
 */
public class ClickService extends AccessibilityService {

    private static final String T = U.TAG_SVC;

    public static volatile ClickService INSTANCE;

    public static final int M_COORD = 0;
    public static final int M_NODE = 1;
    public static final int M_NODE_GESTURE = 2;

    public static final class Plan {
        public String tag = "R";
        /** 开抢时刻（{@link U#nowMs()} 基准）；<=0 表示不点 */
        public long clickAt;
        public int method = M_COORD;
        public int x = -1;
        public int y = -1;
        /** 文字正则，匹配 text / contentDescription */
        public String selector;
        /** viewId 精确匹配（android:contentDescription 不带，完整 resource name） */
        public String viewId;
        /** 目标应用包名；空 = 不限制 */
        public String targetPkg = "";
        public int repeats = 1;
        public int intervalMs = 80;
        public int holdMs = 40;
        public long smartTimeoutMs = 1200;
        /** 固定补偿；autoLead=true 时用实测中位数覆盖 */
        public int leadMs = 0;
        public boolean autoLead = false;
        /** 随机窗口连点（burstCount > 1 时生效） */
        public int burstCount = 0;
        public int burstStartMs = 0;
        public int burstEndMs = 800;
        public int burstMinGapMs = 60;
        public int burstMaxGapMs = 200;
        /** 定时刷新 */
        public long refreshAt;
        public int refreshEveryMs = 0;
        public int refreshTimes = 0;
        /** 学习模式：记录人或 adb 点的控件 */
        public boolean learn = false;

        public String describe() {
            return U.fmt("tag=%s method=%d clickAt=%d xy=%d,%d pkg=%s sel=%s viewId=%s repeats=%d "
                            + "interval=%d hold=%d lead=%d autoLead=%s burst=%d[%d..%d]gap[%d..%d] "
                            + "smartTimeout=%d refreshAt=%d refreshEvery=%d refreshTimes=%d learn=%s",
                    tag, method, clickAt, x, y, targetPkg, selector, viewId, repeats,
                    intervalMs, holdMs, leadMs, autoLead, burstCount, burstStartMs, burstEndMs,
                    burstMinGapMs, burstMaxGapMs, smartTimeoutMs, refreshAt, refreshEveryMs,
                    refreshTimes, learn);
        }
    }

    private static final class Hit {
        AccessibilityNodeInfo node;
        Rect bounds = new Rect();
        String cls = "";
        String text = "";
    }

    private final Handler ui = new Handler(Looper.getMainLooper());
    private final Object sampleLock = new Object();
    private final List<Double> samples = new ArrayList<Double>();

    private volatile Plan plan;
    private volatile boolean running;
    private volatile String targetPkg = "";
    private volatile String foreground = "";
    private volatile String foregroundCls = "";
    private volatile String lastWindow = "";

    /** 在途的注入请求：一次连点里可能同时有好几发没有回音，需要按时间顺序认领 */
    private static final class Pending {
        final long up;
        final String tag;

        Pending(long up, String tag) {
            this.up = up;
            this.tag = tag;
        }
    }

    private final List<Pending> pending = new ArrayList<Pending>();

    private volatile boolean learnMode;
    private volatile String learned = "";

    private PowerManager.WakeLock screenLock;
    private final Random rnd = new Random();
    private int screenW = 1080;
    private int screenH = 1920;

    // ------------------------------------------------------------------ 生命周期

    @Override
    public void onCreate() {
        super.onCreate();
        INSTANCE = this;
        U.ensureLog(this);
    }

    @Override
    protected void onServiceConnected() {
        super.onServiceConnected();
        INSTANCE = this;
        U.ensureLog(this);
        updateScreen();
        AccessibilityServiceInfo info = getServiceInfo();
        int caps = info == null ? 0 : info.getCapabilities();
        boolean gestures = (caps & AccessibilityServiceInfo.CAPABILITY_CAN_PERFORM_GESTURES) != 0;
        boolean retrieve = (caps & AccessibilityServiceInfo.CAPABILITY_CAN_RETRIEVE_WINDOW_CONTENT) != 0;
        U.log(T, U.fmt("SVC_ON sdk=%d w=%d h=%d gestures=%s retrieve=%s caps=0x%x",
                Build.VERSION.SDK_INT, screenW, screenH, gestures, retrieve, caps));
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {
        if (event == null) return;
        int type = event.getEventType();
        if (type == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
            onWindowChanged(event);
        } else if (type == AccessibilityEvent.TYPE_VIEW_CLICKED) {
            onViewClicked(event);
        }
    }

    @Override
    public void onInterrupt() {
        U.log(T, "INTERRUPT");
        stop("interrupt");
    }

    @Override
    public boolean onUnbind(Intent intent) {
        running = false;
        keepScreenAwake(false);
        INSTANCE = null;
        U.log(T, "UNBIND");
        return super.onUnbind(intent);
    }

    // --------------------------------------------------------------- 事件：窗口

    private void onWindowChanged(AccessibilityEvent event) {
        CharSequence p = event.getPackageName();
        String np = p == null ? "" : p.toString();
        CharSequence c = event.getClassName();
        String cls = c == null ? "" : c.toString();
        String line = np + " " + cls.replace(np, "");
        if (!line.equals(lastWindow)) {
            lastWindow = line;
            U.log(T, "WINDOW " + np + " cls=" + cls);
        }
        if (!np.equals(foreground)) {
            foreground = np;
            foregroundCls = cls;
            if (running && !targetPkg.isEmpty() && !np.equals(targetPkg)) {
                U.log(T, "FOREGROUND_LOST target=" + targetPkg + " now=" + np);
            }
        }
    }

    // ------------------------------------------------------------ 事件：点击采样

    /**
     * 每点一次，只要拿到 TYPE_VIEW_CLICKED 就能算一次端到端延迟：
     * 事件时间戳（uptimeMillis，由目标应用在触发 onClick 时打）减去我们注入的时间。
     * 这是"自动获取补偿时间"的来源，不需要目标应用配合。
     */
    private void onViewClicked(AccessibilityEvent event) {
        long ev = event.getEventTime();
        Pending match = null;
        synchronized (pending) {
            int i = 0;
            while (i < pending.size()) {
                Pending p = pending.get(i);
                long d = ev - p.up;
                if (d > 3000) {
                    pending.remove(i);
                    continue;
                }
                if (d >= 0) {
                    // 认领"最早一发还没回音的注入"，连点时不会把上一发的回音算到下一发头上
                    match = p;
                    pending.subList(0, i + 1).clear();
                    break;
                }
                i++;
            }
        }
        if (match != null) {
            double v = ev - match.up;
            if (v >= 10) {
                addSample(v);
                U.log(T, U.fmt("CALIB sample=%.1f from=%s %s", v, match.tag, summary()));
            } else {
                U.log(T, U.fmt("CALIB drop=%.1f from=%s (too small, ignore)", v, match.tag));
            }
        }
        if (learnMode) learnControl(event);
    }

    private void addPending(String tag, long up) {
        synchronized (pending) {
            pending.add(new Pending(up, tag));
            while (pending.size() > 8) pending.remove(0);
        }
    }

    private void dropPending(long up) {
        synchronized (pending) {
            for (int i = pending.size() - 1; i >= 0; i--) {
                if (pending.get(i).up == up) {
                    pending.remove(i);
                    return;
                }
            }
        }
    }

    private void addSample(double v) {
        synchronized (sampleLock) {
            samples.add(v);
            while (samples.size() > 30) samples.remove(0);
        }
    }

    private int medianLead() {
        synchronized (sampleLock) {
            if (samples.size() < 3) return -1;
            List<Double> copy = new ArrayList<Double>(samples);
            Collections.sort(copy);
            double med = copy.get(copy.size() / 2);
            return (int) Math.round(med);
        }
    }

    public String summary() {
        synchronized (sampleLock) {
            if (samples.isEmpty()) return "CALIB n=0";
            List<Double> copy = new ArrayList<Double>(samples);
            Collections.sort(copy);
            double p50 = copy.get(copy.size() / 2);
            double p90 = copy.get(Math.min(copy.size() - 1, (int) Math.round(copy.size() * 0.9) - 1));
            return U.fmt("CALIB n=%d p50=%.1f p90=%.1f min=%.1f max=%.1f",
                    copy.size(), p50, p90, copy.get(0), copy.get(copy.size() - 1));
        }
    }

    public void resetSamples() {
        synchronized (sampleLock) {
            samples.clear();
        }
        U.log(T, "CALIB reset");
    }

    // ------------------------------------------------------------------ 学习模式

    public void setLearn(boolean on) {
        learnMode = on;
        U.log(T, "LEARN " + (on ? "on" : "off"));
    }

    public boolean isLearnOn() {
        return learnMode;
    }

    public String learnedInfo() {
        return learned;
    }

    /**
     * 人点哪，就学哪：把控件翻译成一条可复用的选择器。
     * 输出格式固定，方便界面显示和外部脚本解析。
     */
    private void learnControl(AccessibilityEvent event) {
        AccessibilityNodeInfo n = event.getSource();
        if (n == null) return;
        Rect r = new Rect();
        n.getBoundsInScreen(r);
        String pkg = String.valueOf(event.getPackageName());
        String cls = String.valueOf(n.getClassName());
        String text = n.getText() == null ? "" : n.getText().toString();
        String desc = n.getContentDescription() == null ? "" : n.getContentDescription().toString();
        String vid = n.getViewIdResourceName() == null ? "" : n.getViewIdResourceName();

        String type;
        String value;
        if (!vid.isEmpty()) {
            type = "viewId";
            value = vid;
        } else if (!text.isEmpty() && text.length() <= 20) {
            type = "text";
            value = text;
        } else if (!desc.isEmpty()) {
            type = "desc";
            value = desc;
        } else {
            type = "coord";
            value = r.centerX() + "," + r.centerY();
        }
        learned = type + "=" + value;
        U.log(T, U.fmt("LEARN_CTL pkg=%s cls=%s text=%s desc=%s viewId=%s bounds=%d,%d,%d,%d sel=%s",
                pkg, cls.replace(pkg, ""), text, desc, vid,
                r.left, r.top, r.right, r.bottom, learned));
    }

    // ---------------------------------------------------------------------- 对外

    public static boolean isConnected() {
        return INSTANCE != null;
    }

    public boolean isRunning() {
        return running;
    }

    public String statusText() {
        if (!running || plan == null) return "空闲";
        return "运行中 tag=" + plan.tag + " method=" + plan.method
                + (plan.autoLead ? " autoLead" : "");
    }

    public void start(Plan p) {
        if (p == null) return;
        stop("restart");
        U.ensureLog(this);
        updateScreen();
        plan = p;
        running = true;
        learnMode = p.learn;
        AccessibilityNodeInfo root = getRootInActiveWindow();
        String rootPkg = (root == null || root.getPackageName() == null) ? "" : root.getPackageName().toString();
        targetPkg = p.targetPkg.isEmpty() ? rootPkg : p.targetPkg;
        keepScreenAwake(true);
        U.log(T, "START " + p.describe());
        if (p.clickAt > 0) armClick(p);
        if (p.refreshAt > 0 && p.refreshTimes > 0) armRefresh(p);
        if (p.learn) U.log(T, "LEARN ready: 现在点目标按钮，选择器会打印成 LEARN_CTL");
    }

    public void stop(String why) {
        boolean was = running;
        running = false;
        plan = null;
        keepScreenAwake(false);
        if (was) U.log(T, "STOP why=" + why);
    }

    // -------------------------------------------------------------------- 计划

    private void updateScreen() {
        try {
            screenW = getResources().getDisplayMetrics().widthPixels;
            screenH = getResources().getDisplayMetrics().heightPixels;
        } catch (Throwable ignored) {
        }
    }

    private int effectiveLead(Plan p) {
        if (p.autoLead) {
            int med = medianLead();
            if (med > 0) return med;
        }
        return Math.max(0, p.leadMs);
    }

    /** 生成点火时刻表（绝对时刻，未扣 lead）。 */
    private long[] buildSchedule(Plan p) {
        if (p.burstCount <= 1) {
            int n = Math.max(1, p.repeats);
            long[] arr = new long[n];
            for (int i = 0; i < n; i++) arr[i] = p.clickAt + (long) i * Math.max(0, p.intervalMs);
            return arr;
        }
        int count = p.burstCount;
        long start = p.clickAt + Math.max(0, p.burstStartMs);
        long end = p.clickAt + Math.max(p.burstStartMs, p.burstEndMs);
        int minGap = Math.max(20, p.burstMinGapMs);
        int maxGap = Math.max(minGap, p.burstMaxGapMs);

        ArrayList<Long> out = new ArrayList<Long>();
        long t = start + rnd.nextInt(Math.max(1, maxGap));
        while (out.size() < count && t <= end) {
            out.add(t);
            t += minGap + rnd.nextInt(maxGap - minGap + 1);
        }
        if (out.size() < count) {
            // 窗口太窄放不下：退化成窗口内均匀分布，保证次数
            out.clear();
            long span = end - start;
            for (int i = 0; i < count; i++) {
                out.add(count == 1 ? start : start + span * i / (count - 1));
            }
        }
        long[] arr = new long[out.size()];
        for (int i = 0; i < out.size(); i++) arr[i] = out.get(i);
        return arr;
    }

    private void armClick(final Plan p) {
        final long[] times = buildSchedule(p);
        final int lead = effectiveLead(p);
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < times.length; i++) {
            if (i > 0) sb.append(',');
            sb.append(times[i] - p.clickAt);
        }
        U.log(T, U.fmt("SCHEDULE tag=%s n=%d lead=%d%s offsets=[%s]",
                p.tag, times.length, lead, p.autoLead ? "(auto)" : "", sb.toString()));

        for (int i = 0; i < times.length; i++) {
            final int idx = i + 1;
            final long target = times[i];
            PreciseTimer.fireAt(target - lead, new PreciseTimer.Fire() {
                @Override
                public void onFire(long plannedU, double actualU) {
                    if (!running || plan != p) return;
                    if (!inFront(p)) return;
                    U.log(T, U.fmt("FIRE tag=%s idx=%d/%d target=%d actual=%.1f early=%.1f lead=%d",
                            p.tag, idx, times.length, target, actualU, actualU - target, lead));
                    attempt(p, idx);
                }
            });
        }
    }

    /** 开火前的前台校验：目标应用被顶掉时绝不盲点。 */
    private boolean inFront(Plan p) {
        String f = foreground;
        if (f.isEmpty() || targetPkg.isEmpty()) return true;
        if (f.equals(targetPkg) || "android".equals(f) || "com.android.systemui".equals(f)) return true;
        U.log(T, "ABORT_WRONG_APP tag=" + p.tag + " target=" + targetPkg + " now=" + f);
        return false;
    }

    private void armRefresh(final Plan p) {
        for (int i = 0; i < p.refreshTimes; i++) {
            final int idx = i + 1;
            final long at = p.refreshAt + (long) i * Math.max(1, p.refreshEveryMs);
            PreciseTimer.fireAt(at, new PreciseTimer.Fire() {
                @Override
                public void onFire(long plannedU, double actualU) {
                    if (!running || plan != p) return;
                    U.log(T, U.fmt("REFRESH idx=%d planned=%d actual=%.1f early=%.1f",
                            idx, plannedU, actualU, actualU - plannedU));
                    swipeRefresh(idx);
                }
            });
        }
    }

    // ------------------------------------------------------------------ 执行体

    private void attempt(Plan p, int idx) {
        if (p.method == M_COORD) {
            tapAt(p.x, p.y, p.tag + "#" + idx, p.holdMs);
            return;
        }
        Hit hit = resolve(p);
        if (hit == null) {
            U.log(T, "NODE_MISS tag=" + p.tag + " idx=" + idx
                    + " pkg=" + (p.targetPkg.isEmpty() ? "-" : p.targetPkg));
            return;
        }
        if (p.method == M_NODE) {
            if (clickNode(hit.node, p.tag + "#" + idx)) return;
            U.log(T, "NODE_CLICK_REFUSED tag=" + p.tag + " idx=" + idx);
        }
        tapAt(hit.bounds.centerX(), hit.bounds.centerY(), p.tag + "#" + idx, p.holdMs);
    }

    private boolean tapAt(int x, int y, String label, int holdMs) {
        if (x < 0 || y < 0 || x > screenW * 2 || y > screenH * 2) {
            U.log(T, "TAP_INVALID " + label + " x=" + x + " y=" + y);
            return false;
        }
        Path path = new Path();
        path.moveTo(x, y);
        final int hold = Math.max(1, holdMs);
        GestureDescription.StrokeDescription stroke =
                new GestureDescription.StrokeDescription(path, 0, hold);
        final GestureDescription gd = new GestureDescription.Builder().addStroke(stroke).build();
        final String tag = label;
        final double t0 = U.nowMs();
        final long up0 = SystemClock.uptimeMillis();
        addPending(tag, up0);
        boolean accepted = dispatchGesture(gd, new GestureResultCallback() {
            @Override
            public void onCompleted(GestureDescription d) {
                U.log(T, U.fmt("GESTURE_DONE %s t=%.1f dt=%.1f", tag, U.nowMs(), U.nowMs() - t0));
            }

            @Override
            public void onCancelled(GestureDescription d) {
                U.log(T, U.fmt("GESTURE_CANCEL %s t=%.1f dt=%.1f", tag, U.nowMs(), U.nowMs() - t0));
            }
        }, ui);
        U.log(T, U.fmt("TAP %s x=%d y=%d hold=%d accepted=%s t=%.1f", tag, x, y, hold, accepted, t0));
        return accepted;
    }

    private void swipeRefresh(int idx) {
        int cx = screenW / 2;
        int y0 = (int) (screenH * 0.40);
        int y1 = (int) (screenH * 0.86);
        Path path = new Path();
        path.moveTo(cx, y0);
        path.lineTo(cx, y1);
        GestureDescription.StrokeDescription stroke =
                new GestureDescription.StrokeDescription(path, 0, 280);
        GestureDescription gd = new GestureDescription.Builder().addStroke(stroke).build();
        double t0 = U.nowMs();
        boolean ok = dispatchGesture(gd, null, null);
        U.log(T, U.fmt("REFRESH_GESTURE idx=%d accepted=%s y0=%d y1=%d t=%.1f", idx, ok, y0, y1, t0));
    }

    private void keepScreenAwake(boolean on) {
        try {
            PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
            if (pm == null) return;
            if (on) {
                if (screenLock == null) {
                    screenLock = pm.newWakeLock(PowerManager.SCREEN_DIM_WAKE_LOCK, "autoclick:screen");
                    screenLock.setReferenceCounted(false);
                }
                screenLock.acquire(60 * 60 * 1000L);
                U.log(T, "SCREENLOCK on");
            } else if (screenLock != null && screenLock.isHeld()) {
                screenLock.release();
                U.log(T, "SCREENLOCK off");
            }
        } catch (Throwable t) {
            U.log(T, "SCREENLOCK err " + t);
        }
    }

    // ------------------------------------------------------------------ 找控件

    private Hit resolve(Plan p) {
        AccessibilityNodeInfo root = getRootInActiveWindow();
        if (root == null) {
            U.log(T, "ROOT_NULL");
            return null;
        }
        String pkg = root.getPackageName() == null ? "" : root.getPackageName().toString();
        if (!p.targetPkg.isEmpty() && !p.targetPkg.equals(pkg)) {
            U.log(T, "ROOT_WRONG_PKG want=" + p.targetPkg + " got=" + pkg);
            return null;
        }
        String viewId = p.viewId == null ? "" : p.viewId.trim();
        String sel = p.selector == null ? "" : p.selector.trim();
        if (viewId.isEmpty() && sel.isEmpty()) {
            U.log(T, "NO_SELECTOR");
            return null;
        }
        Pattern pat = sel.isEmpty() ? null : Pattern.compile(sel, Pattern.CASE_INSENSITIVE);
        ArrayList<Hit> hits = new ArrayList<Hit>();
        collect(root, viewId, pat, hits, 0);
        if (hits.isEmpty()) return null;
        Hit best = hits.get(0);
        for (int i = 1; i < hits.size(); i++) {
            Hit h = hits.get(i);
            if (h.node.isClickable() && !best.node.isClickable()) best = h;
        }
        return best;
    }

    private void collect(AccessibilityNodeInfo n, String viewId, Pattern pat,
                         List<Hit> out, int depth) {
        if (n == null || out.size() >= 16 || depth > 80) return;
        boolean match = false;
        if (!viewId.isEmpty()) {
            String vid = n.getViewIdResourceName();
            match = vid != null && vid.equals(viewId);
        }
        if (!match && pat != null) {
            CharSequence text = n.getText();
            CharSequence desc = n.getContentDescription();
            match = (text != null && text.length() > 0 && pat.matcher(text).find())
                    || (desc != null && desc.length() > 0 && pat.matcher(desc).find());
        }
        if (match && n.isVisibleToUser()) {
            Rect r = new Rect();
            n.getBoundsInScreen(r);
            if (r.width() > 0 && r.height() > 0) {
                Hit h = new Hit();
                h.node = n;
                h.bounds = r;
                h.cls = String.valueOf(n.getClassName());
                h.text = n.getText() == null ? "" : n.getText().toString();
                out.add(h);
            }
        }
        int cnt = n.getChildCount();
        for (int i = 0; i < cnt; i++) {
            AccessibilityNodeInfo c = n.getChild(i);
            if (c != null) collect(c, viewId, pat, out, depth + 1);
        }
    }

    private boolean clickNode(AccessibilityNodeInfo n, String tag) {
        AccessibilityNodeInfo cur = n;
        int d = 0;
        while (cur != null && d++ < 8) {
            if (cur.isClickable() && cur.isEnabled()) {
                // performAction 是同步 IPC：目标进程里 performClick() 的 eventTime 减去这里，
                // 就是"直点节点"这条路径的真实端到端延迟，同样能进校准样本。
                long up = SystemClock.uptimeMillis();
                addPending(tag + "(node)", up);
                boolean ok = cur.performAction(AccessibilityNodeInfo.ACTION_CLICK);
                if (!ok) dropPending(up);
                U.log(T, U.fmt("NODE_CLICK tag=%s ok=%s cls=%s text=%s t=%.1f",
                        tag, ok, String.valueOf(cur.getClassName()),
                        String.valueOf(cur.getText()), U.nowMs()));
                if (ok) return true;
            }
            cur = cur.getParent();
        }
        return false;
    }
}
