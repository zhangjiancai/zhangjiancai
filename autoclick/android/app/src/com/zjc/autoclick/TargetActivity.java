package com.zjc.autoclick;

import android.app.Activity;
import android.content.Context;
import android.graphics.Color;
import android.graphics.Rect;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.Random;

/**
 * 靶子页：模拟抢票 App 的"立即抢票"页面，用来量测：
 *   1) 定时点击相对约定时刻的真实偏差 Δ；
 *   2) 固定坐标点击落空（按钮随机换位）vs 按文字智能点击命中；
 *   3) 下拉刷新手势是否被识别、间隔是否稳定；
 *   4) H5(WebView) 页面里的文字能否被无障碍节点树取到。
 *
 * 全部时间用 {@link U#nowMs()}，与服务端（同进程）可直接相减。
 */
public class TargetActivity extends Activity {

    private static final String T = U.TAG_TGT;
    private static final String[] BTN_TEXTS = {"立即抢票", "立即预订", "立即购买", "马上抢购"};

    /** 0=居中固定 1=四角随机 2=H5 */
    private int mode;
    private long fireAt;
    private String tag = "R";

    private TextView clockView;
    private TextView stateView;
    private TextView statsView;
    private TextView logView;
    private PullStage stage;
    private Button buy;
    private WebView web;

    private final Rect btnScreen = new Rect();
    private int hits;
    private int misses;
    private int refreshes;
    private double minDelta = Double.MAX_VALUE;
    private double maxDelta = -Double.MAX_VALUE;

