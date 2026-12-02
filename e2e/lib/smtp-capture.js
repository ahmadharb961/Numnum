// A tiny mail server for tests: accepts what the app sends (any login) and keeps the messages, so a
// test can read the real email (e.g. the password reset link) instead of guessing it.
const net = require("node:net");

function startSmtp(port = 2525) {
  const messages = [];
  const server = net.createServer((sock) => {
    let data = false;
    let buf = "";
    let msg = { from: "", to: [], raw: "" };
    sock.setEncoding("utf8");
    sock.write("220 test-smtp ready\r\n");
    sock.on("data", (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf("\r\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (data) {
          if (line === ".") {
            data = false;
            messages.push({ ...msg, raw: msg.raw });
            msg = { from: "", to: [], raw: "" };
            sock.write("250 OK queued\r\n");
          } else msg.raw += (line.startsWith("..") ? line.slice(1) : line) + "\n";
          continue;
        }
        const cmd = line.slice(0, 4).toUpperCase();
        if (cmd === "EHLO") sock.write("250-test-smtp\r\n250-AUTH PLAIN LOGIN\r\n250 8BITMIME\r\n");
        else if (cmd === "HELO") sock.write("250 test-smtp\r\n");
        else if (cmd === "AUTH") {
          if (/^AUTH LOGIN$/i.test(line)) sock.write("334 VXNlcm5hbWU6\r\n");
          else sock.write("235 OK\r\n");
        } else if (cmd === "MAIL") {
          msg.from = line;
          sock.write("250 OK\r\n");
        } else if (cmd === "RCPT") {
          msg.to.push((line.match(/<([^>]+)>/) || [])[1]);
          sock.write("250 OK\r\n");
        } else if (cmd === "DATA") {
          data = true;
          sock.write("354 go ahead\r\n");
        } else if (cmd === "QUIT") {
          sock.write("221 bye\r\n");
          sock.end();
        } else if (cmd === "RSET" || cmd === "NOOP") sock.write("250 OK\r\n");
        else sock.write(/^[A-Za-z0-9+/=]+$/.test(line) ? (line.length > 20 ? "235 OK\r\n" : "334 UGFzc3dvcmQ6\r\n") : "250 OK\r\n");
      }
    });
    sock.on("error", () => {});
  });
  return new Promise((resolve) =>
    server.listen(port, "127.0.0.1", () =>
      resolve({
        messages,
        close: () => new Promise((r) => server.close(() => r())),
        /** The decoded text of a message (quoted-printable soft breaks undone). */
        text: (m) => m.raw.replace(/=\r?\n/g, "").replace(/=3D/g, "=").replace(/=([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))),
      }),
    ),
  );
}

module.exports = { startSmtp };
