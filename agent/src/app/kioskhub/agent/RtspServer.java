package app.kioskhub.agent;

import android.content.Context;
import android.util.Base64;
import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.TimeUnit;

/**
 * A small RTSP server for the front camera: rtsp://kioskhub:<agent code>@<tablet>:8554/front
 *
 * <p>H.264 over RTP, interleaved in the RTSP TCP connection (RFC 2326 §10.12): no UDP ports, works through
 * NAT and Docker. Clients that ask for UDP first get 461 and retry over TCP (ffmpeg, VLC, go2rtc, Frigate).
 * Basic authentication with the agent code as the password; local network senders only.
 */
final class RtspServer {
  static final int PORT = 8554;
  static final String PATH = "/front";
  private static final int MTU = 1400;

  private final Context context;
  private final CameraStreamer camera;
  private volatile ServerSocket server;
  private final SecureRandom random = new SecureRandom();

  RtspServer(Context c, CameraStreamer camera) {
    this.context = c.getApplicationContext();
    this.camera = camera;
  }

  void start() {
    Thread t =
        new Thread(
            () -> {
              try (ServerSocket s = new ServerSocket()) {
                s.setReuseAddress(true);
                s.bind(new InetSocketAddress(PORT));
                server = s;
                while (!s.isClosed()) {
                  Socket c = s.accept();
                  Thread ct = new Thread(() -> new Client(c).run(), "kioskhub-rtsp-client");
                  ct.setDaemon(true);
                  ct.start();
                }
              } catch (IOException ignored) {
                // closed
              }
            },
            "kioskhub-rtsp");
    t.setDaemon(true);
    t.start();
  }

  void stop() {
    try {
      if (server != null) server.close();
    } catch (IOException ignored) {
    }
  }

  private final class Client implements CameraStreamer.Listener {
    private final Socket socket;
    private OutputStream out;
    private final BlockingQueue<byte[]> queue = new ArrayBlockingQueue<>(400);
    private volatile boolean playing, closed, sentKey;
    private final String session = Long.toHexString(random.nextLong() & Long.MAX_VALUE);
    private final int ssrc = random.nextInt();
    private int seq = random.nextInt(0x10000);
    private int channel = 0;
    private Thread sender;

    Client(Socket s) {
      this.socket = s;
    }

    void run() {
      try (Socket s = socket) {
        if (!AgentService.isLocal(s.getInetAddress())) return;
        s.setTcpNoDelay(true);
        s.setSoTimeout(90_000); // clients send GET_PARAMETER or RTCP as keepalive
        InputStream in = new BufferedInputStream(s.getInputStream());
        out = s.getOutputStream();
        while (!closed) {
          in.mark(1);
          int first = in.read();
          if (first < 0) break;
          if (first == '$') {
            // Interleaved RTCP from the client: skip it.
            in.read();
            int len = (in.read() << 8) | in.read();
            if (len < 0) break;
            long skipped = 0;
            while (skipped < len) {
              long k = in.skip(len - skipped);
              if (k <= 0) break;
              skipped += k;
            }
            continue;
          }
          in.reset();
          Map<String, String> h = new HashMap<>();
          String line = readLine(in);
          if (line == null) break;
          if (line.isEmpty()) continue;
          String[] req = line.split(" ");
          String l;
          while ((l = readLine(in)) != null && !l.isEmpty()) {
            int i = l.indexOf(':');
            if (i > 0) h.put(l.substring(0, i).trim().toLowerCase(Locale.ROOT), l.substring(i + 1).trim());
          }
          int len = parseInt(h.get("content-length"));
          for (int i = 0; i < len; i++) in.read();
          handle(req[0], req.length > 1 ? req[1] : "", h);
        }
      } catch (IOException ignored) {
      } finally {
        close();
      }
    }

