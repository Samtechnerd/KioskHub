package app.kioskhub.agent;

import android.annotation.SuppressLint;
import android.content.Context;
import android.hardware.camera2.CameraAccessException;
import android.hardware.camera2.CameraCaptureSession;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraDevice;
import android.hardware.camera2.CameraManager;
import android.hardware.camera2.CaptureRequest;
import android.hardware.camera2.params.StreamConfigurationMap;
import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaFormat;
import android.os.Bundle;
import android.os.Handler;
import android.os.HandlerThread;
import android.util.Log;
import android.util.Range;
import android.util.Size;
import android.view.Surface;
import java.nio.ByteBuffer;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;

/**
 * Front camera → H.264 (hardware encoder). Starts when the first viewer subscribes and stops a little after the
 * last one leaves, so the camera is only on while someone watches.
 */
final class CameraStreamer {
  interface Listener {
    /** One access unit (a frame): its NAL units without start codes. */
    void onFrame(List<byte[]> nals, long ptsUs, boolean keyFrame);
  }

  private static final String TAG = "KioskHubAgent";
  static final int WIDTH = 1280, HEIGHT = 720, FPS = 15, BITRATE = 2_000_000;

  private final Context context;
  private final CopyOnWriteArrayList<Listener> listeners = new CopyOnWriteArrayList<>();
  private final Object lock = new Object();
  private HandlerThread thread;
  private Handler handler;
  private CameraDevice camera;
  private CameraCaptureSession session;
  private MediaCodec codec;
  private Surface input;
  private Thread drain;
  private volatile boolean running;
  private volatile byte[] sps, pps;
  private volatile String error;
  private long idleSince;
  private Size size = new Size(WIDTH, HEIGHT);

  CameraStreamer(Context c) {
    this.context = c.getApplicationContext();
  }

  byte[] sps() {
    return sps;
  }

  byte[] pps() {
    return pps;
  }

  String error() {
    return error;
  }

  boolean isRunning() {
    return running;
  }

  Size size() {
    return size;
  }

  void addListener(Listener l) {
    listeners.add(l);
    requestKeyFrame();
  }

  void removeListener(Listener l) {
    listeners.remove(l);
    if (listeners.isEmpty()) idleSince = System.currentTimeMillis();
  }

  /** Starts the camera if needed and waits for the encoder's SPS/PPS. */
  boolean ensureStarted(long waitMs) {
    synchronized (lock) {
      if (!running) start();
    }
    long end = System.currentTimeMillis() + waitMs;
    while ((sps == null || pps == null) && error == null && System.currentTimeMillis() < end) {
      try {
        Thread.sleep(50);
      } catch (InterruptedException e) {
        return false;
      }
    }
    idleSince = System.currentTimeMillis();
    return sps != null && pps != null;
  }

  /** Called periodically: stops the camera after 20 s without viewers. */
  void maybeStop() {
    synchronized (lock) {
      if (running && listeners.isEmpty() && System.currentTimeMillis() - idleSince > 20_000) stop();
    }
  }

  void forceStop() {
    synchronized (lock) {
      if (running) stop();
    }
  }

  void requestKeyFrame() {
    MediaCodec c = codec;
    if (c == null) return;
    try {
      Bundle b = new Bundle();
      b.putInt(MediaCodec.PARAMETER_KEY_REQUEST_SYNC_FRAME, 0);
      c.setParameters(b);
    } catch (Exception ignored) {
    }
  }

