package com.zjc.dexcast;

import android.app.Activity;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.util.Log;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.Surface;
import android.view.SurfaceHolder;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.widget.TextView;

/**
 * DexCast receiver: full-screen immersive H.264 viewer for the PC relay
 * (see docs/protocol.md).
 *
 *  - video: TCP 127.0.0.1:27183, DX2V header + Annex-B H.264 -> MediaCodec -> SurfaceView
 *  - control: TCP 127.0.0.1:27184, newline-delimited JSON touch/hello messages
 *  - double tap inside the top-left 1/6 x 1/6 region exits the app
 */
public class MainActivity extends Activity implements SurfaceHolder.Callback {

    private static final String TAG = "DexCast";

    private static final int VIDEO_PORT = 27183;
    private static final int CONTROL_PORT = 27184;
    private static final long DOUBLE_TAP_MS = 400;

    /** PC 局域网 IP（中继所在电脑）。可用 intent extra "pc_host" 或 SharedPreferences 覆盖。 */
    private static final String DEFAULT_PC_HOST = "192.168.31.102";
    private static final String PREFS_NAME = "dexcast";
    private static final String PREF_PC_HOST = "pc_host";

    private FrameLayout root;
    private VideoSurfaceView surfaceView;
    private TextView statusText;
    private ControlClient control;
    private VideoClient video;

    /** Source picture size from the last DX2V header (for touch mapping / letterbox). */
    private volatile int sourceWidth;
    private volatile int sourceHeight;

    private long lastDownTime = Long.MIN_VALUE / 2;
    private float lastDownRawX = -1f;
    private float lastDownRawY = -1f;
    private boolean touching;

