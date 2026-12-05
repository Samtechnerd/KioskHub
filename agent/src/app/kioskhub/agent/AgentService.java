package app.kioskhub.agent;

import java.util.Locale;
import java.security.MessageDigest;
import java.io.OutputStream;
import android.provider.MediaStore;
import android.net.Uri;
import android.database.Cursor;
import android.content.ContentValues;
import android.content.ContentUris;
import android.content.ContentResolver;
import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.GestureDescription;
import android.app.ActivityManager;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.graphics.Bitmap;
import android.graphics.Path;
import android.hardware.HardwareBuffer;
import android.net.wifi.WifiManager;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Environment;
import android.os.PowerManager;
import android.os.StatFs;
import android.os.SystemClock;
import android.util.DisplayMetrics;
import android.view.Display;
import android.view.WindowManager;
import android.view.accessibility.AccessibilityEvent;
import java.io.ByteArrayOutputStream;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONObject;

/**
 * KioskHub Agent: an accessibility service that lets the KioskHub server tap, swipe, press back/home and take
 * full-screen screenshots, through a small HTTP API on the LAN. Every request must carry the pairing code in
 * X-Agent-Key. It reads no window content.
 */
public class AgentService extends AccessibilityService {
  static final int PORT = 8091;
  static final String VERSION = "0.4.0";
  static volatile boolean running;

  private MiniHttp http;
  private volatile String foregroundPackage = "";
  private final Object shotLock = new Object();
  private byte[] lastShot;
  private long lastShotAt;

  @Override
  protected void onServiceConnected() {
    running = true;
    http = new MiniHttp(PORT, this::handle);
    http.start();
    // Bring the camera stream back after a restart, when it was switched on.
    if (StreamService.isEnabled(this) && StreamService.instance == null) {
      try {
        StreamService.setEnabled(this, true);
      } catch (Exception ignored) {
        // Android may refuse a camera service started from the background: the app's switch restarts it.
      }
    }
  }

  @Override
  public boolean onUnbind(Intent intent) {
    running = false;
    if (http != null) http.stop();
    return super.onUnbind(intent);
  }

  @Override
  public void onDestroy() {
    running = false;
    if (http != null) http.stop();
    super.onDestroy();
  }

  @Override
  public void onAccessibilityEvent(AccessibilityEvent e) {
    if (e.getEventType() == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED && e.getPackageName() != null) {
      foregroundPackage = e.getPackageName().toString();
    }
  }

  @Override
  public void onInterrupt() {}

  // ---- HTTP API -------------------------------------------------------------------------------------------

  /** Private, link-local, loopback and CGNAT (Tailscale) senders only: the agent is not for the internet. */
  static boolean isLocal(java.net.InetAddress a) {
    if (a == null) return false;
    if (a.isLoopbackAddress() || a.isSiteLocalAddress() || a.isLinkLocalAddress()) return true;
    byte[] b = a.getAddress();
    if (b.length == 4) return (b[0] & 0xff) == 100 && (b[1] & 0xc0) == 64; // 100.64.0.0/10
    return (b[0] & 0xfe) == 0xfc; // IPv6 unique local fc00::/7
  }