    private void handle(String method, String url, Map<String, String> h) throws IOException {
      String cseq = h.containsKey("cseq") ? h.get("cseq") : "0";
      if (method.equals("OPTIONS")) {
        reply(200, cseq, "Public: OPTIONS, DESCRIBE, SETUP, PLAY, TEARDOWN, GET_PARAMETER\r\n", null);
        return;
      }
      if (!authorised(h.get("authorization"))) {
        reply(401, cseq, "WWW-Authenticate: Basic realm=\"KioskHub Agent\"\r\n", null);
        return;
      }
      switch (method) {
        case "DESCRIBE":
          {
            if (!url.contains(PATH)) {
              reply(404, cseq, "", null);
              return;
            }
            if (!camera.ensureStarted(5000)) {
              String err = camera.error() == null ? "Camera did not start" : camera.error();
              reply(503, cseq, "X-Error: " + err.replaceAll("[\r\n]", " ") + "\r\n", null);
              return;
            }
            String sdp = sdp();
            String base = url.endsWith("/") ? url : url + "/";
            reply(
                200,
                cseq,
                "Content-Base: " + base + "\r\nContent-Type: application/sdp\r\n",
                sdp);
            return;
          }
        case "SETUP":
          {
            String t = h.containsKey("transport") ? h.get("transport") : "";
            if (!t.contains("TCP") && !t.contains("interleaved")) {
              reply(461, cseq, "", null); // Unsupported Transport: the client retries over TCP
              return;
            }
            int i = t.indexOf("interleaved=");
            if (i >= 0) channel = parseInt(t.substring(i + 12).split("[-;]")[0]);
            reply(
                200,
                cseq,
                "Transport: RTP/AVP/TCP;unicast;interleaved=" + channel + "-" + (channel + 1)
                    + ";ssrc=" + String.format("%08X", ssrc) + "\r\nSession: " + session + ";timeout=60\r\n",
                null);
            return;
          }
        case "PLAY":
          {
            reply(200, cseq, "Session: " + session + "\r\nRange: npt=0.000-\r\n", null);
            if (!playing) {
              playing = true;
              sender = new Thread(this::sendLoop, "kioskhub-rtsp-send");
              sender.setDaemon(true);
              sender.start();
              camera.addListener(this);
            }
            return;
          }
        case "GET_PARAMETER":
          reply(200, cseq, "Session: " + session + "\r\n", null);
          return;
        case "TEARDOWN":
          reply(200, cseq, "Session: " + session + "\r\n", null);
          closed = true;
          return;
        default:
          reply(405, cseq, "", null);
      }
    }

    private boolean authorised(String header) {
      if (header == null || !header.startsWith("Basic ")) return false;
      try {
        String dec = new String(Base64.decode(header.substring(6).trim(), Base64.DEFAULT), StandardCharsets.UTF_8);
        int i = dec.indexOf(':');
        return i >= 0 && AgentKey.matches(context, dec.substring(i + 1));
      } catch (IllegalArgumentException e) {
        return false;
      }
    }

    private String sdp() {
      byte[] sps = camera.sps(), pps = camera.pps();
      String profile = String.format("%02X%02X%02X", sps[1], sps[2], sps[3]);
      String sets =
          Base64.encodeToString(sps, Base64.NO_WRAP) + "," + Base64.encodeToString(pps, Base64.NO_WRAP);
      return "v=0\r\n"
          + "o=- 0 0 IN IP4 0.0.0.0\r\n"
          + "s=KioskHub Agent front camera\r\n"
          + "c=IN IP4 0.0.0.0\r\n"
          + "t=0 0\r\n"
          + "a=control:*\r\n"
          + "a=range:npt=0-\r\n"
          + "m=video 0 RTP/AVP 96\r\n"
          + "a=rtpmap:96 H264/90000\r\n"
          + "a=fmtp:96 packetization-mode=1;profile-level-id=" + profile + ";sprop-parameter-sets=" + sets + "\r\n"
          + "a=framerate:" + CameraStreamer.FPS + "\r\n"
          + "a=control:trackID=0\r\n";
    }

    private void reply(int code, String cseq, String headers, String body) throws IOException {
      String reason =
          code == 200 ? "OK"
              : code == 401 ? "Unauthorized"
              : code == 404 ? "Not Found"
              : code == 461 ? "Unsupported Transport"
              : code == 503 ? "Service Unavailable"
              : "Error";
      byte[] b = body == null ? new byte[0] : body.getBytes(StandardCharsets.UTF_8);
      String head =
          "RTSP/1.0 " + code + " " + reason + "\r\nCSeq: " + cseq + "\r\nServer: KioskHub Agent\r\n" + headers
              + (b.length > 0 ? "Content-Length: " + b.length + "\r\n" : "") + "\r\n";
      synchronized (this) {
        out.write(head.getBytes(StandardCharsets.US_ASCII));
        out.write(b);
        out.flush();
      }
    }