    private final VideoClient.Listener videoListener = new VideoClient.Listener() {
        @Override
        public void onVideoConnected(final int width, final int height) {
            Log.i(TAG, "video connected, source " + width + "x" + height);
            sourceWidth = width;
            sourceHeight = height;
            ControlClient c = control;
            if (c != null) {
                c.updateSourceSize(width, height);
            }
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (isFinishing() || isDestroyed()) {
                        return;
                    }
                    surfaceView.setAspectRatio(width, height);
                    statusText.setVisibility(View.GONE);
                }
            });
        }

        @Override
        public void onVideoDisconnected() {
            Log.i(TAG, "video disconnected");
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (isFinishing() || isDestroyed()) {
                        return;
                    }
                    statusText.setVisibility(View.VISIBLE);
                    statusText.bringToFront();
                }
            });
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            WindowManager.LayoutParams attrs = getWindow().getAttributes();
            attrs.layoutInDisplayCutoutMode =
                    WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            getWindow().setAttributes(attrs);
        }

        root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);

        surfaceView = new VideoSurfaceView(this);
        root.addView(surfaceView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT,
                Gravity.CENTER));

        statusText = new TextView(this);
        statusText.setText("Waiting for PC...");
        statusText.setTextColor(Color.WHITE);
        statusText.setTextSize(22f);
        statusText.setShadowLayer(4f, 0f, 0f, Color.BLACK);
        root.addView(statusText, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.CENTER));

        setContentView(root);

        surfaceView.getHolder().addCallback(this);

        final String pcHost = resolvePcHost();
        statusText.setText("Waiting for PC (" + pcHost + ")...");
        control = new ControlClient(pcHost, CONTROL_PORT);
        control.start();

        video = new VideoClient(pcHost, VIDEO_PORT, videoListener);
        video.start();

        applyImmersiveMode();
    }

    /**
     * 解析 PC 中继地址：intent extra "pc_host" > SharedPreferences > 默认局域网 IP。
     * 需要临时改地址时可用 adb 启动：
     *   adb shell am start -n com.zjc.dexcast/.MainActivity --es pc_host 192.168.31.102
     */
    private String resolvePcHost() {
        String host = null;
        try {
            if (getIntent() != null) {
                host = getIntent().getStringExtra(PREF_PC_HOST);
            }
        } catch (Throwable t) {
            Log.w(TAG, "read intent host failed: " + t);
        }
        if (host != null && host.trim().length() > 0) {
            host = host.trim();
            try {
                getSharedPreferences(PREFS_NAME, MODE_PRIVATE).edit().putString(PREF_PC_HOST, host).apply();
            } catch (Throwable t) {
                Log.w(TAG, "save host failed: " + t);
            }
            Log.i(TAG, "PC host from intent: " + host);
            return host;
        }
        try {
            SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
            String saved = prefs.getString(PREF_PC_HOST, null);
            if (saved != null && saved.trim().length() > 0) {
                Log.i(TAG, "PC host from prefs: " + saved);
                return saved.trim();
            }
        } catch (Throwable t) {
            Log.w(TAG, "read prefs host failed: " + t);
        }
        Log.i(TAG, "PC host default: " + DEFAULT_PC_HOST);
        return DEFAULT_PC_HOST;
    }

    @Override
    protected void onResume() {
        super.onResume();
        applyImmersiveMode();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            applyImmersiveMode();
        }
    }

    @SuppressWarnings("deprecation")
    private void applyImmersiveMode() {
        Window window = getWindow();
        View decor = window.getDecorView();
        // Works on Android 4.4+ and still honoured on Android 12/EMUI.
        decor.setSystemUiVisibility(View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_FULLSCREEN);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            WindowInsetsController controller = window.getInsetsController();
            if (controller != null) {
                controller.hide(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                controller.setSystemBarsBehavior(
                        WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            }
        }
    }

    @Override
    protected void onDestroy() {
        if (video != null) {
            video.setSurface(null);
            video.shutdown();
        }
        if (control != null) {
            control.shutdown();
        }
        surfaceView.getHolder().removeCallback(this);
        super.onDestroy();
    }

    // ------------------------------------------------------- surface callbacks

    @Override
    public void surfaceCreated(SurfaceHolder holder) {
        Log.i(TAG, "surface created");
        Surface surface = holder.getSurface();
        if (video != null) {
            video.setSurface(surface);
        }
        applyImmersiveMode();
    }

    @Override
    public void surfaceChanged(SurfaceHolder holder, int format, int width, int height) {
        Log.i(TAG, "surface changed: " + width + "x" + height + " format " + format);
    }

    @Override
    public void surfaceDestroyed(SurfaceHolder holder) {
        Log.i(TAG, "surface destroyed");
        if (video != null) {
            video.setSurface(null);
        }
    }

    // --------------------------------------------------------------- touch I/O

    @Override
    public boolean dispatchTouchEvent(MotionEvent ev) {
        if (ev.getActionMasked() == MotionEvent.ACTION_DOWN) {
            long now = SystemClock.uptimeMillis();
            if (now - lastDownTime <= DOUBLE_TAP_MS
                    && inExitRegion(lastDownRawX, lastDownRawY)
                    && inExitRegion(ev.getRawX(), ev.getRawY())) {
                Log.i(TAG, "double tap in exit region -> finish()");
                finish();
                return true;
            }
            lastDownTime = now;
            lastDownRawX = ev.getRawX();
            lastDownRawY = ev.getRawY();
        }
        handleTouch(ev);
        return true;
    }

    private void handleTouch(MotionEvent ev) {
        switch (ev.getActionMasked()) {
            case MotionEvent.ACTION_DOWN:
                touching = true;
                sendTouch("down", ev);
                break;
            case MotionEvent.ACTION_MOVE:
                if (touching) {
                    sendTouch("move", ev);
                }
                break;
            case MotionEvent.ACTION_UP:
            case MotionEvent.ACTION_CANCEL:
                if (touching) {
                    sendTouch("up", ev);
                    touching = false;
                }
                break;
            default:
                // Multi-touch is not part of protocol v1.
                break;
        }
    }

    private void sendTouch(String action, MotionEvent ev) {
        ControlClient c = control;
        if (c == null) {
            return;
        }
        int sw = sourceWidth;
        int sh = sourceHeight;
        View sv = surfaceView;
        int viewWidth = sv.getWidth();
        int viewHeight = sv.getHeight();
        if (sw <= 0 || sh <= 0 || viewWidth <= 0 || viewHeight <= 0) {
            return;
        }
        int[] location = new int[2];
        sv.getLocationOnScreen(location);
        float relativeX = ev.getRawX() - location[0];
        float relativeY = ev.getRawY() - location[1];
        int x = clamp(Math.round(relativeX * sw / viewWidth), 0, sw - 1);
        int y = clamp(Math.round(relativeY * sh / viewHeight), 0, sh - 1);
        c.sendTouch(action, x, y);
    }

    private boolean inExitRegion(float rawX, float rawY) {
        if (rawX < 0f || rawY < 0f) {
            return false;
        }
        View decor = getWindow().getDecorView();
        int screenWidth = decor.getWidth();
        int screenHeight = decor.getHeight();
        if (screenWidth <= 0 || screenHeight <= 0) {
            return false;
        }
        int[] location = new int[2];
        decor.getLocationOnScreen(location);
        float x = rawX - location[0];
        float y = rawY - location[1];
        return x >= 0f && y >= 0f && x < screenWidth / 6f && y < screenHeight / 6f;
    }

    private static int clamp(int value, int min, int max) {
        if (value < min) {
            return min;
        }
        if (value > max) {
            return max;
        }
        return value;
    }
}
