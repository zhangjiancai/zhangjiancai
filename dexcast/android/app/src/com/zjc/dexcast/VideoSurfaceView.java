package com.zjc.dexcast;

import android.content.Context;
import android.util.AttributeSet;
import android.view.SurfaceView;

/**
 * SurfaceView that measures itself to the video's aspect ratio so the parent can
 * centre it (letterbox) instead of stretching the picture to the screen.
 */
public class VideoSurfaceView extends SurfaceView {

    private int videoWidth;
    private int videoHeight;

    public VideoSurfaceView(Context context) {
        super(context);
    }

    public VideoSurfaceView(Context context, AttributeSet attrs) {
        super(context, attrs);
    }

    public VideoSurfaceView(Context context, AttributeSet attrs, int defStyleAttr) {
        super(context, attrs, defStyleAttr);
    }

    public void setAspectRatio(int width, int height) {
        if (width == videoWidth && height == videoHeight) {
            return;
        }
        videoWidth = width;
        videoHeight = height;
        requestLayout();
    }

    @Override
    protected void onMeasure(int widthMeasureSpec, int heightMeasureSpec) {
        int parentWidth = MeasureSpec.getSize(widthMeasureSpec);
        int parentHeight = MeasureSpec.getSize(heightMeasureSpec);

        if (videoWidth > 0 && videoHeight > 0 && parentWidth > 0 && parentHeight > 0) {
            float scale = Math.min(parentWidth / (float) videoWidth, parentHeight / (float) videoHeight);
            int width = Math.max(1, Math.round(videoWidth * scale));
            int height = Math.max(1, Math.round(videoHeight * scale));
            setMeasuredDimension(width, height);
        } else {
            setMeasuredDimension(parentWidth, parentHeight);
        }
    }
}