    // ---- RTP --------------------------------------------------------------------------------------------

    @Override
    public void onFrame(List<byte[]> nals, long ptsUs, boolean keyFrame) {
      if (!playing || closed) return;
      if (!sentKey) {
        if (!keyFrame) return; // start at a key frame, with SPS/PPS in front of it
        sentKey = true;
      }
      int ts = (int) (ptsUs * 90 / 1000);
      if (keyFrame) {
        packetize(camera.sps(), ts, false);
        packetize(camera.pps(), ts, false);
      }
      for (int i = 0; i < nals.size(); i++) {
        byte[] n = nals.get(i);
        int type = n[0] & 0x1f;
        if (type == 7 || type == 8 || type == 9) continue; // parameter sets sent above, AUDs not needed
        packetize(n, ts, i == nals.size() - 1);
      }
    }

    private void packetize(byte[] nal, int ts, boolean last) {
      if (nal == null || nal.length == 0) return;
      if (nal.length <= MTU) {
        enqueue(rtp(nal, 0, nal.length, null, ts, last));
        return;
      }
      byte indicator = (byte) ((nal[0] & 0xe0) | 28); // FU-A
      int type = nal[0] & 0x1f;
      int off = 1;
      while (off < nal.length) {
        int n = Math.min(MTU - 2, nal.length - off);
        boolean start = off == 1, end = off + n >= nal.length;
        byte header = (byte) ((start ? 0x80 : 0) | (end ? 0x40 : 0) | type);
        enqueue(rtp(nal, off, n, new byte[] {indicator, header}, ts, last && end));
        off += n;
      }
    }

    private byte[] rtp(byte[] src, int off, int len, byte[] prefix, int ts, boolean marker) {
      int p = prefix == null ? 0 : prefix.length;
      int rtpLen = 12 + p + len;
      byte[] b = new byte[4 + rtpLen];
      b[0] = '$';
      b[1] = (byte) channel;
      b[2] = (byte) (rtpLen >> 8);
      b[3] = (byte) rtpLen;
      b[4] = (byte) 0x80;
      b[5] = (byte) ((marker ? 0x80 : 0) | 96);
      b[6] = (byte) (seq >> 8);
      b[7] = (byte) seq;
      seq = (seq + 1) & 0xffff;
      b[8] = (byte) (ts >> 24);
      b[9] = (byte) (ts >> 16);
      b[10] = (byte) (ts >> 8);
      b[11] = (byte) ts;
      b[12] = (byte) (ssrc >> 24);
      b[13] = (byte) (ssrc >> 16);
      b[14] = (byte) (ssrc >> 8);
      b[15] = (byte) ssrc;
      if (p > 0) System.arraycopy(prefix, 0, b, 16, p);
      System.arraycopy(src, off, b, 16 + p, len);
      return b;
    }

    private void enqueue(byte[] packet) {
      if (!queue.offer(packet)) {
        // The viewer can't keep up: drop what's queued and restart at the next key frame.
        queue.clear();
        sentKey = false;
        camera.requestKeyFrame();
      }
    }

    private void sendLoop() {
      try {
        while (!closed) {
          byte[] p = queue.poll(1, TimeUnit.SECONDS);
          if (p == null) continue;
          synchronized (this) {
            out.write(p);
          }
        }
      } catch (Exception e) {
        closed = true;
        try {
          socket.close();
        } catch (IOException ignored) {
        }
      }
    }

    private void close() {
      closed = true;
      if (playing) camera.removeListener(this);
      playing = false;
    }
  }

  private static int parseInt(String s) {
    try {
      return s == null ? 0 : Integer.parseInt(s.trim());
    } catch (NumberFormatException e) {
      return 0;
    }
  }

  private static String readLine(InputStream in) throws IOException {
    ByteArrayOutputStream b = new ByteArrayOutputStream();
    int ch;
    while ((ch = in.read()) != -1) {
      if (ch == '\n') break;
      if (ch != '\r') b.write(ch);
      if (b.size() > 8192) throw new IOException("line too long");
    }
    if (ch == -1 && b.size() == 0) return null;
    return b.toString("ISO-8859-1");
  }
}
