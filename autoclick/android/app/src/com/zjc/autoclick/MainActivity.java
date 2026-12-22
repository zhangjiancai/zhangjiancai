package com.zjc.autoclick;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

/**
 * 控制台 v0.2：目标应用 / 自定义倒数 / 自动补偿 / 随机窗口连点 / 学习选择器。
 *
 * 也支持 adb 直接编排（见 CmdReceiver 注释）。
 */
public class MainActivity extends Activity {

    private static final String T = U.TAG_UI;

    private TextView svcStatus;
    private TextView cdLabel;
    private TextView learnedLabel;
    private TextView calibLabel;
    private TextView runStatus;
    private TextView logView;

    private EditText fPkg;
    private EditText fSel;
    private EditText fViewId;
    private EditText fCountdown;
    private EditText fLead;
    private EditText fHold;

    private EditText fRepeats;
    private EditText fInterval;

    private EditText fBStart;
    private EditText fBEnd;
    private EditText fBCount;
    private EditText fBMin;
    private EditText fBMax;

    private EditText fX;
    private EditText fY;
    private EditText fRefreshIn;
    private EditText fRefreshEvery;
    private EditText fRefreshTimes;

    private CheckBox cbAutoLead;
    private CheckBox cbNodeClick;
    private CheckBox cbBurst;

