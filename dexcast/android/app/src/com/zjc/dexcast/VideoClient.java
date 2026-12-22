package com.zjc.dexcast;

import android.media.MediaCodec;
import android.media.MediaFormat;
import android.util.Log;
import android.view.Surface;

import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.ByteBuffer;
import java.util.ArrayList;

/**
 * Video channel client (TCP 127.0.0.1:27183).
 *
 * Wire format (docs/protocol.md): a 16-byte big-endian DX2V header, followed by a
 * continuous Annex-B H.264 byte stream. This class:
 *   - connects as a TCP client and re-reads the header after every reconnect;
 *   - reassembles NAL units from arbitrarily fragmented TCP data;
 *   - rebuilds access units (one frame per VCL NAL whose first_mb_in_slice == 0);
 *   - decodes with a hardware MediaCodec ("video/avc") rendering straight into a Surface;
 *   - reconnects 1 s after any failure.
 *
 * A watchdog thread logs the current pipeline stage and counters every 2 s (and warns
 * when the stage does not change) to make relay/decoder stalls diagnosable over adb.
 */
public class VideoClient {

    private static final String TAG = "DexCastVideo";

    private static final int CONNECT_TIMEOUT_MS = 3000;
    private static final int RECONNECT_DELAY_MS = 1000;
    private static final int MAX_ACCUMULATOR = 32 * 1024 * 1024;
    private static final long FRAME_PTS_US = 33333L; // synthetic ~30 fps timestamps
    private static final int MAX_INPUT_SIZE = 1024 * 1024;

    private static final int STAGE_INIT = 0;
    private static final int STAGE_WAIT_SURFACE = 1;
    private static final int STAGE_CONNECTING = 2;
    private static final int STAGE_READ_HEADER = 3;
    private static final int STAGE_READ_STREAM = 4;
    private static final int STAGE_PARSE = 5;
    private static final int STAGE_WAIT_INPUT_BUFFER = 6;
    private static final int STAGE_FEED_SAMPLE = 7;
    private static final int STAGE_DRAIN_OUTPUT = 8;
    private static final int STAGE_RECONNECT_WAIT = 9;

    private static final String[] STAGE_NAMES = {
            "INIT", "WAIT_SURFACE", "CONNECTING", "READ_HEADER", "READ_STREAM",
            "PARSE", "WAIT_INPUT_BUFFER", "FEED_SAMPLE", "DRAIN_OUTPUT", "RECONNECT_WAIT"
    };

    public interface Listener {
        /** Called on the decode thread as soon as the DX2V header has been read. */
        void onVideoConnected(int sourceWidth, int sourceHeight);

        /** Called on the decode thread when the video session ends. */
        void onVideoDisconnected();
    }

    private final String host;
    private final int port;
    private final Listener listener;

    private volatile boolean running;
    private volatile Surface surface;
    private volatile Socket socket;
    private volatile MediaCodec codec;
    private Thread thread;
    private Thread watchdogThread;

    // --- diagnostics ---
    private volatile int stage = STAGE_INIT;
    private volatile long stageChangedAt = android.os.SystemClock.elapsedRealtime();
    private volatile long bytesRead;
    private volatile long nalsParsed;
    private volatile long samplesFed;
    private volatile long renderedFrames;
    private volatile long samplesDropped;
    private volatile long readCalls;

    // --- parser state (only touched on the decode thread) ---
    private byte[] acc = new byte[256 * 1024];
    private int accLen;
    private byte[] sps;
    private byte[] pps;
    private final ArrayList<byte[]> accessUnit = new ArrayList<byte[]>();
    private boolean accessUnitHasVcl;
    private long ptsUs;
    private int headerW;
    private int headerH;
    private boolean notifiedConnected;
    private int feedLogs;
    private int drainLogs;

    // --- fine-grained per-session diagnostics ---
    private volatile int lastNalType = -1;
    private volatile int accessUnitSize;
    private volatile boolean accessUnitHasVclVolatile;
    private volatile int accumulatorLen;
    private volatile long flushes;
    private final int[] typeHistogram = new int[32];

    public VideoClient(String host, int port, Listener listener) {
        this.host = host;
        this.port = port;
        this.listener = listener;
    }