  private MiniHttp.Response handle(MiniHttp.Request r) throws Exception {
    if (!isLocal(r.remote)) {
      return MiniHttp.Response.json(403, "{\"error\":\"Only local network requests are accepted\"}");
    }
    if (!AgentKey.matches(this, r.header("x-agent-key"))) {
      return MiniHttp.Response.json(401, "{\"error\":\"Wrong or missing agent code\"}");
    }
    String route = r.method + " " + r.path;
    switch (route) {
      case "POST " + MiniHttp.UPLOAD_PATH:
        return receiveFile(r);
      case "GET /v1/info":
        return ok(info());
      case "GET /v1/status":
        return ok(status());
      case "GET /v1/screenshot":
        return screenshot();
      case "POST /v1/tap":
        {
          JSONObject b = new JSONObject(r.bodyText());
          return gesture(stroke(b.getDouble("x"), b.getDouble("y"), b.getDouble("x"), b.getDouble("y"), 60));
        }
      case "POST /v1/long_press":
        {
          JSONObject b = new JSONObject(r.bodyText());
          return gesture(stroke(b.getDouble("x"), b.getDouble("y"), b.getDouble("x"), b.getDouble("y"), 800));
        }
      case "POST /v1/swipe":
        {
          JSONObject b = new JSONObject(r.bodyText());
          int ms = Math.max(50, Math.min(3000, b.optInt("ms", 300)));
          return gesture(stroke(b.getDouble("x1"), b.getDouble("y1"), b.getDouble("x2"), b.getDouble("y2"), ms));
        }
      case "POST /v1/global":
        {
          int action = globalAction(new JSONObject(r.bodyText()).optString("action"));
          if (action < 0) return MiniHttp.Response.json(400, "{\"error\":\"Unknown action\"}");
          return performGlobalAction(action)
              ? ok(new JSONObject().put("ok", true))
              : MiniHttp.Response.json(500, "{\"error\":\"Action refused\"}");
        }
      default:
        return MiniHttp.Response.json(404, "{\"error\":\"Not found\"}");
    }
  }

  private static MiniHttp.Response ok(JSONObject o) {
    return MiniHttp.Response.json(200, o.toString());
  }