    private long scheduledAt;
    private String pendingTag;
    private int pendingMode = -1;
    private final Handler ui = new Handler(Looper.getMainLooper());

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        U.ensureLog(this);
        setContentView(buildUi());
        tick();
        Intent it = getIntent();
        if (it != null && it.getBooleanExtra("autorun", false)) {
            applyIntent(it);
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (intent != null && intent.getBooleanExtra("autorun", false)) {
            applyIntent(intent);
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        refreshStatus();
    }

    // -------------------------------------------------------------------- 界面

    private View buildUi() {
        ScrollView sv = new ScrollView(this);
        sv.setBackgroundColor(0xFFF2F4F8);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(dp(14), dp(14), dp(14), dp(24));
        sv.addView(root, new ScrollView.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        TextView title = mkText(19, 0xFF0E1B2C, true);
        title.setText("抢票助手 v0.2");
        root.addView(title);

        TextView sub = mkText(11, 0xFF5A6B80, false);
        sub.setText("跨应用点击 · 自定义倒数 · 自动补偿 · 随机窗口连点");
        sub.setPadding(0, dp(4), 0, dp(10));
        root.addView(sub);

        // ---- 状态卡
        LinearLayout card0 = card(root);
        svcStatus = mkText(13, 0xFF1C4E80, true);
        svcStatus.setText("无障碍服务：检测中…");
        card0.addView(svcStatus);
        LinearLayout row0 = new LinearLayout(this);
        row0.setOrientation(LinearLayout.HORIZONTAL);
        row0.setPadding(0, dp(8), 0, 0);
        Button bOpen = mkBtn("开启无障碍");
        bOpen.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                try {
                    startActivity(new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS));
                } catch (Throwable t) {
                    toast("打开设置失败：" + t);
                }
            }
        });
        Button bAwake = mkBtn("屏幕常亮");
        bAwake.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                ensureStayAwake();
            }
        });
        Button bStop = mkBtn("停止");
        bStop.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                if (ClickService.INSTANCE != null) ClickService.INSTANCE.stop("user");
                scheduledAt = 0;
                toast("已停止");
                refreshStatus();
            }
        });
        row0.addView(bOpen, weight(1));
        row0.addView(bAwake, weight(1));
        row0.addView(bStop, weight(1));
        card0.addView(row0);

        // ---- 目标应用
        LinearLayout card1 = card(root);
        card1.addView(sectionTitle("① 目标应用（留空＝本 App 的靶子页）"));
        fPkg = field(card1, "包名", "", InputType.TYPE_CLASS_TEXT);
        fSel = field(card1, "文字选择器", "立即抢票", InputType.TYPE_CLASS_TEXT);
        fViewId = field(card1, "viewId(可空)", "", InputType.TYPE_CLASS_TEXT);
        LinearLayout row1 = new LinearLayout(this);
        row1.setOrientation(LinearLayout.HORIZONTAL);
        Button bLearn = mkBtn("学习：点一下它");
        bLearn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                startLearn();
            }
        });
        Button bLaunch = mkBtn("启动目标 App");
        bLaunch.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                launchTarget();
            }
        });
        row1.addView(bLearn, weight(1));
        row1.addView(bLaunch, weight(1));
        card1.addView(row1);
        learnedLabel = mkText(10, 0xFF2E7D32, false);
        learnedLabel.setText("未学习");
        learnedLabel.setPadding(0, dp(6), 0, 0);
        card1.addView(learnedLabel);

        // ---- 时间
        LinearLayout card2 = card(root);
        card2.addView(sectionTitle("② 时间与补偿"));
        fCountdown = field(card2, "倒数到", "+6", InputType.TYPE_CLASS_TEXT);
        TextView hint = mkText(10, 0xFF7A8798, false);
        hint.setText("HH:mm:ss.SSS（今天/明天最近的该时刻）｜+6（6 秒后）｜6000（6000 毫秒后）");
        hint.setPadding(0, 0, 0, dp(6));
        card2.addView(hint);
        cdLabel = mkText(13, 0xFFB0361B, true);
        cdLabel.setText("倒数：未设置");
        card2.addView(cdLabel);

        fLead = field(card2, "提前补偿(ms)", "0", InputType.TYPE_CLASS_NUMBER);
        cbAutoLead = new CheckBox(this);
        cbAutoLead.setText("自动补偿（用实测端到端延迟中位数）");
        cbAutoLead.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        cbAutoLead.setChecked(true);
        card2.addView(cbAutoLead);
        fHold = field(card2, "按下时长(ms)", "40", InputType.TYPE_CLASS_NUMBER);
        calibLabel = mkText(10, 0xFF33415C, false);
        calibLabel.setText("校准样本：0");
        card2.addView(calibLabel);
        Button bCalib = mkBtn("自测校准（在靶子页点 6 次）");
        bCalib.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                selfCalibrate();
            }
        });
        card2.addView(bCalib);

        // ---- 连点
        LinearLayout card3 = card(root);
        card3.addView(sectionTitle("③ 点击策略"));
        cbBurst = new CheckBox(this);
        cbBurst.setText("随机窗口连点（开拍后一段时间内随机时间点）");
        cbBurst.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        card3.addView(cbBurst);

        fBStart = field(card3, "窗口起点(ms)", "0", InputType.TYPE_CLASS_NUMBER);
        fBEnd = field(card3, "窗口终点(ms)", "800", InputType.TYPE_CLASS_NUMBER);
        fBCount = field(card3, "点击次数", "5", InputType.TYPE_CLASS_NUMBER);
        fBMin = field(card3, "最小间隔(ms)", "60", InputType.TYPE_CLASS_NUMBER);
        fBMax = field(card3, "最大间隔(ms)", "180", InputType.TYPE_CLASS_NUMBER);

        fRepeats = field(card3, "固定次数", "1", InputType.TYPE_CLASS_NUMBER);
        fInterval = field(card3, "固定间隔(ms)", "80", InputType.TYPE_CLASS_NUMBER);

        cbNodeClick = new CheckBox(this);
        cbNodeClick.setText("用 performAction 直点节点（默认手势点节点中心）");
        cbNodeClick.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        card3.addView(cbNodeClick);

        // ---- 坐标兜底
        LinearLayout card4 = card(root);
        card4.addView(sectionTitle("④ 坐标兜底（没有选择器时用）"));
        fX = field(card4, "X", "-1", InputType.TYPE_CLASS_NUMBER);
        fY = field(card4, "Y", "-1", InputType.TYPE_CLASS_NUMBER);

        // ---- 刷新
        LinearLayout card5 = card(root);
        card5.addView(sectionTitle("⑤ 定时下拉刷新"));
        fRefreshIn = field(card5, "首次延后(ms)", "0", InputType.TYPE_CLASS_NUMBER);
        fRefreshEvery = field(card5, "间隔(ms)", "1000", InputType.TYPE_CLASS_NUMBER);
        fRefreshTimes = field(card5, "次数", "0", InputType.TYPE_CLASS_NUMBER);

        // ---- 开跑
        LinearLayout card6 = card(root);
        Button bRun = mkBtn("开跑");
        bRun.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                startRound();
            }
        });
        card6.addView(bRun);
        runStatus = mkText(12, 0xFF2E7D32, false);
        runStatus.setText("空闲");
        runStatus.setPadding(0, dp(8), 0, 0);
        card6.addView(runStatus);

        // ---- 日志
        LinearLayout card7 = card(root);
        card7.addView(sectionTitle("最近日志"));
        logView = mkText(9, 0xFF33415C, false);
        logView.setTypeface(Typeface.MONOSPACE);
        logView.setText("等待操作…");
        card7.addView(logView);

        return sv;
    }

    private LinearLayout card(LinearLayout parent) {
        LinearLayout c = new LinearLayout(this);
        c.setOrientation(LinearLayout.VERTICAL);
        c.setBackgroundColor(0xFFFFFFFF);
        c.setPadding(dp(12), dp(10), dp(12), dp(10));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.bottomMargin = dp(10);
        parent.addView(c, lp);
        return c;
    }

    private TextView sectionTitle(String s) {
        TextView v = mkText(13, 0xFF0E1B2C, true);
        v.setText(s);
        v.setPadding(0, 0, 0, dp(4));
        return v;
    }

    private TextView mkText(int sp, int color, boolean bold) {
        TextView v = new TextView(this);
        v.setTextColor(color);
        v.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        v.setTypeface(Typeface.DEFAULT, bold ? Typeface.BOLD : Typeface.NORMAL);
        return v;
    }

    private Button mkBtn(String label) {
        Button b = new Button(this);
        b.setAllCaps(false);
        b.setText(label);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        return b;
    }

    private LinearLayout.LayoutParams weight(float w) {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0,
                ViewGroup.LayoutParams.WRAP_CONTENT, w);
        lp.rightMargin = dp(6);
        return lp;
    }

    private EditText field(LinearLayout parent, String label, String def, int inputType) {
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        TextView l = mkText(11, 0xFF44546A, false);
        l.setText(label);
        l.setWidth(dp(96));
        EditText e = new EditText(this);
        e.setText(def);
        e.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        e.setSingleLine(true);
        e.setInputType(inputType);
        row.addView(l);
        row.addView(e, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        parent.addView(row);
        return e;
    }

    private int dp(int v) {
        return (int) (v * getResources().getDisplayMetrics().density + 0.5f);
    }

    private void toast(String s) {
        Toast.makeText(this, s, Toast.LENGTH_SHORT).show();
    }

    // -------------------------------------------------------------------- 状态

    private boolean serviceEnabled() {
        try {
            String v = Settings.Secure.getString(getContentResolver(),
                    Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES);
            if (v == null) return false;
            return v.contains(getPackageName() + "/" + ClickService.class.getName())
                    || v.contains(getPackageName() + "/.ClickService");
        } catch (Throwable t) {
            return false;
        }
    }

    private void refreshStatus() {
        boolean on = serviceEnabled();
        boolean live = ClickService.isConnected();
        svcStatus.setText("无障碍服务：" + (on ? "已开启" : "未开启")
                + (live ? "（在线）" : "（未连接）"));
        svcStatus.setTextColor(on && live ? 0xFF1B7F3A : 0xFFB0361B);
        ClickService s = ClickService.INSTANCE;
        if (s != null) {
            runStatus.setText(s.statusText());
            calibLabel.setText(s.summary());
            String l = s.learnedInfo();
            if (!l.isEmpty()) learnedLabel.setText("已学：" + l);
        }
    }

    private void tick() {
        long remain = scheduledAt == 0 ? Long.MIN_VALUE : scheduledAt - (long) U.nowMs();
        if (scheduledAt > 0) {
            if (remain > 0) {
                cdLabel.setText(U.fmt("倒数：%.2fs  → %s", remain / 1000.0, Countdown.clockOf(scheduledAt)));
            } else {
                cdLabel.setText(U.fmt("已开拍：+%.2fs", -remain / 1000.0));
            }
        } else {
            long d = Countdown.delayFrom(fCountdown.getText().toString());
            if (d > 0) {
                cdLabel.setText(U.fmt("倒数预览：%.2fs 后开拍", d / 1000.0));
            } else {
                cdLabel.setText("倒数：格式无法识别");
            }
        }
        ClickService s = ClickService.INSTANCE;
        if (s != null) calibLabel.setText(s.summary());
        ui.postDelayed(new Runnable() {
            @Override
            public void run() {
                tick();
            }
        }, 200);
    }

    private void ensureStayAwake() {
        try {
            if (!Settings.System.canWrite(this)) {
                startActivity(new Intent(Settings.ACTION_MANAGE_WRITE_SETTINGS,
                        Uri.parse("package:" + getPackageName())));
                toast("请允许修改系统设置，再点一次");
                return;
            }
            Settings.System.putInt(getContentResolver(),
                    Settings.System.SCREEN_OFF_TIMEOUT, 3600000);
            toast("屏幕超时已设为 1 小时");
            U.log(T, "STAY_AWAKE ok");
        } catch (Throwable t) {
            toast("设置失败：" + t);
        }
    }

    // -------------------------------------------------------------------- 动作

    private int intOf(EditText e, int def) {
        try {
            return Integer.parseInt(e.getText().toString().trim());
        } catch (Throwable t) {
            return def;
        }
    }

    private String strOf(EditText e) {
        return e.getText().toString().trim();
    }

    private boolean externalTarget() {
        String pkg = strOf(fPkg);
        return !pkg.isEmpty() && !pkg.equals(getPackageName());
    }

    private void launchTarget() {
        String pkg = strOf(fPkg);
        if (pkg.isEmpty()) {
            toast("先填目标包名，例如 com.android.settings");
            return;
        }
        Intent li = getPackageManager().getLaunchIntentForPackage(pkg);
        if (li == null) {
            toast("找不到该应用：" + pkg);
            U.log(T, "LAUNCH_TARGET not-found " + pkg);
            return;
        }
        li.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        startActivity(li);
        U.log(T, "LAUNCH_TARGET ok " + pkg);
    }

    private void startLearn() {
        ClickService s = ClickService.INSTANCE;
        if (s == null) {
            toast("无障碍服务未连接");
            return;
        }
        if (externalTarget()) launchTarget();
        s.setLearn(true);
        toast("请在目标 App 里点一下要点的按钮");
        learnedLabel.setText("学习中…点一下目标按钮");
    }

    private void selfCalibrate() {
        ClickService s = ClickService.INSTANCE;
        if (s == null) {
            toast("无障碍服务未连接");
            return;
        }
        s.resetSamples();
        ClickService.Plan p = new ClickService.Plan();
        p.tag = "CAL";
        p.method = ClickService.M_NODE_GESTURE;
        p.selector = "立即抢票";
        p.targetPkg = getPackageName();
        p.repeats = 6;
        p.intervalMs = 400;
        p.autoLead = true;
        p.leadMs = 0;
        scheduledAt = (long) U.nowMs() + 3000;
        Runner.launch(this, p, 0, 3000);
        toast("3 秒后开始校准");
    }

    private void put(EditText e, String v) {
        if (v != null) e.setText(v);
    }

    /**
     * 把 adb 传进来的参数灌进界面再走同一套 startRound()，
     * 好处是"界面能做的，脚本都能做"，调试时两边行为一致。
     */
    private void applyIntent(Intent it) {
        put(fPkg, it.getStringExtra("target_pkg"));
        String sel = it.getStringExtra("selector");
        if (sel == null) sel = it.getStringExtra("kw");
        if (sel != null) fSel.setText(sel);
        put(fViewId, it.getStringExtra("view_id"));

        int method = it.getIntExtra("method", -1);
        int tx = it.getIntExtra("tap_x", Integer.MIN_VALUE);
        if (tx != Integer.MIN_VALUE) {
            fX.setText(String.valueOf(tx));
            fY.setText(String.valueOf(it.getIntExtra("tap_y", -1)));
        }
        if (method == 0) {
            fSel.setText("");
            fViewId.setText("");
        }
        if (method >= 0) cbNodeClick.setChecked(method == 1);

        if (it.hasExtra("fire_in")) {
            fCountdown.setText(String.valueOf(it.getIntExtra("fire_in", 6000)));
        } else if (it.hasExtra("countdown")) {
            fCountdown.setText(it.getStringExtra("countdown"));
        }
        if (it.hasExtra("lead")) fLead.setText(String.valueOf(it.getIntExtra("lead", 0)));
        if (it.hasExtra("auto_lead")) cbAutoLead.setChecked(it.getBooleanExtra("auto_lead", true));
        if (it.hasExtra("hold")) fHold.setText(String.valueOf(it.getIntExtra("hold", 40)));
        if (it.hasExtra("repeats")) fRepeats.setText(String.valueOf(it.getIntExtra("repeats", 1)));
        if (it.hasExtra("interval")) fInterval.setText(String.valueOf(it.getIntExtra("interval", 80)));

        int bc = it.getIntExtra("burst_count", 0);
        if (bc > 1) {
            cbBurst.setChecked(true);
            fBCount.setText(String.valueOf(bc));
            fBStart.setText(String.valueOf(it.getIntExtra("burst_start", 0)));
            fBEnd.setText(String.valueOf(it.getIntExtra("burst_end", 800)));
            fBMin.setText(String.valueOf(it.getIntExtra("burst_min", 60)));
            fBMax.setText(String.valueOf(it.getIntExtra("burst_max", 180)));
        }
        if (it.hasExtra("refresh_in")) {
            fRefreshIn.setText(String.valueOf(it.getIntExtra("refresh_in", 0)));
            fRefreshEvery.setText(String.valueOf(it.getIntExtra("refresh_every", 1000)));
            fRefreshTimes.setText(String.valueOf(it.getIntExtra("refresh_times", 0)));
        }
        pendingTag = it.getStringExtra("tag");
        pendingMode = it.getIntExtra("mode", -1);
        U.log(T, "AUTORUN tag=" + pendingTag + " mode=" + pendingMode);
        // 等窗口真正可见再启动靶子页：onCreate 里立刻 startActivity 会被后台启动限制静默拦掉
        ui.postDelayed(new Runnable() {
            @Override
            public void run() {
                startRound();
            }
        }, 800);
    }

    private void startRound() {
        ClickService s = ClickService.INSTANCE;
        if (s == null) {
            toast("无障碍服务未连接，请先开启无障碍");
            U.log(T, "SVC_MISSING");
            return;
        }
        ClickService.Plan p = new ClickService.Plan();
        p.targetPkg = strOf(fPkg);
        p.selector = strOf(fSel);
        p.viewId = strOf(fViewId);
        p.x = intOf(fX, -1);
        p.y = intOf(fY, -1);

        boolean hasSelector = !p.viewId.isEmpty() || !p.selector.isEmpty();
        if (hasSelector) {
            p.method = cbNodeClick.isChecked() ? ClickService.M_NODE : ClickService.M_NODE_GESTURE;
        } else {
            p.method = ClickService.M_COORD;
            if (p.x < 0 || p.y < 0) {
                toast("没有选择器时必须填坐标");
                return;
            }
        }

        p.holdMs = Math.max(1, intOf(fHold, 40));
        p.leadMs = Math.max(0, intOf(fLead, 0));
        p.autoLead = cbAutoLead.isChecked();
        p.repeats = Math.max(1, intOf(fRepeats, 1));
        p.intervalMs = Math.max(0, intOf(fInterval, 80));
        if (cbBurst.isChecked()) {
            p.burstCount = Math.max(2, intOf(fBCount, 5));
            p.burstStartMs = Math.max(0, intOf(fBStart, 0));
            p.burstEndMs = Math.max(p.burstStartMs + 50, intOf(fBEnd, 800));
            p.burstMinGapMs = Math.max(20, intOf(fBMin, 60));
            p.burstMaxGapMs = Math.max(p.burstMinGapMs, intOf(fBMax, 180));
        }

        int rIn = intOf(fRefreshIn, 0);
        int rEvery = intOf(fRefreshEvery, 1000);
        int rTimes = intOf(fRefreshTimes, 0);
        if (rIn > 0 && rTimes > 0) {
            p.refreshAt = (long) U.nowMs() + rIn;
            p.refreshEveryMs = Math.max(50, rEvery);
            p.refreshTimes = rTimes;
        }

        long delay = Countdown.delayFrom(strOf(fCountdown));
        if (delay <= 0) delay = 6000;
        p.tag = pendingTag != null ? pendingTag : ("M" + (System.currentTimeMillis() % 100000));

        scheduledAt = (long) U.nowMs() + delay;
        int forcedMode = pendingMode;
        pendingTag = null;
        pendingMode = -1;
        if (externalTarget()) {
            Runner.launchTarget(this, p, delay);
        } else {
            int mode = forcedMode >= 0 ? forcedMode : (hasSelector ? 1 : 0);
            Runner.launch(this, p, mode, delay);
        }
        runStatus.setText("已安排：" + p.tag + " · " + U.fmt("%.1fs 后", delay / 1000.0));
        toast("已安排，倒数 " + U.fmt("%.1fs", delay / 1000.0));
    }
}
