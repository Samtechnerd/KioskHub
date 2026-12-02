package app.kioskhub.agent;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Matrix;
import android.graphics.RectF;
import android.graphics.SurfaceTexture;
import android.graphics.Typeface;
import android.hardware.camera2.CameraAccessException;
import android.hardware.camera2.CameraCaptureSession;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraDevice;
import android.hardware.camera2.CameraManager;
import android.hardware.camera2.CaptureRequest;
import android.hardware.camera2.params.StreamConfigurationMap;
import android.graphics.ImageFormat;
import android.media.Image;
import android.media.ImageReader;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Looper;
import android.util.Size;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.Surface;
import android.view.TextureView;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import com.google.zxing.BarcodeFormat;
import com.google.zxing.BinaryBitmap;
import com.google.zxing.DecodeHintType;
import com.google.zxing.PlanarYUVLuminanceSource;
import com.google.zxing.Result;
import com.google.zxing.common.HybridBinarizer;
import com.google.zxing.qrcode.QRCodeReader;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Collections;
import java.util.EnumMap;
import java.util.Map;
import org.json.JSONObject;

/**
 * Scans the pairing QR code KioskHub shows (device > Settings > KioskHub Agent > Pair with QR) and sends
 * this agent's code to that server, so nobody has to type it. The QR holds a one-time link:
 * http(s)://<server>/api/v1/agent/pair/?t=<token>.
 */
public class ScanActivity extends Activity {
  private static final String PAIR_PATH = "/api/v1/agent/pair/";

  private TextureView preview;
  private TextView status;
  private HandlerThread thread;
  private Handler handler;
  private CameraDevice camera;
  private CameraCaptureSession session;
  private ImageReader reader;
  private Size size;
  private int sensorOrientation;
  private boolean frontFacing;
  private final QRCodeReader qr = new QRCodeReader();
  private final Map<DecodeHintType, Object> hints = new EnumMap<>(DecodeHintType.class);
  private volatile boolean busy;
  private long lastWrongCodeAt;
  private final Handler ui = new Handler(Looper.getMainLooper());

  @Override
  protected void onCreate(Bundle b) {
    super.onCreate(b);
    hints.put(DecodeHintType.POSSIBLE_FORMATS, Collections.singletonList(BarcodeFormat.QR_CODE));
    hints.put(DecodeHintType.TRY_HARDER, Boolean.TRUE);

    FrameLayout root = new FrameLayout(this);
    root.setBackgroundColor(Color.BLACK);
    preview = new TextureView(this);
    root.addView(preview, new FrameLayout.LayoutParams(-1, -1));

    LinearLayout bar = new LinearLayout(this);
    bar.setOrientation(LinearLayout.VERTICAL);
    bar.setGravity(Gravity.CENTER_HORIZONTAL);
    bar.setBackgroundColor(0xCC000000);
    int pad = dp(16);
    bar.setPadding(pad, pad, pad, pad);
    status = new TextView(this);
    status.setTextColor(Color.WHITE);
    status.setTextSize(TypedValue.COMPLEX_UNIT_SP, 18);
    status.setTypeface(Typeface.DEFAULT_BOLD);
    status.setGravity(Gravity.CENTER_HORIZONTAL);
    status.setText("Point the camera at the pairing QR code in KioskHub");
    bar.addView(status);
    Button cancel = new Button(this);
    cancel.setText("Cancel");
    cancel.setOnClickListener(v -> finish());
    bar.addView(cancel);
    FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM);
    root.addView(bar, lp);
    setContentView(root);

