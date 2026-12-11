import net from 'net';
import fs from 'fs';
import http from 'http';
import {WebSocketServer, createWebSocketStream} from 'ws';
import parseArgs from 'minimist';
import {Encryptor, deriveMasterKey} from './encrypt.js';
import {parseAddr, readChunk, pipeLogged} from './utils.js';

const options = {
  alias: {
    b: 'local_address',
    r: 'remote_port',
    k: 'password',
    c: 'config_file',
    m: 'method',
  },
  string: ['local_address', 'password', 'method', 'config_file'],
  default: {
    config_file: './config.json',
  },
};

const configFromArgs = parseArgs(process.argv.slice(2), options);
const config = JSON.parse(fs.readFileSync(configFromArgs.config_file));

for (const [env, key] of [
  ['PORT', 'remote_port'],
  ['KEY', 'password'],
  ['METHOD', 'method'],
]) {
  if (process.env[env]) config[key] = +process.env[env] || process.env[env];
}
Object.assign(config, configFromArgs);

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

  ws.on('error', (err) => console.error(`server: ${err}`));

  const conn = createWebSocketStream(ws);
  conn.on('error', (err) => console.error(`server: ${err}`));
  const readable = conn.pipe(encryptor.decryptStream());
  readable.on('error', (e) => console.error(`server: ${e}`));

  const data = await readChunk(readable);
  const addr = data && parseAddr(data, 0);
  if (!addr) {
    console.warn(`invalid addr header (type ${data && data[0]})`);
    conn.end();
    return;
  }
  const [remoteAddr, remotePort, headerLength] = addr;

  const remote = net.connect(remotePort, remoteAddr);

  remote.on('error', (err) => console.error(`server: ${err}`));
  remote.setTimeout(timeout, () => remote.destroy());

  console.log('connecting', `${remoteAddr}:${remotePort}`);
  if (data.length > headerLength) {
    readable.unshift(data.subarray(headerLength));
  }
  pipeLogged('server', readable, remote);
  pipeLogged('server', remote, encryptor.encryptStream(), conn);
});

server.listen(PORT, LOCAL_ADDRESS, function () {
  const address = server.address();
  console.log('server listening at', address);
});

server.on('error', function (e) {
  if (e.code === 'EADDRINUSE') {
    console.log('address in use, aborting');
  }
  process.exit(1);
});

export default server;