    public synchronized void start() {
        if (running) {
            return;
        }
        running = true;
        thread = new Thread(new Runnable() {
            @Override
            public void run() {
                runLoop();
            }
        }, "DexCastVideoClient");
        thread.setDaemon(true);
        thread.start();
        watchdogThread = new Thread(new Runnable() {
            @Override
            public void run() {
                watchdogLoop();
            }
        }, "DexCastVideoWatchdog");
        watchdogThread.setDaemon(true);
        watchdogThread.start();
    }

    /**
     * Set (or clear) the rendering surface. Passing null aborts the current TCP session
     * so that the run loop can go back to waiting for a new surface.
     */
    public void setSurface(Surface newSurface) {
        this.surface = newSurface;
        if (newSurface == null) {
            Socket s = socket;
            if (s != null) {
                try {
                    s.close();
                } catch (IOException ignored) {
                    // nothing to do
                }
            }
        }
    }

    public void shutdown() {
        running = false;
        Socket s = socket;
        if (s != null) {
            try {
                s.close();
            } catch (IOException ignored) {
                // nothing to do
            }
        }
        Thread t = thread;
        if (t != null) {
            try {
                t.join(2000);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }
    }

    // ---------------------------------------------------------------- run loop

    private void runLoop() {
        while (running) {
            if (surface == null) {
                setStage(STAGE_WAIT_SURFACE);
                sleepQuietly(50);
                continue;
            }
            Socket s = null;
            try {
                setStage(STAGE_CONNECTING);
                s = new Socket();
                s.setTcpNoDelay(true);
                s.connect(new InetSocketAddress(host, port), CONNECT_TIMEOUT_MS);
                socket = s;
                resetSessionDiagnostics();
                resetParser();
                Log.i(TAG, "connected to " + host + ":" + port);

                setStage(STAGE_READ_HEADER);
                InputStream in = s.getInputStream();
                byte[] header = new byte[16];
                readFully(in, header, header.length);
                parseHeader(header);

                notifiedConnected = true;
                listener.onVideoConnected(headerW, headerH);
                decodeStream(in, headerW, headerH);
            } catch (IOException e) {
                if (running) {
                    Log.w(TAG, "video session ended: " + e.getMessage());
                }
            } catch (Throwable t) {
                Log.e(TAG, "video session crashed", t);
            } finally {
                closeQuietly(s);
                socket = null;
                releaseCodec();
                resetParser();
                if (notifiedConnected) {
                    notifiedConnected = false;
                    listener.onVideoDisconnected();
                }
            }
            if (running) {
                setStage(STAGE_RECONNECT_WAIT);
                sleepQuietly(RECONNECT_DELAY_MS);
            }
        }
        Log.i(TAG, "video client stopped");
    }

    private void decodeStream(InputStream in, int width, int height) throws IOException {
        byte[] buf = new byte[64 * 1024];
        long nextByteLog = 5L * 1024 * 1024;
        while (running) {
            Surface s = surface;
            if (s == null || !s.isValid()) {
                throw new IOException("surface is gone");
            }
            setStage(STAGE_READ_STREAM);
            int n = in.read(buf);
            readCalls++;
            if (n < 0) {
                throw new EOFException("video stream closed by peer");
            }
            if (n == 0) {
                continue;
            }
            bytesRead += n;
            if (bytesRead >= nextByteLog) {
                Log.i(TAG, "read " + (bytesRead / 1024) + " KiB this session, fed " + samplesFed
                        + " samples, flushed " + flushes + ", rendered " + renderedFrames);
                nextByteLog += 5L * 1024 * 1024;
            }
            append(buf, 0, n);
            setStage(STAGE_PARSE);
            processAccumulator(width, height, s);
        }
    }

    // ------------------------------------------------------------- DX2V header

    private void parseHeader(byte[] header) throws IOException {
        if (header[0] != 'D' || header[1] != 'X' || header[2] != '2' || header[3] != 'V') {
            throw new IOException("bad DX2V magic");
        }
        int version = header[4] & 0xFF;
        int codecId = header[5] & 0xFF;
        if (version != 1) {
            throw new IOException("unsupported protocol version " + version);
        }
        if (codecId != 1) {
            throw new IOException("unsupported codec id " + codecId);
        }
        headerW = readIntBE(header, 8);
        headerH = readIntBE(header, 12);
        if (headerW <= 0 || headerH <= 0 || headerW > 16384 || headerH > 16384) {
            throw new IOException("bad source size " + headerW + "x" + headerH);
        }
        Log.i(TAG, "DX2V header ok: version=" + version + " codec=" + codecId
                + " source=" + headerW + "x" + headerH);
    }

    private static int readIntBE(byte[] b, int offset) {
        return ((b[offset] & 0xFF) << 24)
                | ((b[offset + 1] & 0xFF) << 16)
                | ((b[offset + 2] & 0xFF) << 8)
                | (b[offset + 3] & 0xFF);
    }

    private static void readFully(InputStream in, byte[] buf, int len) throws IOException {
        int off = 0;
        while (off < len) {
            int n = in.read(buf, off, len - off);
            if (n < 0) {
                throw new EOFException("connection closed while reading header (" + off + "/" + len + ")");
            }
            off += n;
        }
    }

    // -------------------------------------------------- Annex-B / access units

    private void append(byte[] data, int off, int len) throws IOException {
        if (accLen + len > MAX_ACCUMULATOR) {
            throw new IOException("Annex-B accumulator overflow");
        }
        if (accLen + len > acc.length) {
            int capacity = acc.length;
            while (capacity < accLen + len) {
                capacity *= 2;
            }
            if (capacity > MAX_ACCUMULATOR) {
                capacity = MAX_ACCUMULATOR;
            }
            byte[] bigger = new byte[capacity];
            System.arraycopy(acc, 0, bigger, 0, accLen);
            acc = bigger;
        }
        System.arraycopy(data, off, acc, accLen, len);
        accLen += len;
        accumulatorLen = accLen;
    }

    /**
     * Split every complete NAL unit out of the accumulator and dispatch it. Bytes after
     * the last start code are kept for the next read (they may be a partial NAL).
     */
    private void processAccumulator(int width, int height, Surface surfaceNow) throws IOException {
        int nalDataStart = -1;
        int currentStartCodePos = -1;
        int searchFrom = 0;
        int sc;
        while ((sc = findStartCode(acc, searchFrom, accLen)) >= 0) {
            int dataStart = sc + 3;
            if (nalDataStart >= 0) {
                // A 4-byte start code (00 00 00 01) was matched at its last 3 bytes;
                // the extra leading zero must not become part of the previous NAL.
                int end = (sc >= 1 && acc[sc - 1] == 0) ? sc - 1 : sc;
                if (end > nalDataStart) {
                    handleNal(copyOf(acc, nalDataStart, end), width, height, surfaceNow);
                }
            }
            nalDataStart = dataStart;
            currentStartCodePos = sc;
            searchFrom = dataStart;
        }
        if (currentStartCodePos >= 0) {
            // Keep the trailing NAL *including* its start code: the next read only
            // appends bytes, so without the start code the parser would treat the
            // surviving NAL body as garbage and silently drop it (losing every NAL
            // that straddles a TCP read boundary, keyframes included).
            int keep = accLen - currentStartCodePos;
            if (keep > 0) {
                System.arraycopy(acc, currentStartCodePos, acc, 0, keep);
            }
            accLen = keep;
            accumulatorLen = accLen;
        } else {
            // No start code at all yet: keep at most the two trailing zeros that could
            // be the beginning of a split start code.
            int keep = Math.min(accLen, 2);
            if (keep > 0) {
                System.arraycopy(acc, accLen - keep, acc, 0, keep);
            }
            accLen = keep;
            accumulatorLen = accLen;
        }
    }

    private static int findStartCode(byte[] b, int from, int len) {
        for (int i = from; i + 2 < len; i++) {
            if (b[i] == 0 && b[i + 1] == 0 && b[i + 2] == 1) {
                return i;
            }
        }
        return -1;
    }

    private static byte[] copyOf(byte[] b, int start, int end) {
        byte[] out = new byte[end - start];
        System.arraycopy(b, start, out, 0, out.length);
        return out;
    }

    private void handleNal(byte[] nal, int width, int height, Surface surfaceNow) throws IOException {
        if (nal.length < 1) {
            return;
        }
        nalsParsed++;
        int type = nal[0] & 0x1F;
        lastNalType = type;
        if (type >= 0 && type < typeHistogram.length) {
            typeHistogram[type]++;
        }
        if (nalsParsed <= 20) {
            Log.i(TAG, "nal #" + nalsParsed + " type=" + type + " size=" + nal.length
                    + " codec=" + (codec != null));
        }

        if (codec == null) {
            // Still collecting the codec-specific data (SPS + PPS) before configuring.
            if (type == 7) {
                sps = nal;
                Log.i(TAG, "got SPS (" + nal.length + " bytes)");
            } else if (type == 8) {
                pps = nal;
                Log.i(TAG, "got PPS (" + nal.length + " bytes)");
            }
            if (sps != null && pps != null) {
                configureCodec(sps, pps, width, height, surfaceNow);
            }
            return;
        }

        if (type == 7 || type == 8 || type == 9) {
            // Parameter sets are delivered via csd-0/csd-1; duplicates are ignored.
            // Access-unit delimiters carry no information we need.
            return;
        }

        boolean isVcl = type >= 1 && type <= 5;
        if (isVcl) {
            if (accessUnitHasVcl && startsNewAccessUnit(nal)) {
                flushAccessUnit();
            }
            accessUnit.add(nal);
            accessUnitHasVcl = true;
            accessUnitSize = accessUnit.size();
            accessUnitHasVclVolatile = true;
        } else {
            // SEI and friends: normally prefix the next frame.
            if (accessUnitHasVcl) {
                flushAccessUnit();
            }
            accessUnit.add(nal);
            accessUnitSize = accessUnit.size();
        }
    }

    /**
     * first_mb_in_slice == 0 marks the start of a new access unit. Parsing just the first
     * few bytes is enough (and avoids materialising the whole slice header).
     */
    private static boolean startsNewAccessUnit(byte[] nal) {
        if (nal.length < 2) {
            return true;
        }
        int limit = Math.min(nal.length - 1, 32);
        byte[] raw = new byte[limit];
        int zeros = 0;
        int out = 0;
        for (int i = 1; i <= limit; i++) {
            int b = nal[i] & 0xFF;
            if (zeros >= 2 && b == 3) {
                zeros = 0; // emulation prevention byte
                continue;
            }
            if (out < raw.length) {
                raw[out++] = (byte) b;
            }
            if (b == 0) {
                zeros++;
            } else {
                zeros = 0;
            }
        }
        int bitPos = 0;
        int leadingZeros = 0;
        while (bitPos < out * 8) {
            int bit = (raw[bitPos >> 3] >> (7 - (bitPos & 7))) & 1;
            bitPos++;
            if (bit == 1) {
                return leadingZeros == 0; // ue(v) == 0  ->  first_mb_in_slice == 0
            }
            leadingZeros++;
            if (leadingZeros > 31) {
                return true;
            }
        }
        return true;
    }

    private void flushAccessUnit() throws IOException {
        if (accessUnit.isEmpty()) {
            return;
        }
        int total = 0;
        for (int i = 0; i < accessUnit.size(); i++) {
            total += 4 + accessUnit.get(i).length;
        }
        byte[] sample = new byte[total];
        int off = 0;
        for (int i = 0; i < accessUnit.size(); i++) {
            byte[] nal = accessUnit.get(i);
            sample[off++] = 0;
            sample[off++] = 0;
            sample[off++] = 0;
            sample[off++] = 1;
            System.arraycopy(nal, 0, sample, off, nal.length);
            off += nal.length;
        }
        int nalCount = accessUnit.size();
        accessUnit.clear();
        accessUnitHasVcl = false;
        accessUnitSize = 0;
        accessUnitHasVclVolatile = false;
        flushes++;
        if (flushes <= 10) {
            Log.i(TAG, "flush AU #" + flushes + ": nals=" + nalCount + " size=" + sample.length);
        }
        feedSample(sample, ptsUs);
        ptsUs += FRAME_PTS_US;
    }

    // ---------------------------------------------------------------- MediaCodec

    private void configureCodec(byte[] spsNal, byte[] ppsNal, int width, int height,
                                Surface surfaceNow) throws IOException {
        if (surfaceNow == null || !surfaceNow.isValid()) {
            throw new IOException("cannot configure decoder: surface invalid");
        }
        releaseCodec();
        MediaCodec c = null;
        try {
            MediaFormat format = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, width, height);
            format.setByteBuffer("csd-0", withStartCode(spsNal));
            format.setByteBuffer("csd-1", withStartCode(ppsNal));
            format.setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, MAX_INPUT_SIZE);
            c = MediaCodec.createDecoderByType(MediaFormat.MIMETYPE_VIDEO_AVC);
            c.configure(format, surfaceNow, null, 0);
            c.start();
            codec = c;
            ptsUs = 0;
            renderedFrames = 0;
            samplesFed = 0;
            feedLogs = 0;
            drainLogs = 0;
            accessUnit.clear();
            accessUnitHasVcl = false;
            Log.i(TAG, "decoder started: " + width + "x" + height
                    + " sps=" + spsNal.length + "B pps=" + ppsNal.length + "B surface="
                    + surfaceNow);
        } catch (IOException e) {
            releaseLocalCodec(c);
            throw e;
        } catch (Throwable t) {
            releaseLocalCodec(c);
            throw new IOException("decoder configure failed: " + t, t);
        }
    }

    private static ByteBuffer withStartCode(byte[] nal) {
        ByteBuffer buffer = ByteBuffer.allocate(nal.length + 4);
        buffer.put((byte) 0);
        buffer.put((byte) 0);
        buffer.put((byte) 0);
        buffer.put((byte) 1);
        buffer.put(nal);
        buffer.flip();
        return buffer;
    }

    private void feedSample(byte[] sample, long ptsUsValue) throws IOException {
        MediaCodec c = codec;
        if (c == null) {
            return;
        }
        int index = -1;
        long deadline = android.os.SystemClock.elapsedRealtime() + 2000;
        while (true) {
            setStage(STAGE_WAIT_INPUT_BUFFER);
            try {
                index = c.dequeueInputBuffer(50000);
            } catch (MediaCodec.CodecException e) {
                throw new IOException("dequeueInputBuffer failed: " + e, e);
            }
            setStage(STAGE_DRAIN_OUTPUT);
            drainOutputs();
            if (index >= 0) {
                break;
            }
            if (!running) {
                return;
            }
            if (android.os.SystemClock.elapsedRealtime() > deadline) {
                samplesDropped++;
                if (samplesDropped % 10 == 1) {
                    Log.w(TAG, "dropped access unit #" + samplesDropped + " (" + sample.length
                            + " bytes): no input buffer after 2 s");
                }
                return;
            }
        }
        if (feedLogs < 5) {
            feedLogs++;
            Log.i(TAG, "got input buffer " + index + " for sample sized " + sample.length);
        }
        setStage(STAGE_FEED_SAMPLE);
        ByteBuffer input = c.getInputBuffer(index);
        if (input == null) {
            Log.w(TAG, "getInputBuffer(" + index + ") returned null");
            return;
        }
        input.clear();
        if (sample.length > input.capacity()) {
            Log.w(TAG, "access unit too large for decoder input buffer: "
                    + sample.length + " > " + input.capacity());
            c.queueInputBuffer(index, 0, 0, ptsUsValue, 0);
            return;
        }
        input.put(sample);
        c.queueInputBuffer(index, 0, sample.length, ptsUsValue, 0);
        samplesFed++;
        setStage(STAGE_DRAIN_OUTPUT);
        drainOutputs();
    }

    private void drainOutputs() throws IOException {
        MediaCodec c = codec;
        if (c == null) {
            return;
        }
        MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
        while (true) {
            int out;
            try {
                out = c.dequeueOutputBuffer(info, 0);
            } catch (MediaCodec.CodecException e) {
                throw new IOException("dequeueOutputBuffer failed: " + e, e);
            }
            if (drainLogs < 20) {
                drainLogs++;
                Log.i(TAG, "dequeueOutputBuffer -> " + out);
            }
            if (out >= 0) {
                setStage(STAGE_DRAIN_OUTPUT);
                c.releaseOutputBuffer(out, true);
                renderedFrames++;
                if (renderedFrames == 1) {
                    Log.i(TAG, "first decoded frame rendered to surface!");
                } else if (renderedFrames % 300 == 0) {
                    Log.i(TAG, "rendered " + renderedFrames + " frames");
                }
            } else if (out == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                try {
                    Log.i(TAG, "decoder output format changed: " + c.getOutputFormat());
                } catch (RuntimeException e) {
                    Log.w(TAG, "could not read output format: " + e.getMessage());
                }
            } else if (out == MediaCodec.INFO_OUTPUT_BUFFERS_CHANGED) {
                Log.i(TAG, "decoder output buffers changed");
            } else {
                break; // INFO_TRY_AGAIN_LATER
            }
        }
    }

    private void releaseCodec() {
        MediaCodec c = codec;
        codec = null;
        releaseLocalCodec(c);
    }

    private static void releaseLocalCodec(MediaCodec c) {
        if (c == null) {
            return;
        }
        try {
            c.stop();
        } catch (RuntimeException ignored) {
            // codec may not have been started
        }
        try {
            c.release();
        } catch (RuntimeException ignored) {
            // nothing to do
        }
    }

    private void resetParser() {
        accLen = 0;
        sps = null;
        pps = null;
        accessUnit.clear();
        accessUnitHasVcl = false;
        ptsUs = 0;
        feedLogs = 0;
        drainLogs = 0;
    }

    // ---------------------------------------------------------------- watchdog

    private void setStage(int newStage) {
        if (stage != newStage) {
            stage = newStage;
            stageChangedAt = android.os.SystemClock.elapsedRealtime();
        }
    }

    private void watchdogLoop() {
        while (running) {
            sleepQuietly(2000);
            if (!running) {
                break;
            }
            long now = android.os.SystemClock.elapsedRealtime();
            long stuckMs = now - stageChangedAt;
            StringBuilder types = new StringBuilder();
            for (int i = 1; i < 10; i++) {
                if (typeHistogram[i] > 0) {
                    types.append(i).append(':').append(typeHistogram[i]).append(' ');
                }
            }
            Log.i(TAG, "watchdog: stage=" + stageName(stage) + " stuckMs=" + stuckMs
                    + " codec=" + (codec != null) + " bytes=" + bytesRead
                    + " nals=" + nalsParsed + " types=[" + types.toString().trim() + "]"
                    + " auSize=" + accessUnitSize + " auVcl=" + accessUnitHasVclVolatile
                    + " accLen=" + accumulatorLen + " flushes=" + flushes
                    + " fed=" + samplesFed + " dropped=" + samplesDropped
                    + " rendered=" + renderedFrames + " reads=" + readCalls
                    + " lastNal=" + lastNalType);
            if (stuckMs > 5000 && samplesFed > 0 && renderedFrames == 0) {
                Log.w(TAG, "watchdog: decoder consumed " + samplesFed
                        + " samples but rendered nothing; stage=" + stageName(stage));
            }
        }
    }

    private void resetSessionDiagnostics() {
        bytesRead = 0;
        nalsParsed = 0;
        samplesFed = 0;
        samplesDropped = 0;
        renderedFrames = 0;
        readCalls = 0;
        flushes = 0;
        lastNalType = -1;
        accessUnitSize = 0;
        accessUnitHasVclVolatile = false;
        accumulatorLen = 0;
        for (int i = 0; i < typeHistogram.length; i++) {
            typeHistogram[i] = 0;
        }
    }

    private static String stageName(int value) {
        if (value >= 0 && value < STAGE_NAMES.length) {
            return STAGE_NAMES[value];
        }
        return "UNKNOWN(" + value + ")";
    }

    // ------------------------------------------------------------------ helpers

    private static void sleepQuietly(long millis) {
        try {
            Thread.sleep(millis);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    private static void closeQuietly(Socket s) {
        if (s == null) {
            return;
        }
        try {
            s.close();
        } catch (IOException ignored) {
            // nothing to do
        }
    }
}