    preview.setSurfaceTextureListener(
        new TextureView.SurfaceTextureListener() {
          @Override
          public void onSurfaceTextureAvailable(SurfaceTexture st, int w, int h) {
            startCamera();
          }

          @Override
          public void onSurfaceTextureSizeChanged(SurfaceTexture st, int w, int h) {
            transform();
          }

          @Override
          public boolean onSurfaceTextureDestroyed(SurfaceTexture st) {
            return true;
          }

          @Override
          public void onSurfaceTextureUpdated(SurfaceTexture st) {}
        });
  }

  @Override
  protected void onResume() {
    super.onResume();
    thread = new HandlerThread("qr-scan");
    thread.start();
    handler = new Handler(thread.getLooper());
    if (Build.VERSION.SDK_INT >= 23
        && checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
      requestPermissions(new String[] {Manifest.permission.CAMERA}, 2);
    } else if (preview.isAvailable()) {
      startCamera();
    }
  }

  @Override
  public void onRequestPermissionsResult(int code, String[] perms, int[] results) {
    if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) {
      if (preview.isAvailable()) startCamera();
    } else {
      status.setText("The camera is needed to scan the code. You can still type the code in KioskHub.");
    }
  }

  @Override
  protected void onPause() {
    stopCamera();
    if (thread != null) thread.quitSafely();
    thread = null;
    handler = null;
    super.onPause();
  }

  private void startCamera() {
    if (camera != null || handler == null) return;
    if (Build.VERSION.SDK_INT >= 23
        && checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) return;
    CameraManager cm = (CameraManager) getSystemService(Context.CAMERA_SERVICE);
    try {
      String id = pickCamera(cm);
      if (id == null) {
        status.setText("No camera found on this tablet. Type the code in KioskHub instead.");
        return;
      }
      CameraCharacteristics c = cm.getCameraCharacteristics(id);
      Integer so = c.get(CameraCharacteristics.SENSOR_ORIENTATION);
      sensorOrientation = so == null ? 0 : so;
      Integer facing = c.get(CameraCharacteristics.LENS_FACING);
      frontFacing = facing != null && facing == CameraCharacteristics.LENS_FACING_FRONT;
      StreamConfigurationMap map = c.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP);
      size = pickSize(map.getOutputSizes(ImageFormat.YUV_420_888));
      reader = ImageReader.newInstance(size.getWidth(), size.getHeight(), ImageFormat.YUV_420_888, 2);
      reader.setOnImageAvailableListener(this::decode, handler);
      cm.openCamera(
          id,
          new CameraDevice.StateCallback() {
            @Override
            public void onOpened(CameraDevice d) {
              camera = d;
              startSession();
            }

            @Override
            public void onDisconnected(CameraDevice d) {
              d.close();
              camera = null;
            }

            @Override
            public void onError(CameraDevice d, int error) {
              d.close();
              camera = null;
              ui.post(() -> status.setText("The camera is busy or unavailable (error " + error + ")."));
            }
          },
          handler);
    } catch (CameraAccessException | SecurityException e) {
      status.setText("Could not open the camera: " + e.getMessage());
    }
  }

  /** The back camera if there is one (to aim at a computer screen), otherwise any camera. */
  private static String pickCamera(CameraManager cm) throws CameraAccessException {
    String any = null;
    for (String id : cm.getCameraIdList()) {
      Integer f = cm.getCameraCharacteristics(id).get(CameraCharacteristics.LENS_FACING);
      if (f != null && f == CameraCharacteristics.LENS_FACING_BACK) return id;
      if (any == null) any = id;
    }
    return any;
  }

  /** About 1280x720: enough detail for a QR code on a screen, light enough for a cheap tablet. */
  private static Size pickSize(Size[] sizes) {
    Size best = sizes[0];
    long bestScore = Long.MAX_VALUE;
    for (Size s : sizes) {
      long score = Math.abs((long) s.getWidth() * s.getHeight() - 1280L * 720L);
      if (s.getWidth() > 1920) score += 1_000_000_000L;
      if (score < bestScore) {
        best = s;
        bestScore = score;
      }
    }
    return best;
  }

  private void startSession() {
    try {
      SurfaceTexture st = preview.getSurfaceTexture();
      st.setDefaultBufferSize(size.getWidth(), size.getHeight());
      Surface view = new Surface(st);
      final CaptureRequest.Builder req = camera.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW);
      req.addTarget(view);
      req.addTarget(reader.getSurface());
      req.set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE);
      camera.createCaptureSession(
          Arrays.asList(view, reader.getSurface()),
          new CameraCaptureSession.StateCallback() {
            @Override
            public void onConfigured(CameraCaptureSession s) {
              if (camera == null) return;
              session = s;
              try {
                s.setRepeatingRequest(req.build(), null, handler);
              } catch (CameraAccessException | IllegalStateException ignored) {
              }
            }

            @Override
            public void onConfigureFailed(CameraCaptureSession s) {
              ui.post(() -> status.setText("The camera could not start."));
            }
          },
          handler);
      ui.post(this::transform);
    } catch (CameraAccessException | IllegalStateException e) {
      ui.post(() -> status.setText("The camera could not start: " + e.getMessage()));
    }
  }

  /**
   * Rotates and scales the preview so it looks upright and fills the screen (the decoder doesn't care).
   * The camera's SurfaceTexture already turns the picture to the device's natural orientation; this undoes
   * TextureView's stretching, turns it to the current screen rotation, and covers the view.
   */
  private void transform() {
    if (size == null || preview.getWidth() == 0) return;
    float vw = preview.getWidth();
    float vh = preview.getHeight();
    boolean sideways = sensorOrientation == 90 || sensorOrientation == 270;
    float bw = sideways ? size.getHeight() : size.getWidth();
    float bh = sideways ? size.getWidth() : size.getHeight();
    int displayDeg = getWindowManager().getDefaultDisplay().getRotation() * 90;
    boolean turned = displayDeg == 90 || displayDeg == 270;
    float cw = turned ? bh : bw;
    float ch = turned ? bw : bh;
    RectF view = new RectF(0, 0, vw, vh);
    RectF content = new RectF(0, 0, bw, bh);
    content.offset(view.centerX() - content.centerX(), view.centerY() - content.centerY());
    Matrix m = new Matrix();
    m.setRectToRect(view, content, Matrix.ScaleToFit.FILL);
    m.postRotate(-displayDeg, view.centerX(), view.centerY());
    float scale = Math.max(vw / cw, vh / ch);
    m.postScale(scale, scale, view.centerX(), view.centerY());
    preview.setTransform(m);
  }

  private void decode(ImageReader r) {
    Image img = r.acquireLatestImage();
    if (img == null) return;
    try {
      if (busy) return;
      Image.Plane y = img.getPlanes()[0];
      int w = img.getWidth();
      int h = img.getHeight();
      int stride = y.getRowStride();
      ByteBuffer buf = y.getBuffer();
      byte[] data = new byte[w * h];
      if (stride == w) {
        buf.get(data, 0, Math.min(data.length, buf.remaining()));
      } else {
        for (int row = 0; row < h; row++) {
          buf.position(row * stride);
          buf.get(data, row * w, Math.min(w, buf.remaining()));
        }
      }
      PlanarYUVLuminanceSource src = new PlanarYUVLuminanceSource(data, w, h, 0, 0, w, h, false);
      Result res = qr.decode(new BinaryBitmap(new HybridBinarizer(src)), hints);
      onCode(res.getText());
    } catch (Exception notFound) {
      // No QR code in this frame (or an unreadable one): keep scanning.
    } finally {
      qr.reset();
      img.close();
    }
  }

  private void onCode(String text) {
    final Uri u = Uri.parse(text.trim());
    String scheme = u.getScheme();
    boolean ok =
        ("http".equals(scheme) || "https".equals(scheme))
            && u.getPath() != null
            && u.getPath().endsWith(PAIR_PATH)
            && u.getQueryParameter("t") != null;
    if (!ok) {
      long now = System.currentTimeMillis();
      if (now - lastWrongCodeAt > 3000) {
        lastWrongCodeAt = now;
        ui.post(() -> status.setText("That isn't a KioskHub pairing code. Use Pair with QR on the device's Settings tab."));
      }
      return;
    }
    busy = true;
    ui.post(() -> status.setText("Pairing with " + u.getHost() + "…"));
    new Thread(() -> pair(text.trim()), "qr-pair").start();
  }

  private void pair(String link) {
    String message;
    boolean success = false;
    try {
      Uri u = Uri.parse(link);
      JSONObject body = new JSONObject();
      body.put("t", u.getQueryParameter("t"));
      body.put("code", AgentKey.get(this));
      body.put("port", AgentService.PORT);
      body.put("version", AgentService.VERSION);
      HttpURLConnection c = (HttpURLConnection) new URL(link).openConnection();
      c.setConnectTimeout(8000);
      c.setReadTimeout(10000);
      c.setRequestMethod("POST");
      c.setDoOutput(true);
      c.setRequestProperty("Content-Type", "application/json");
      try (OutputStream os = c.getOutputStream()) {
        os.write(body.toString().getBytes(StandardCharsets.UTF_8));
      }
      int status = c.getResponseCode();
      InputStream in = status < 400 ? c.getInputStream() : c.getErrorStream();
      JSONObject res = new JSONObject(in == null ? "{}" : read(in));
      if (status == 200) {
        success = true;
        message = "Paired with KioskHub" + (res.has("device") ? " as \"" + res.optString("device") + "\"" : "") + ".";
      } else {
        message = res.optString("error", "KioskHub refused the pairing (HTTP " + status + ").");
      }
    } catch (Exception e) {
      message = "Could not reach KioskHub: " + e.getMessage();
    }
    final String m = message;
    final boolean done = success;
    ui.post(
        () -> {
          status.setText(done ? "✓ " + m : m + " Scan again to retry.");
          if (done) ui.postDelayed(this::finish, 2500);
          else ui.postDelayed(() -> busy = false, 2500);
        });
  }

  private static String read(InputStream in) throws java.io.IOException {
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    byte[] b = new byte[4096];
    for (int n; (n = in.read(b)) > 0; ) out.write(b, 0, n);
    return new String(out.toByteArray(), StandardCharsets.UTF_8);
  }

  private void stopCamera() {
    try {
      if (session != null) session.close();
    } catch (Exception ignored) {
    }
    session = null;
    if (camera != null) camera.close();
    camera = null;
    if (reader != null) reader.close();
    reader = null;
  }

  private int dp(int v) {
    return Math.round(v * getResources().getDisplayMetrics().density);
  }
}
