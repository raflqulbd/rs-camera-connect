
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const path = require("path");

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: false }
});

app.get("/", (_req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

app.get("/health", (_req, res) => {
  res.send("RS Camera Connect is running");
});

io.on("connection", socket => {
  socket.on("join-room", ({ room, role } = {}) => {
    if (typeof room !== "string" || !/^[A-Za-z0-9-]{6,32}$/.test(room)) return;
    if (!["camera", "viewer"].includes(role)) return;

    const existing = io.sockets.adapter.rooms.get(room);
    if (existing && existing.size >= 2) {
      socket.emit("room-full");
      return;
    }

    socket.join(room);
    socket.data.room = room;
    socket.data.role = role;

    socket.to(room).emit("peer-ready", { role });
    socket.emit("joined", { role });
  });

  for (const event of ["offer", "answer", "ice-candidate"]) {
    socket.on(event, payload => {
      const room = socket.data.room;
      if (!room) return;
      socket.to(room).emit(event, payload);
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
  console.log(`RS Camera Connect listening on ${port}`);
});
