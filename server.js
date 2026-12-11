import net from 'net';
import http from 'http';
import {WebSocketServer, createWebSocketStream} from 'ws';
import {Encryptor, deriveMasterKey} from './encrypt.js';
import {
  parseAddr,
  readChunk,
  pipeLogged,
  listenOrExit,
  logError,
  loadConfig,
} from './utils.js';

const config = loadConfig([
  ['PORT', 'remote_port'],
  ['KEY', 'password'],
  ['METHOD', 'method'],
]);

const LOCAL_ADDRESS = config.local_address;
const PORT = config.remote_port;
const KEY = deriveMasterKey(config.password);
const METHOD = config.method;
const timeout = Math.floor(config.timeout * 1000);
const MAX_PAYLOAD = 256 * 1024;

const server = http.createServer(function (_, res) {
  res.writeHead(200, {'Content-Type': 'text/plain'});
  res.end('asdf.');
});

const wsserver = new WebSocketServer({
  server,
  autoPong: true,
  allowSynchronousEvents: true,
  perMessageDeflate: false,
  maxPayload: MAX_PAYLOAD,
});

wsserver.on('connection', async (ws) => {
  console.log('concurrent connections:', wsserver.clients.size);
  const encryptor = Encryptor.server(KEY, METHOD);

  ws.on('error', logError('server'));

  const conn = createWebSocketStream(ws);
  conn.on('error', logError('server'));
  const readable = conn.pipe(encryptor.decryptStream());
  readable.on('error', logError('server'));

  const data = await readChunk(readable);
  const addr = data && parseAddr(data, 0);
  if (!addr) {
    console.warn(`invalid addr header (type ${data && data[0]})`);
    conn.end();
    return;
  }
  const [remoteAddr, remotePort, headerLength] = addr;

  const remote = net.connect(remotePort, remoteAddr);

  remote.on('error', logError('server'));
  remote.setTimeout(timeout, () => remote.destroy());

  console.log('connecting', `${remoteAddr}:${remotePort}`);
  if (data.length > headerLength) {
    readable.unshift(data.subarray(headerLength));
  }
  pipeLogged('server', readable, remote);
  pipeLogged('server', remote, encryptor.encryptStream(), conn);
});

listenOrExit(server, PORT, LOCAL_ADDRESS);

export default server;