    private final Handler ui = new Handler(Looper.getMainLooper());
    private final Random rnd = new Random();
    private final SimpleDateFormat clockFmt = new SimpleDateFormat("HH:mm:ss.SSS", Locale.US);

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        mode = getIntent().getIntExtra("mode", 0);
        fireAt = getIntent().getLongExtra("fire_at_u", 0L);
        String tk = getIntent().getStringExtra("tag");
        tag = tk == null ? "R" : tk;
        if (fireAt <= 0) fireAt = (long) U.nowMs() + 3000L;

        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        U.ensureLog(this);
        setContentView(buildUi());
        U.log(T, U.fmt("TGT_ON mode=%d tag=%s fire=%d", mode, tag, fireAt));
        if (mode == 2) setupWeb();
        stage.post(new Runnable() {
            @Override
            public void run() {
                layoutTarget();
            }
        });
        ui.post(new Runnable() {
            @Override
            public void run() {
                tick();
            }
        });
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        if (web != null) {
            try {
                web.destroy();
            } catch (Throwable ignored) {
            }
        }
        U.log(T, "TGT_OFF tag=" + tag);
    }

    // -------------------------------------------------------------------- 界面

    private View buildUi() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(0xFFF2F4F8);

        LinearLayout header = new LinearLayout(this);
        header.setOrientation(LinearLayout.VERTICAL);
        header.setPadding(dp(16), dp(12), dp(16), dp(10));
        header.setBackgroundColor(0xFF0E1B2C);
        clockView = mkText(23, 0xFFFFFFFF, true);
        stateView = mkText(14, 0xFF9FB3C8, false);
        statsView = mkText(11, 0xFF6F8AA6, false);
        header.addView(clockView);
        header.addView(stateView);
        header.addView(statsView);
        root.addView(header, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

        stage = new PullStage(this);
        stage.setBackgroundColor(0xFFF7F9FC);
        root.addView(stage, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));

        ScrollView sv = new ScrollView(this);
        sv.setBackgroundColor(0xFFFFFFFF);
        logView = mkText(9, 0xFF33415C, false);
        logView.setTypeface(Typeface.MONOSPACE);
        logView.setPadding(dp(10), dp(6), dp(10), dp(6));
        sv.addView(logView, new ScrollView.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        root.addView(sv, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, dp(132)));
        return root;
    }

    private TextView mkText(int sp, int color, boolean bold) {
        TextView v = new TextView(this);
        v.setTextColor(color);
        v.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        v.setTypeface(Typeface.MONOSPACE);
        if (bold) v.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        return v;
    }

    private int dp(int v) {
        return (int) (v * getResources().getDisplayMetrics().density + 0.5f);
    }

    /** 按模式摆放按钮；mode=1 时每次点击后重新随机。 */
    private void layoutTarget() {
        if (mode == 2) return;
        if (buy == null) {
            buy = new Button(this);
            buy.setAllCaps(false);
            buy.setTextColor(Color.WHITE);
            buy.setTextSize(TypedValue.COMPLEX_UNIT_SP, 20);
            GradientDrawable bg = new GradientDrawable(
                    GradientDrawable.Orientation.TOP_BOTTOM,
                    new int[]{0xFFFF6B4A, 0xFFE03A10});
            bg.setCornerRadius(dp(14));
            buy.setBackground(bg);
            buy.setPadding(dp(8), 0, dp(8), 0);
            buy.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    onBuyClicked();
                }
            });
            stage.addView(buy, new FrameLayout.LayoutParams(dp(210), dp(62)));
        }
        String txt = (mode == 0) ? BTN_TEXTS[0] : BTN_TEXTS[rnd.nextInt(BTN_TEXTS.length)];
        buy.setText(txt);

        int bw = dp(210);
        int bh = dp(62);
        int sw = Math.max(stage.getWidth(), bw + dp(20));
        int sh = Math.max(stage.getHeight(), bh + dp(20));
        int m = dp(18);

        FrameLayout.LayoutParams lp = (FrameLayout.LayoutParams) buy.getLayoutParams();
        lp.width = bw;
        lp.height = bh;
        if (mode == 0) {
            lp.leftMargin = (sw - bw) / 2;
            lp.topMargin = (sh - bh) / 2;
        } else {
            int pick = rnd.nextInt(4);
            lp.leftMargin = (pick % 2 == 0) ? m : (sw - bw - m);
            lp.topMargin = (pick < 2) ? m : (sh - bh - m);
        }
        buy.setLayoutParams(lp);
        stage.requestLayout();

        int[] loc = new int[2];
        stage.getLocationOnScreen(loc);
        int l = loc[0] + lp.leftMargin;
        int t = loc[1] + lp.topMargin;
        btnScreen.set(l, t, l + bw, t + bh);
        U.log(T, U.fmt("BTN mode=%d text=%s l=%d t=%d r=%d b=%d cx=%d cy=%d",
                mode, txt, btnScreen.left, btnScreen.top, btnScreen.right, btnScreen.bottom,
                btnScreen.centerX(), btnScreen.centerY()));
        render();
    }

    private void setupWeb() {
        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        web.setWebViewClient(new WebViewClient());
        web.addJavascriptInterface(new Object() {
            @JavascriptInterface
            public void tap(long jsTs, String src) {
                onWebTap(jsTs, src);
            }
        }, "Android");
        web.loadUrl("file:///android_asset/web/test.html");
        stage.addView(web, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        U.log(T, "WEB_READY mode=2");
    }

    // -------------------------------------------------------------------- 计时

    private void tick() {
        double now = U.nowMs();
        double remain = fireAt - now;
        clockView.setText(clockFmt.format(new Date((long) now)));
        if (remain > 0) {
            stateView.setText(U.fmt("等待开抢  %.0f ms", remain));
        } else if (remain > -2000) {
            stateView.setText(U.fmt("开抢中  +%.0f ms", -remain));
        } else {
            stateView.setText(U.fmt("窗口已过  %.0f ms", -remain));
        }
        ui.postDelayed(new Runnable() {
            @Override
            public void run() {
                tick();
            }
        }, 80);
    }

    private String classify(double delta) {
        if (delta < -15) return "EARLY";
        if (delta <= 2000) return "HIT";
        return "LATE";
    }

    private void onBuyClicked() {
        double t = U.nowMs();
        double delta = t - fireAt;
        hits++;
        if (delta < minDelta) minDelta = delta;
        if (delta > maxDelta) maxDelta = delta;
        U.log(T, U.fmt("HIT n=%d kind=%s delta=%.1f t=%.1f", hits, classify(delta), delta, t));
        if (mode == 1) {
            stage.post(new Runnable() {
                @Override
                public void run() {
                    layoutTarget();
                }
            });
        }
        render();
    }

    private void onWebTap(long jsTs, String src) {
        double t = U.nowMs();
        double delta = t - fireAt;
        hits++;
        if (delta < minDelta) minDelta = delta;
        if (delta > maxDelta) maxDelta = delta;
        U.log(T, U.fmt("WEB_HIT n=%d kind=%s delta=%.1f t=%.1f jsTs=%d src=%s",
                hits, classify(delta), delta, t, jsTs, src));
        render();
    }

    private void render() {
        String rng = hits == 0 ? "-" : (U.f1(minDelta) + " ~ " + U.f1(maxDelta));
        statsView.setText(U.fmt("tag=%s  hits=%d  miss=%d  refresh=%d  Δ=%s",
                tag, hits, misses, refreshes, rng));
        StringBuilder sb = new StringBuilder();
        sb.append("mode=").append(mode)
                .append("  fire=").append(fireAt)
                .append("  btn=").append(btnScreen.left).append(',').append(btnScreen.top)
                .append(' ').append(btnScreen.width()).append('x').append(btnScreen.height())
                .append('\n');
        sb.append("hits=").append(hits).append(" miss=").append(misses)
                .append(" refresh=").append(refreshes);
        logView.setText(sb.toString());
    }

    // ------------------------------------------------------------- 触控观测

    private final class PullStage extends FrameLayout {
        private float downRawY;
        private double downT;

        PullStage(Context c) {
            super(c);
        }

        @Override
        public boolean dispatchTouchEvent(MotionEvent ev) {
            if (ev.getActionMasked() == MotionEvent.ACTION_DOWN) {
                downRawY = ev.getRawY();
                downT = U.nowMs();
                boolean inside = btnScreen.contains((int) ev.getRawX(), (int) ev.getRawY());
                U.log(T, U.fmt("TOUCH_DOWN t=%.1f x=%.0f y=%.0f inside=%s mode=%d",
                        downT, ev.getRawX(), ev.getRawY(), inside, mode));
            }
            return super.dispatchTouchEvent(ev);
        }

        /**
         * 空白处按下时必须吃掉 DOWN，否则 ViewGroup 不会把后续 MOVE/UP 再送回来，
         * 下拉手势就永远收不到 UP（这是第一版"刷新计数为 0"的根因）。
         */
        @Override
        public boolean onTouchEvent(MotionEvent ev) {
            int a = ev.getActionMasked();
            double t = U.nowMs();
            if (a == MotionEvent.ACTION_DOWN) {
                return true;
            }
            if (a == MotionEvent.ACTION_UP) {
                double dy = ev.getRawY() - downRawY;
                boolean inside = btnScreen.contains((int) ev.getRawX(), (int) ev.getRawY());
                U.log(T, U.fmt("TOUCH_UP t=%.1f x=%.0f y=%.0f dy=%.0f dur=%.1f inside=%s",
                        t, ev.getRawX(), ev.getRawY(), dy, t - downT, inside));
                if (dy > dp(70)) {
                    refreshes++;
                    U.log(T, U.fmt("REFRESH n=%d t=%.1f dy=%.0f dur=%.1f", refreshes, t, dy, t - downT));
                    render();
                } else if (dy > -dp(24) && !inside) {
                    misses++;
                    U.log(T, U.fmt("TAP_MISS x=%.0f y=%.0f", ev.getRawX(), ev.getRawY()));
                    render();
                }
                return true;
            }
            if (a == MotionEvent.ACTION_CANCEL) {
                U.log(T, U.fmt("TOUCH_CANCEL t=%.1f y=%.0f", t, ev.getRawY()));
                return true;
            }
            return super.onTouchEvent(ev);
        }
    }
}
