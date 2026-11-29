
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const path = require("path");
const crypto = require("crypto");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.json());

const PASSWORD = process.env.CAMLINK_PASSWORD;
const SESSION_MS = 24 * 60 * 60 * 1000;

function makeToken(expiry) {
  const signature = crypto.createHmac("sha256", PASSWORD)
    .update("RS-CamLink|" + expiry)
    .digest("hex");
  return expiry + "." + signature;
}

function validSession(cookieHeader = "") {
  if (!PASSWORD) return false;

  const cookies = Object.fromEntries(
    cookieHeader.split(";").map(part => {
      const i = part.indexOf("=");
      return i < 0 ? ["", ""] :
        [part.slice(0, i).trim(), part.slice(i + 1).trim()];
    })
  );

  const parts = (cookies.rs_camlink_session || "").split(".");
  if (parts.length !== 2) return false;

  const expiry = Number(parts[0]);
  if (!Number.isFinite(expiry) || expiry < Date.now()) return false;

  const expected = makeToken(expiry).split(".")[1];
  const a = Buffer.from(parts[1]);
  const b = Buffer.from(expected);

  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

app.post("/api/login", (req, res) => {
  if (!PASSWORD) {
    return res.status(503).json({ error: "Password not configured" });
  }

  const a = Buffer.from(String(req.body?.password || ""));
  const b = Buffer.from(PASSWORD);

  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(401).json({ error: "Wrong password" });
  }

  const expiry = Date.now() + SESSION_MS;
  res.setHeader("Set-Cookie",
    `rs_camlink_session=${makeToken(expiry)}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=86400`
  );
  res.json({ ok: true });
});

app.post("/api/logout", (_req, res) => {
  res.setHeader("Set-Cookie",
    "rs_camlink_session=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0"
  );
  res.json({ ok: true });
});

app.get("/api/session", (req, res) => {
  res.json({ authenticated: validSession(req.headers.cookie) });
});

app.get("/", (_req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

app.get("/health", (_req, res) => {
  res.send("RS CamLink is running");
});

io.on("connection", socket => {
  socket.on("join-room", ({ room, role } = {}) => {
    if (typeof room !== "string" ||
        !/^[A-Za-z0-9-]{6,32}$/.test(room)) return;

    if (!["camera", "viewer"].includes(role)) return;

    if (role === "viewer" &&
        !validSession(socket.handshake.headers.cookie)) {
      socket.emit("auth-required");
      return;
    }

    const existing = io.sockets.adapter.rooms.get(room);

    if (existing && existing.size >= 2) {
      socket.emit("room-full");
      return;
    }

    if (existing) {
      for (const id of existing) {
        const peer = io.sockets.sockets.get(id);
        if (peer && peer.data.role === role) {
          socket.emit("room-full");
          return;
        }
      }
    }

    socket.join(room);
    socket.data.room = room;
    socket.data.role = role;

    if (existing && existing.size > 0) {
      socket.emit("peer-ready", { role: "peer" });
      socket.to(room).emit("peer-ready", { role });
    }

    socket.emit("joined", { role });
  });

  for (const event of ["offer", "answer", "ice-candidate"]) {
    socket.on(event, payload => {
      if (!socket.data.room) return;
      socket.to(socket.data.room).emit(event, payload);
    });
  }

  socket.on("disconnect", () => {
    if (socket.data.room) {
      socket.to(socket.data.room).emit("peer-left");
    }
  });
});

const port = process.env.PORT || 3000;
server.listen(port, () => {
  console.log(`RS CamLink listening on ${port}`);
});
