let ioInstance = null;

function setIo(io) {
  ioInstance = io;
}

function getIo() {
  return ioInstance;
}

function emitEvent(event, payload, rooms = null) {
  if (!ioInstance) return false;
  try {
    if (Array.isArray(rooms) && rooms.length > 0) {
      let target = ioInstance;
      for (const room of rooms) {
        target = target.to(room);
      }
      target.emit(event, payload);
    } else {
      ioInstance.emit(event, payload);
    }
    return true;
  } catch (err) {
    console.error(`[REALTIME] Failed to emit ${event}:`, err.message);
    return false;
  }
}

function getActiveSocketCount() {
  if (!ioInstance) return 0;
  return ioInstance.sockets?.sockets?.size || 0;
}

module.exports = { setIo, getIo, emitEvent, getActiveSocketCount };
