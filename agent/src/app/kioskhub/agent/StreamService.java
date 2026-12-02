package app.kioskhub.agent;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;

/**
 * Keeps the RTSP camera server running in the background. Android only lets a background app use the camera from a
 * foreground service of type "camera", which shows a notification while it runs. The camera itself is only on
 * while someone is watching the stream.
 */
public class StreamService extends Service {
  private static final String CHANNEL = "stream";
  static volatile StreamService instance;

  private CameraStreamer camera;
  private RtspServer rtsp;
  private final Handler handler = new Handler(Looper.getMainLooper());
  private final Runnable tick =
      new Runnable() {
        @Override
        public void run() {
          if (camera != null) camera.maybeStop();
          handler.postDelayed(this, 5000);
        }
      };

  static boolean isEnabled(Context c) {
    return c.getSharedPreferences("agent", MODE_PRIVATE).getBoolean("rtsp", false);
  }

  static void setEnabled(Context c, boolean on) {
    c.getSharedPreferences("agent", MODE_PRIVATE).edit().putBoolean("rtsp", on).apply();
    Intent i = new Intent(c, StreamService.class);
    if (!on) {
      c.stopService(i);
      return;
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) c.startForegroundService(i);
    else c.startService(i);
  }

  CameraStreamer camera() {
    return camera;
  }

  @Override
  public void onCreate() {
    super.onCreate();
    instance = this;
    Notification n = notification();
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA);
    } else {
      startForeground(1, n);
    }
    camera = new CameraStreamer(this);
    rtsp = new RtspServer(this, camera);
    rtsp.start();
    handler.postDelayed(tick, 5000);
  }

  @Override
  public int onStartCommand(Intent intent, int flags, int startId) {
    return START_STICKY;
  }

  @Override
  public void onDestroy() {
    instance = null;
    handler.removeCallbacks(tick);
    if (rtsp != null) rtsp.stop();
    if (camera != null) {
      camera.forceStop();
    }
    super.onDestroy();
  }

  @Override
  public IBinder onBind(Intent intent) {
    return null;
  }

  private Notification notification() {
    NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
    Notification.Builder b;
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      nm.createNotificationChannel(
          new NotificationChannel(CHANNEL, "Camera stream", NotificationManager.IMPORTANCE_LOW));
      b = new Notification.Builder(this, CHANNEL);
    } else {
      b = new Notification.Builder(this);
    }
    PendingIntent open =
        PendingIntent.getActivity(
            this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
    return b.setContentTitle("Camera stream available")
        .setContentText("KioskHub Agent serves the front camera over RTSP on port " + RtspServer.PORT)
        .setSmallIcon(android.R.drawable.ic_menu_camera)
        .setContentIntent(open)
        .setOngoing(true)
        .build();
  }
}
