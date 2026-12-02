package app.kioskhub.agent;

import android.content.Context;
import android.content.SharedPreferences;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;

/** The pairing code KioskHub must send with every request. 16 characters, shown as XXXX-XXXX-XXXX-XXXX. */
final class AgentKey {
  private static final String ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  private static final String PREFS = "agent";

  private AgentKey() {}

  static String get(Context c) {
    SharedPreferences p = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    String k = p.getString("key", null);
    if (k == null) k = regenerate(c);
    return k;
  }

  static String regenerate(Context c) {
    SecureRandom r = new SecureRandom();
    StringBuilder b = new StringBuilder();
    for (int i = 0; i < 16; i++) b.append(ALPHABET.charAt(r.nextInt(ALPHABET.length())));
    String k = b.toString();
    c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("key", k).apply();
    return k;
  }

  static String display(String k) {
    return k.substring(0, 4) + "-" + k.substring(4, 8) + "-" + k.substring(8, 12) + "-" + k.substring(12);
  }

  /** Dashes, spaces and case are ignored. Constant-time comparison. */
  static boolean matches(Context c, String given) {
    if (given == null) return false;
    String n = given.replaceAll("[^A-Za-z0-9]", "").toUpperCase();
    return MessageDigest.isEqual(
        n.getBytes(StandardCharsets.UTF_8), get(c).getBytes(StandardCharsets.UTF_8));
  }
}