  /** Save an upload in the Downloads folder, replacing a file of the same name that the agent put there. */
  private MiniHttp.Response receiveFile(MiniHttp.Request r) throws Exception {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
      return MiniHttp.Response.json(501, "{\"error\":\"Needs Android 10 or later\"}");
    }
    String header = r.header("x-file-name");
    String name = header == null ? "" : java.net.URLDecoder.decode(header, "UTF-8");
    name = name.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_").trim();
    if (name.isEmpty() || name.startsWith(".") || name.length() > 200) {
      return MiniHttp.Response.json(400, "{\"error\":\"Bad file name\"}");
    }
    ContentResolver cr = getContentResolver();
    Uri downloads = MediaStore.Downloads.EXTERNAL_CONTENT_URI;
    ContentValues v = new ContentValues();
    v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
    v.put(MediaStore.MediaColumns.MIME_TYPE, "application/octet-stream");
    v.put(MediaStore.MediaColumns.IS_PENDING, 1);
    Uri item = cr.insert(downloads, v);
    if (item == null) return MiniHttp.Response.json(500, "{\"error\":\"Could not create the file\"}");
    boolean saved = false;
    try {
      MessageDigest sha = MessageDigest.getInstance("SHA-256");
      try (OutputStream out = cr.openOutputStream(item)) {
        byte[] buf = new byte[64 * 1024];
        long left = r.length;
        while (left > 0) {
          int n = r.stream.read(buf, 0, (int) Math.min(buf.length, left));
          if (n < 0) return MiniHttp.Response.json(400, "{\"error\":\"Upload was cut off\"}");
          out.write(buf, 0, n);
          sha.update(buf, 0, n);
          left -= n;
        }
      }
      StringBuilder hex = new StringBuilder();
      for (byte b : sha.digest()) hex.append(String.format(Locale.ROOT, "%02x", b & 0xff));
      if (!hex.toString().equals(r.header("x-file-sha256"))) {
        return MiniHttp.Response.json(400, "{\"error\":\"The file arrived damaged\"}");
      }
      // Only the new, complete copy replaces the old one. (Android only lets us see our own files here.)
      cr.delete(downloads, MediaStore.MediaColumns.DISPLAY_NAME + "=? AND " + MediaStore.MediaColumns._ID + "!=?",
          new String[] {name, String.valueOf(ContentUris.parseId(item))});
      ContentValues done = new ContentValues();
      done.put(MediaStore.MediaColumns.IS_PENDING, 0);
      done.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
      cr.update(item, done, null, null);
      saved = true;
    } finally {
      if (!saved) cr.delete(item, null, null);
    }
    String stored = name;
    try (Cursor c = cr.query(item, new String[] {MediaStore.MediaColumns.DISPLAY_NAME}, null, null, null)) {
      if (c != null && c.moveToFirst()) stored = c.getString(0);
    }
    return ok(new JSONObject().put("name", stored).put("folder", "Download"));
  }

  private DisplayMetrics metrics() {
    DisplayMetrics m = new DisplayMetrics();
    WindowManager wm = (WindowManager) getSystemService(Context.WINDOW_SERVICE);
    wm.getDefaultDisplay().getRealMetrics(m);
    return m;
  }

  private JSONObject info() throws Exception {
    DisplayMetrics m = metrics();
    return new JSONObject()
        .put("agent", "kioskhub-agent")
        .put("version", VERSION)
        .put("android", Build.VERSION.RELEASE)
        .put("sdk", Build.VERSION.SDK_INT)
        .put("model", Build.MODEL)
        .put("manufacturer", Build.MANUFACTURER)
        .put("screen", new JSONObject().put("width", m.widthPixels).put("height", m.heightPixels))
        .put("can_screenshot", Build.VERSION.SDK_INT >= Build.VERSION_CODES.R)
        .put("can_gesture", true)
        .put("can_receive_files", Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q)
        .put("rtsp", rtspInfo());
  }

  private JSONObject rtspInfo() throws Exception {
    StreamService s = StreamService.instance;
    JSONObject o =
        new JSONObject()
            .put("enabled", StreamService.isEnabled(this))
            .put("running", s != null)
            .put("port", RtspServer.PORT)
            .put("path", RtspServer.PATH)
            .put("user", "kioskhub");
    if (s != null && s.camera() != null) {
      o.put("camera_on", s.camera().isRunning());
      if (s.camera().error() != null) o.put("error", s.camera().error());
    }
    return o;
  }

  private JSONObject status() throws Exception {
    JSONObject o = new JSONObject().put("foreground_app", foregroundPackage);
    Intent bat = registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
    if (bat != null) {
      int level = bat.getIntExtra(BatteryManager.EXTRA_LEVEL, -1);
      int scale = bat.getIntExtra(BatteryManager.EXTRA_SCALE, 100);
      int st = bat.getIntExtra(BatteryManager.EXTRA_STATUS, -1);
      o.put(
          "battery",
          new JSONObject()
              .put("level", level >= 0 ? Math.round(level * 100f / scale) : JSONObject.NULL)
              .put(
                  "charging",
                  st == BatteryManager.BATTERY_STATUS_CHARGING || st == BatteryManager.BATTERY_STATUS_FULL)
              .put("temperature_c", bat.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, 0) / 10.0)
              .put("health", bat.getIntExtra(BatteryManager.EXTRA_HEALTH, 0)));
    }
    PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
    o.put("screen_on", pm.isInteractive());
    o.put("uptime_seconds", SystemClock.elapsedRealtime() / 1000);
    WifiManager wifi = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
    if (wifi != null && wifi.getConnectionInfo() != null) o.put("wifi_rssi", wifi.getConnectionInfo().getRssi());
    StatFs fs = new StatFs(Environment.getDataDirectory().getPath());
    o.put("storage_free_mb", fs.getAvailableBytes() / (1024 * 1024));
    ActivityManager am = (ActivityManager) getSystemService(Context.ACTIVITY_SERVICE);
    ActivityManager.MemoryInfo mi = new ActivityManager.MemoryInfo();
    am.getMemoryInfo(mi);
    o.put("memory_free_mb", mi.availMem / (1024 * 1024));
    return o;
  }

  private static int globalAction(String a) {
    switch (a) {
      case "back":
        return GLOBAL_ACTION_BACK;
      case "home":
        return GLOBAL_ACTION_HOME;
      case "recents":
        return GLOBAL_ACTION_RECENTS;
      case "notifications":
        return GLOBAL_ACTION_NOTIFICATIONS;
      case "quick_settings":
        return GLOBAL_ACTION_QUICK_SETTINGS;
      case "power_dialog":
        return GLOBAL_ACTION_POWER_DIALOG;
      case "lock_screen":
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.P ? GLOBAL_ACTION_LOCK_SCREEN : -1;
      default:
        return -1;
    }
  }

  // ---- Gestures ---------------------------------------------------------------------------------------------

  private static double clamp(double v) {
    return Double.isNaN(v) ? 0 : Math.max(0, Math.min(1, v));
  }

  /** Coordinates are fractions of the screen (0..1), so they match the screenshot whatever its scale. */
  private GestureDescription stroke(double x1, double y1, double x2, double y2, long ms) {
    DisplayMetrics m = metrics();
    float w = m.widthPixels - 1, h = m.heightPixels - 1;
    Path p = new Path();
    p.moveTo((float) clamp(x1) * w, (float) clamp(y1) * h);
    if (x1 != x2 || y1 != y2) p.lineTo((float) clamp(x2) * w, (float) clamp(y2) * h);
    return new GestureDescription.Builder()
        .addStroke(new GestureDescription.StrokeDescription(p, 0, ms))
        .build();
  }

  private MiniHttp.Response gesture(GestureDescription g) throws Exception {
    CountDownLatch done = new CountDownLatch(1);
    AtomicBoolean completed = new AtomicBoolean(false);
    boolean accepted =
        dispatchGesture(
            g,
            new GestureResultCallback() {
              @Override
              public void onCompleted(GestureDescription d) {
                completed.set(true);
                done.countDown();
              }

              @Override
              public void onCancelled(GestureDescription d) {
                done.countDown();
              }
            },
            null);
    if (!accepted) return MiniHttp.Response.json(500, "{\"error\":\"Gesture refused\"}");
    done.await(5, TimeUnit.SECONDS);
    return completed.get()
        ? ok(new JSONObject().put("ok", true))
        : MiniHttp.Response.json(500, "{\"error\":\"Gesture cancelled\"}");
  }

  // ---- Screenshots ------------------------------------------------------------------------------------------

  private MiniHttp.Response screenshot() throws Exception {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
      return MiniHttp.Response.json(501, "{\"error\":\"Screenshots need Android 11 or later\"}");
    }
    synchronized (shotLock) {
      // Android allows about three screenshots a second; reuse a very recent frame.
      if (lastShot != null && SystemClock.elapsedRealtime() - lastShotAt < 400) {
        return new MiniHttp.Response(200, "image/jpeg", lastShot);
      }
      AtomicReference<byte[]> out = new AtomicReference<>();
      AtomicReference<String> err = new AtomicReference<>();
      CountDownLatch done = new CountDownLatch(1);
      takeScreenshot(
          Display.DEFAULT_DISPLAY,
          getMainExecutor(),
          new TakeScreenshotCallback() {
            @Override
            public void onSuccess(ScreenshotResult r) {
              try (HardwareBuffer hb = r.getHardwareBuffer()) {
                Bitmap hw = Bitmap.wrapHardwareBuffer(hb, r.getColorSpace());
                if (hw == null) throw new IllegalStateException("no bitmap");
                Bitmap sw = hw.copy(Bitmap.Config.ARGB_8888, false);
                hw.recycle();
                ByteArrayOutputStream b = new ByteArrayOutputStream();
                sw.compress(Bitmap.CompressFormat.JPEG, 75, b);
                sw.recycle();
                out.set(b.toByteArray());
              } catch (Exception e) {
                err.set(e.getClass().getSimpleName());
              }
              done.countDown();
            }

            @Override
            public void onFailure(int code) {
              err.set("Screenshot failed (" + code + ")");
              done.countDown();
            }
          });
      if (!done.await(5, TimeUnit.SECONDS)) return MiniHttp.Response.json(504, "{\"error\":\"Timed out\"}");
      if (out.get() == null) {
        if (lastShot != null) return new MiniHttp.Response(200, "image/jpeg", lastShot);
        return MiniHttp.Response.json(500, new JSONObject().put("error", err.get()).toString());
      }
      lastShot = out.get();
      lastShotAt = SystemClock.elapsedRealtime();
      return new MiniHttp.Response(200, "image/jpeg", lastShot);
    }
  }
}
