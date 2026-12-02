package app.kioskhub.agent;

import android.Manifest;
import android.app.Activity;
import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.text.TextUtils;
import android.util.TypedValue;
import android.view.Gravity;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/** Shows what KioskHub needs (the pairing code and this tablet's address) and how to switch the agent on. */
public class MainActivity extends Activity {
  private TextView state;
  private TextView code;
  private TextView address;
  private TextView stream;
  private Button streamBtn;

  @Override
  protected void onCreate(Bundle b) {
    super.onCreate(b);
    int pad = dp(24);
    LinearLayout col = new LinearLayout(this);
    col.setOrientation(LinearLayout.VERTICAL);
    col.setPadding(pad, pad, pad, pad);
    col.setGravity(Gravity.CENTER_HORIZONTAL);

    col.addView(text(getString(R.string.app_name), 26, true));
    col.addView(
        text(
            "Lets your KioskHub server tap, swipe and see this screen. In KioskHub, open this device, then"
                + " Settings > KioskHub Agent > Pair with QR, and scan it here. Or type in the code below.",
            15,
            false));

    state = text("", 17, true);
    col.addView(state);

    col.addView(button("Scan pairing QR", () -> startActivity(new Intent(this, ScanActivity.class))));
    col.addView(text("Agent code", 14, false));
    code = text("", 30, true);
    code.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
    code.setTextIsSelectable(true);
    col.addView(code);

    col.addView(text("Address", 14, false));
    address = text("", 20, true);
    address.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
    col.addView(address);

    col.addView(
        button(
            "Open Accessibility settings",
            () -> startActivity(new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))));
    col.addView(
        text(
            "Turn on \"" + getString(R.string.app_name) + "\" there. On Android 13 and later, if it is greyed"
                + " out: open App info below, tap the ⋮ menu, choose \"Allow restricted settings\", then try"
                + " again.",
            13,
            false));
    col.addView(
        button(
            "App info",
            () ->
                startActivity(
                    new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS)
                        .setData(Uri.parse("package:" + getPackageName())))));
    col.addView(text("Front camera stream (RTSP)", 17, true));
    stream = text("", 14, false);
    stream.setTextIsSelectable(true);
    col.addView(stream);
    streamBtn = button("", this::toggleStream);
    col.addView(streamBtn);
    col.addView(
        button(
            "New code",
            () -> {
              AgentKey.regenerate(this);
              refresh();
            }));

    ScrollView sv = new ScrollView(this);
    sv.addView(col);
    setContentView(sv);
  }

  private void toggleStream() {
    boolean on = !StreamService.isEnabled(this);
    if (on && Build.VERSION.SDK_INT >= 23) {
      java.util.List<String> need = new ArrayList<>();
      if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
        need.add(Manifest.permission.CAMERA);
      }
      if (Build.VERSION.SDK_INT >= 33
          && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
        need.add(Manifest.permission.POST_NOTIFICATIONS);
      }
      if (!need.isEmpty()) {
        requestPermissions(need.toArray(new String[0]), 1);
        return;
      }
    }
    StreamService.setEnabled(this, on);
    refresh();
  }

  @Override
  public void onRequestPermissionsResult(int code, String[] perms, int[] results) {
    if (Build.VERSION.SDK_INT >= 23
        && checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
      StreamService.setEnabled(this, true);
    }
    refresh();
  }

  @Override
  protected void onResume() {
    super.onResume();
    refresh();
  }

  private void refresh() {
    boolean on = isEnabled();
    state.setText(on ? "● Agent is on" : "● Agent is off: switch it on in Accessibility settings");
    state.setTextColor(on ? Color.rgb(0x1a, 0x8f, 0x4a) : Color.rgb(0xc0, 0x39, 0x2b));
    code.setText(AgentKey.display(AgentKey.get(this)));
    List<String> ips = ipv4();
    address.setText(
        ips.isEmpty() ? "No network" : TextUtils.join("\n", withPort(ips)));
    boolean streamOn = StreamService.isEnabled(this);
    String ip = ips.isEmpty() ? "<tablet-ip>" : ips.get(0);
    stream.setText(
        streamOn
            ? "On. rtsp://kioskhub:" + AgentKey.display(AgentKey.get(this)) + "@" + ip + ":" + RtspServer.PORT
                + RtspServer.PATH + "\nThe camera only turns on while someone watches."
            : "Off. Switch it on to watch the front camera from Home Assistant, Frigate, VLC…");
    streamBtn.setText(streamOn ? "Turn camera stream off" : "Turn camera stream on");
  }

  private boolean isEnabled() {
    String list =
        Settings.Secure.getString(getContentResolver(), Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES);
    if (list == null) return false;
    String me = new ComponentName(this, AgentService.class).flattenToString();
    String shortMe = new ComponentName(this, AgentService.class).flattenToShortString();
    for (String s : list.split(":")) if (s.equalsIgnoreCase(me) || s.equalsIgnoreCase(shortMe)) return true;
    return false;
  }

  private static List<String> withPort(List<String> ips) {
    List<String> out = new ArrayList<>();
    for (String ip : ips) out.add(ip + ":" + AgentService.PORT);
    return out;
  }

  private static List<String> ipv4() {
    List<String> out = new ArrayList<>();
    try {
      for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces())) {
        if (!ni.isUp() || ni.isLoopback()) continue;
        for (InetAddress a : Collections.list(ni.getInetAddresses())) {
          if (a instanceof Inet4Address) out.add(a.getHostAddress());
        }
      }
    } catch (Exception ignored) {
    }
    return out;
  }

  private TextView text(String s, int sp, boolean bold) {
    TextView t = new TextView(this);
    t.setText(s);
    t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
    if (bold) t.setTypeface(Typeface.DEFAULT_BOLD);
    t.setGravity(Gravity.CENTER_HORIZONTAL);
    t.setPadding(0, dp(8), 0, dp(8));
    return t;
  }

  private Button button(String s, Runnable r) {
    Button btn = new Button(this);
    btn.setText(s);
    btn.setOnClickListener(v -> r.run());
    LinearLayout.LayoutParams lp =
        new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
    lp.topMargin = dp(8);
    btn.setLayoutParams(lp);
    return btn;
  }

  private int dp(int v) {
    return Math.round(v * getResources().getDisplayMetrics().density);
  }
}
