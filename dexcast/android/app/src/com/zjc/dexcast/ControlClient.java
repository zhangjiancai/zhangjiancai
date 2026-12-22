package com.zjc.dexcast;

import android.util.Log;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;

/**
 * Control channel client (TCP 127.0.0.1:27184).
 *
 * Newline-delimited UTF-8 JSON. App -> PC messages: "hello" (sent once per connection
 * and whenever the known source size changes) plus "touch" down/move/up events with
 * source-pixel coordinates. Incoming lines are only logged (PC -> App is optional v1).
 *
 * Touches arrive on the UI thread, so all socket I/O happens on dedicated background
 * threads: the UI thread only enqueues JSON lines (Android blocks network on the main
 * thread with NetworkOnMainThreadException).
 */
public class ControlClient {

    private static final String TAG = "DexCastControl";

    private static final int CONNECT_TIMEOUT_MS = 3000;
    private static final int RECONNECT_DELAY_MS = 1000;
    private static final int MAX_QUEUED_LINES = 512;

    private final String host;
    private final int port;

    private final Object lock = new Object(); // guards socket/out
    private final Object queueLock = new Object(); // guards queue
    private final ArrayDeque<String> queue = new ArrayDeque<String>();

    private volatile boolean running;
    private Thread coordinatorThread;
    private Thread writerThread;

    // guarded by lock
    private Socket socket;
    private OutputStream out;

    private volatile int sourceW;
    private volatile int sourceH;

    public ControlClient(String host, int port) {
        this.host = host;
        this.port = port;
    }

    public synchronized void start() {
        if (running) {
            return;
        }
        running = true;
        writerThread = new Thread(new Runnable() {
            @Override
            public void run() {
                writerLoop();
            }
        }, "DexCastControlWriter");
        writerThread.setDaemon(true);
        writerThread.start();
        coordinatorThread = new Thread(new Runnable() {
            @Override
            public void run() {
                coordinatorLoop();
            }
        }, "DexCastControlCoord");
        coordinatorThread.setDaemon(true);
        coordinatorThread.start();
    }

    public void shutdown() {
        running = false;
        synchronized (queueLock) {
            queueLock.notifyAll();
        }
        synchronized (lock) {
            closeQuietly(socket);
            out = null;
        }
        joinQuietly(writerThread);
        joinQuietly(coordinatorThread);
    }

    /** Source size from the video channel; sent to the relay as a hello message. */
    public void updateSourceSize(int width, int height) {
        sourceW = width;
        sourceH = height;
        synchronized (lock) {
            if (out == null) {
                return;
            }
        }
        enqueue("{\"t\":\"hello\",\"w\":" + width + ",\"h\":" + height + "}");
    }

    /** Single-finger touch event in source-pixel coordinates. Safe to call on the UI thread. */
    public void sendTouch(String action, int x, int y) {
        enqueue("{\"t\":\"touch\",\"a\":\"" + action + "\",\"x\":" + x + ",\"y\":" + y + "}");
    }

    /** Reserved by protocol v1 (DeX Back); not wired to any key yet. */
    public void sendKeyBack() {
        enqueue("{\"t\":\"key\",\"k\":\"back\"}");
    }

    // ---------------------------------------------------------------- internals

    private void enqueue(String line) {
        synchronized (queueLock) {
            if (queue.size() >= MAX_QUEUED_LINES) {
                // Relay is not keeping up (or not connected): drop, touches are ephemeral.
                return;
            }
            queue.addLast(line);
            queueLock.notifyAll();
        }
    }

    private void writerLoop() {
        Log.i(TAG, "writer thread started");
        while (running) {
            String line;
            synchronized (queueLock) {
                while (running && queue.isEmpty()) {
                    try {
                        queueLock.wait(500);
                    } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                        return;
                    }
                }
                if (!running) {
                    return;
                }
                line = queue.pollFirst();
            }
            if (line == null) {
                continue;
            }
            synchronized (lock) {
                if (out == null) {
                    continue; // dropped, connection manager will re-hello on reconnect
                }
                try {
                    out.write((line + "\n").getBytes(StandardCharsets.UTF_8));
                    out.flush();
                } catch (IOException e) {
                    Log.w(TAG, "control write failed: " + e.getMessage());
                    closeQuietly(socket);
                }
            }
        }
        Log.i(TAG, "writer thread stopped");
    }

    private void coordinatorLoop() {
        while (running) {
            Socket s = null;
            try {
                s = new Socket();
                s.setTcpNoDelay(true);
                s.connect(new InetSocketAddress(host, port), CONNECT_TIMEOUT_MS);
                synchronized (lock) {
                    socket = s;
                    out = s.getOutputStream();
                }
                Log.i(TAG, "control connected to " + host + ":" + port);
                int w = sourceW;
                int h = sourceH;
                if (w > 0 && h > 0) {
                    synchronized (lock) {
                        if (out != null) {
                            out.write(("{\"t\":\"hello\",\"w\":" + w + ",\"h\":" + h + "}\n")
                                    .getBytes(StandardCharsets.UTF_8));
                            out.flush();
                        }
                    }
                }
                BufferedReader reader = new BufferedReader(
                        new InputStreamReader(s.getInputStream(), StandardCharsets.UTF_8));
                String line;
                while (running && (line = reader.readLine()) != null) {
                    Log.i(TAG, "pc->app: " + line);
                }
            } catch (IOException e) {
                if (running) {
                    Log.w(TAG, "control session ended: " + e.getMessage());
                }
            } finally {
                synchronized (lock) {
                    out = null;
                    socket = null;
                }
                closeQuietly(s);
            }
            if (running) {
                sleepQuietly(RECONNECT_DELAY_MS);
            }
        }
        Log.i(TAG, "control coordinator stopped");
    }

    private static void joinQuietly(Thread t) {
        if (t == null) {
            return;
        }
        try {
            t.join(2000);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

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
