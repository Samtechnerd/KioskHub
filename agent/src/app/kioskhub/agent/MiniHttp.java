package app.kioskhub.agent;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** A very small HTTP/1.1 server: one request per connection, bodies up to 64 KiB, except uploads. */
final class MiniHttp {
  static final class Request {
    String method;
    String path;
    java.net.InetAddress remote;
    final Map<String, String> headers = new HashMap<>();
    byte[] body = new byte[0];
    /** Uploads only: the body, still on the socket. */
    InputStream stream;
    long length;

    String header(String name) {
      return headers.get(name.toLowerCase(Locale.ROOT));
    }

    String bodyText() {
      return new String(body, StandardCharsets.UTF_8);
    }
  }

  static final class Response {
    final int status;
    final String type;
    final byte[] body;

    Response(int status, String type, byte[] body) {
      this.status = status;
      this.type = type;
      this.body = body;
    }

    static Response json(int status, String json) {
      return new Response(status, "application/json", json.getBytes(StandardCharsets.UTF_8));
    }
  }

  interface Handler {
    Response handle(Request r) throws Exception;
  }

  private static final int MAX_BODY = 64 * 1024;
  /** The one route whose body is streamed to disk. */
  static final String UPLOAD_PATH = "/v1/files";
  static final long MAX_UPLOAD = 512L * 1024 * 1024;
  private final int port;
  private final Handler handler;
  private final ExecutorService pool = Executors.newFixedThreadPool(4);
  private volatile ServerSocket server;

  MiniHttp(int port, Handler handler) {
    this.port = port;
    this.handler = handler;
  }

  void start() {
    Thread t =
        new Thread(
            () -> {
              try (ServerSocket s = new ServerSocket()) {
                s.setReuseAddress(true);
                s.bind(new InetSocketAddress(port));
                server = s;
                while (!s.isClosed()) {
                  Socket c = s.accept();
                  pool.execute(() -> serve(c));
                }
              } catch (IOException ignored) {
                // closed
              }
            },
            "kioskhub-agent-http");
    t.setDaemon(true);
    t.start();
  }

  void stop() {
    try {
      if (server != null) server.close();
    } catch (IOException ignored) {
    }
    pool.shutdownNow();
  }

  private void serve(Socket c) {
    try (Socket s = c) {
      s.setSoTimeout(10_000);
      InputStream in = new BufferedInputStream(s.getInputStream());
      Request r = new Request();
      r.remote = s.getInetAddress();
      String line = readLine(in);
      if (line == null) return;
      String[] parts = line.split(" ");
      if (parts.length < 2) return;
      r.method = parts[0];
      r.path = parts[1];
      int q = r.path.indexOf('?');
      if (q >= 0) r.path = r.path.substring(0, q);
      String h;
      while ((h = readLine(in)) != null && !h.isEmpty()) {
        int i = h.indexOf(':');
        if (i > 0) r.headers.put(h.substring(0, i).trim().toLowerCase(Locale.ROOT), h.substring(i + 1).trim());
      }
      boolean upload = r.method.equals("POST") && r.path.equals(UPLOAD_PATH);
      long len = 0;
      try {
        len = Long.parseLong(r.header("content-length") == null ? "0" : r.header("content-length"));
      } catch (NumberFormatException ignored) {
      }
      Response res;
      if (len < 0 || len > (upload ? MAX_UPLOAD : MAX_BODY)) {
        res = Response.json(413, "{\"error\":\"Body too large\"}");
      } else {
        if (upload) {
          r.stream = in;
          r.length = len;
        } else {
          r.body = readN(in, (int) len);
        }
        try {
          res = handler.handle(r);
        } catch (Exception e) {
          res = Response.json(500, "{\"error\":\"" + e.getClass().getSimpleName() + "\"}");
        }
      }
      OutputStream out = s.getOutputStream();
      String head =
          "HTTP/1.1 " + res.status + " " + (res.status < 400 ? "OK" : "Error") + "\r\n"
              + "Content-Type: " + res.type + "\r\n"
              + "Content-Length: " + res.body.length + "\r\n"
              + "Cache-Control: no-store\r\n"
              + "Connection: close\r\n\r\n";
      out.write(head.getBytes(StandardCharsets.US_ASCII));
      out.write(res.body);
      out.flush();
    } catch (IOException ignored) {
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

  private static byte[] readN(InputStream in, int n) throws IOException {
    byte[] buf = new byte[n];
    int off = 0;
    while (off < n) {
      int r = in.read(buf, off, n - off);
      if (r < 0) break;
      off += r;
    }
    return buf;
  }
}