  @SuppressLint("MissingPermission")
  private void start() {
    error = null;
    sps = pps = null;
    try {
      CameraManager cm = (CameraManager) context.getSystemService(Context.CAMERA_SERVICE);
      String id = pickCamera(cm);
      if (id == null) {
        error = "No camera on this device";
        return;
      }
      StreamConfigurationMap map =
          cm.getCameraCharacteristics(id).get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP);
      size = pickSize(map == null ? null : map.getOutputSizes(MediaCodec.class));

      MediaFormat f = MediaFormat.createVideoFormat("video/avc", size.getWidth(), size.getHeight());
      f.setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface);
      f.setInteger(MediaFormat.KEY_BIT_RATE, BITRATE);
      f.setInteger(MediaFormat.KEY_FRAME_RATE, FPS);
      f.setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 2);
      codec = MediaCodec.createEncoderByType("video/avc");
      codec.configure(f, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
      input = codec.createInputSurface();
      codec.start();
      running = true;

      thread = new HandlerThread("kioskhub-camera");
      thread.start();
      handler = new Handler(thread.getLooper());
      drain = new Thread(this::drainLoop, "kioskhub-encoder");
      drain.start();
      cm.openCamera(id, cameraCallback, handler);
    } catch (Exception e) {
      Log.w(TAG, "camera start failed", e);
      error = "Camera: " + e.getMessage();
      stop();
    }
  }

  private void stop() {
    running = false;
    try {
      if (session != null) session.close();
    } catch (Exception ignored) {
    }
    try {
      if (camera != null) camera.close();
    } catch (Exception ignored) {
    }
    session = null;
    camera = null;
    try {
      if (drain != null) drain.join(1000);
    } catch (InterruptedException ignored) {
    }
    try {
      if (codec != null) {
        codec.stop();
        codec.release();
      }
    } catch (Exception ignored) {
    }
    codec = null;
    if (input != null) input.release();
    input = null;
    if (thread != null) thread.quitSafely();
    thread = null;
    sps = pps = null;
  }

  private static String pickCamera(CameraManager cm) throws CameraAccessException {
    String any = null;
    for (String id : cm.getCameraIdList()) {
      Integer facing = cm.getCameraCharacteristics(id).get(CameraCharacteristics.LENS_FACING);
      if (facing != null && facing == CameraCharacteristics.LENS_FACING_FRONT) return id;
      if (any == null) any = id;
    }
    return any;
  }

  /** The largest size up to 1280x720, preferring 16:9. */
  private static Size pickSize(Size[] sizes) {
    if (sizes == null || sizes.length == 0) return new Size(WIDTH, HEIGHT);
    List<Size> ok = new ArrayList<>();
    for (Size s : sizes) if (s.getWidth() <= WIDTH && s.getHeight() <= HEIGHT) ok.add(s);
    if (ok.isEmpty()) return new Size(640, 480);
    Collections.sort(ok, (a, b) -> b.getWidth() * b.getHeight() - a.getWidth() * a.getHeight());
    for (Size s : ok) if (s.getWidth() * 9 == s.getHeight() * 16) return s;
    return ok.get(0);
  }

  private final CameraDevice.StateCallback cameraCallback =
      new CameraDevice.StateCallback() {
        @Override
        public void onOpened(CameraDevice c) {
          camera = c;
          try {
            c.createCaptureSession(
                Collections.singletonList(input),
                new CameraCaptureSession.StateCallback() {
                  @Override
                  public void onConfigured(CameraCaptureSession s) {
                    session = s;
                    try {
                      CaptureRequest.Builder rb = c.createCaptureRequest(CameraDevice.TEMPLATE_RECORD);
                      rb.addTarget(input);
                      rb.set(CaptureRequest.CONTROL_AE_TARGET_FPS_RANGE, new Range<>(FPS, FPS));
                      s.setRepeatingRequest(rb.build(), null, handler);
                    } catch (Exception e) {
                      error = "Camera: " + e.getMessage();
                    }
                  }

                  @Override
                  public void onConfigureFailed(CameraCaptureSession s) {
                    error = "Camera: could not configure the capture";
                  }
                },
                handler);
          } catch (Exception e) {
            error = "Camera: " + e.getMessage();
          }
        }

        @Override
        public void onDisconnected(CameraDevice c) {
          error = "Camera disconnected (another app may be using it)";
          c.close();
        }

        @Override
        public void onError(CameraDevice c, int code) {
          error =
              code == ERROR_CAMERA_IN_USE || code == ERROR_MAX_CAMERAS_IN_USE
                  ? "The camera is in use by another app"
                  : code == ERROR_CAMERA_DISABLED ? "The camera is disabled by policy" : "Camera error " + code;
          c.close();
        }
      };

  private void drainLoop() {
    MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
    while (running) {
      MediaCodec c = codec;
      if (c == null) break;
      int i;
      try {
        i = c.dequeueOutputBuffer(info, 20_000);
      } catch (Exception e) {
        break;
      }
      if (i == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
        MediaFormat f = c.getOutputFormat();
        ByteBuffer s = f.getByteBuffer("csd-0"), p = f.getByteBuffer("csd-1");
        if (s != null) sps = stripStart(bytes(s));
        if (p != null) pps = stripStart(bytes(p));
        continue;
      }
      if (i < 0) continue;
      ByteBuffer out = c.getOutputBuffer(i);
      if (out != null && info.size > 0) {
        out.position(info.offset);
        out.limit(info.offset + info.size);
        List<byte[]> nals = splitAnnexB(bytes(out));
        if ((info.flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0) {
          for (byte[] n : nals) {
            if ((n[0] & 0x1f) == 7) sps = n;
            else if ((n[0] & 0x1f) == 8) pps = n;
          }
        } else if (!nals.isEmpty()) {
          boolean key = (info.flags & MediaCodec.BUFFER_FLAG_KEY_FRAME) != 0;
          for (Listener l : listeners) {
            try {
              l.onFrame(nals, info.presentationTimeUs, key);
            } catch (Exception ignored) {
            }
          }
        }
      }
      try {
        c.releaseOutputBuffer(i, false);
      } catch (Exception ignored) {
      }
    }
  }

  private static byte[] bytes(ByteBuffer b) {
    byte[] a = new byte[b.remaining()];
    b.duplicate().get(a);
    return a;
  }

  private static byte[] stripStart(byte[] a) {
    List<byte[]> n = splitAnnexB(a);
    return n.isEmpty() ? a : n.get(0);
  }

  /** Split an Annex-B byte stream (00 00 01 / 00 00 00 01 start codes) into NAL units. */
  static List<byte[]> splitAnnexB(byte[] a) {
    List<byte[]> out = new ArrayList<>();
    int start = -1;
    int i = 0;
    while (i + 2 < a.length) {
      if (a[i] == 0 && a[i + 1] == 0 && (a[i + 2] == 1 || (i + 3 < a.length && a[i + 2] == 0 && a[i + 3] == 1))) {
        int sc = a[i + 2] == 1 ? 3 : 4;
        if (start >= 0) out.add(trim(a, start, i));
        start = i + sc;
        i += sc;
      } else {
        i++;
      }
    }
    if (start >= 0 && start < a.length) out.add(trim(a, start, a.length));
    if (start < 0 && a.length > 0) out.add(a); // no start codes: a single NAL
    return out;
  }

  private static byte[] trim(byte[] a, int from, int to) {
    while (to > from && a[to - 1] == 0) to--; // trailing zero bytes belong to the next start code
    byte[] n = new byte[to - from];
    System.arraycopy(a, from, n, 0, n.length);
    return n;
  }
}
