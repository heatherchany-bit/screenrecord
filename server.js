require('dotenv').config();
const express = require('express');
const http = require('http');
const { WebSocketServer } = require('ws');
const { v4: uuidv4 } = require('uuid');
const path = require('path');

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server });

const MANAGER_PASSWORD = process.env.MANAGER_PASSWORD || 'manager123';
const WORKER_SECRET = process.env.WORKER_SECRET || 'workersecret';
const PORT = process.env.PORT || 3000;

app.use(express.static(path.join(__dirname, '../public')));

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, '../public/manager.html'));
});

const managers = new Set();
const workers = new Map(); // workerId -> { ws, name, id }

function broadcastToManagers(message) {
  const data = JSON.stringify(message);
  for (const ws of managers) {
    if (ws.readyState === ws.OPEN) {
      ws.send(data);
    }
  }
}

function sendToWorker(workerId, message) {
  const worker = workers.get(workerId);
  if (worker && worker.ws.readyState === worker.ws.OPEN) {
    worker.ws.send(JSON.stringify(message));
  }
}

function sendToManager(managerWs, message) {
  if (managerWs && managerWs.readyState === managerWs.OPEN) {
    managerWs.send(JSON.stringify(message));
  }
}

wss.on('connection', (ws) => {
  ws.id = uuidv4();
  ws.role = null;
  ws.authenticated = false;

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    if (!ws.authenticated) {
      if (msg.type === 'auth') {
        if (msg.role === 'manager' && msg.password === MANAGER_PASSWORD) {
          ws.authenticated = true;
          ws.role = 'manager';
          managers.add(ws);
          sendToManager(ws, { type: 'auth-success', role: 'manager', id: ws.id });
          // Send current workers
          const list = Array.from(workers.values()).map(w => ({ id: w.id, name: w.name }));
          sendToManager(ws, { type: 'workers-list', workers: list });
        } else if (msg.role === 'worker' && msg.secret === WORKER_SECRET) {
          ws.authenticated = true;
          ws.role = 'worker';
          const workerId = msg.workerId || uuidv4();
          ws.workerId = workerId;
          const name = msg.name || 'Unnamed Worker';
          workers.set(workerId, { ws, name, id: workerId });
          sendToManager(ws, { type: 'auth-success', role: 'worker', id: workerId }); // Note: sendToManager is misnamed but works for any
          broadcastToManagers({ type: 'worker-joined', worker: { id: workerId, name } });
        } else {
          ws.send(JSON.stringify({ type: 'auth-failed' }));
          ws.close();
        }
      }
      return;
    }

    // Authenticated messages
    if (ws.role === 'manager') {
      if (msg.type === 'request-stream') {
        const { workerId } = msg;
        sendToWorker(workerId, {
          type: 'request-stream',
          managerId: ws.id,
          workerId
        });
      } else if (msg.type === 'webrtc-answer') {
        sendToWorker(msg.workerId, {
          type: 'webrtc-answer',
          managerId: ws.id,
          answer: msg.answer
        });
      } else if (msg.type === 'ice-candidate') {
        if (msg.toRole === 'worker') {
          sendToWorker(msg.workerId, {
            type: 'ice-candidate',
            candidate: msg.candidate,
            from: ws.id
          });
        }
      }
    } else if (ws.role === 'worker') {
      if (msg.type === 'webrtc-offer') {
        // Find the manager
        for (const m of managers) {
          if (m.id === msg.managerId) {
            sendToManager(m, {
              type: 'webrtc-offer',
              workerId: ws.workerId,
              offer: msg.offer,
              workerName: workers.get(ws.workerId)?.name
            });
            break;
          }
        }
      } else if (msg.type === 'ice-candidate') {
        for (const m of managers) {
          if (m.id === msg.managerId) {
            sendToManager(m, {
              type: 'ice-candidate',
              candidate: msg.candidate,
              workerId: ws.workerId
            });
            break;
          }
        }
      }
    }
  });

  ws.on('close', () => {
    if (ws.role === 'manager') {
      managers.delete(ws);
    } else if (ws.role === 'worker' && ws.workerId) {
      workers.delete(ws.workerId);
      broadcastToManagers({ type: 'worker-left', workerId: ws.workerId });
    }
  });

  ws.on('error', (err) => {
    console.error('WS error:', err);
  });
});

server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
  console.log(`Manager password: ${MANAGER_PASSWORD}`);
  console.log(`Worker secret: ${WORKER_SECRET}`);
});
