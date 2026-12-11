import net from 'net';
import fs from 'fs';
import WebSocket, {createWebSocketStream} from 'ws';
import parseArgs from 'minimist';
import {HttpsProxyAgent} from 'https-proxy-agent';
import {Encryptor} from './encrypt.js';
import {inetNtoa, createTransform} from './utils.js';
import {pipeline} from 'node:stream/promises';

const options = {
  alias: {
    b: 'local_address',
    l: 'local_port',
    s: 'server',
    r: 'remote_port',
    k: 'password',
    c: 'config_file',
    m: 'method',
  },
  string: ['local_address', 'server', 'password', 'config_file', 'method'],
  default: {
    config_file: './config.json',
  },
};

const configFromArgs = parseArgs(process.argv.slice(2), options);
const configContent = fs.readFileSync(configFromArgs.config_file);
const config = JSON.parse(configContent);
for (let k in configFromArgs) {
  const v = configFromArgs[k];
  config[k] = v;
}

let SERVER = config.server;
const REMOTE_PORT = config.remote_port;
const LOCAL_ADDRESS = config.local_address;
const PORT = config.local_port;
const KEY = config.password;
let METHOD = config.method;
const timeout = Math.floor(config.timeout * 1000);
const HTTPPROXY = process.env.http_proxy;

if (HTTPPROXY) {
  console.log('http proxy:', HTTPPROXY);
}

const prepareServer = function (address) {
  const serverUrl = new URL(address);
  if (!serverUrl.hostname) {
    serverUrl.hostname = address;
    serverUrl.pathname = '/';
  }
  if (!serverUrl.port) {
    serverUrl.port = REMOTE_PORT;
  }
  return serverUrl.toString();
};

if (SERVER instanceof Array) {
  SERVER = SERVER.map((s) => prepareServer(s));
} else {
  SERVER = prepareServer(SERVER);
}

const getServer = function () {
  if (SERVER instanceof Array) {
    return SERVER[Math.floor(Math.random() * SERVER.length)];
  } else {
    return SERVER;
  }
};

var server = net.createServer(async (conn) => {
  console.log('local connected');
  server.getConnections(function (err, count) {
    console.log('concurrent connections:', count);
  });
  const encryptor = new Encryptor(KEY, METHOD);
  let ws;
  let remoteAddr = null;
  let remotePort = null;
  let addrToSend = '';
  const aServer = getServer();

  conn.on('error', (err) => console.error(`local: ${err}`));

  let data = await conn.read();
  while (!data) {
    await new Promise((resolve, reject) => {
      conn.once('readable', resolve);
    });
    data = await conn.read();
  }
  // handshake
  conn.write(Buffer.from([5, 0]));

  const requestStart = 2 + (data[1] || 0);
  if (data.length > requestStart) {
    data = data.subarray(requestStart);
  } else {
    data = await conn.read();
    while (!data) {
      await new Promise((resolve, reject) => {
        conn.once('readable', resolve);
      });
      data = await conn.read();
    }
  }
  // +----+-----+-------+------+----------+----------+
  // |VER | CMD |  RSV  | ATYP | DST.ADDR | DST.PORT |
  // +----+-----+-------+------+----------+----------+
  // | 1  |  1  | X'00' |  1   | Variable |    2     |
  // +----+-----+-------+------+----------+----------+

  let headerLength = 5;
  if (data.length < headerLength) {
    conn.end();
    return;
  }
  const cmd = data[1];
  const addrtype = data[3];
  if (cmd !== 1) {
    console.log('unsupported cmd:', cmd);
    const reply = Buffer.from('\u0005\u0007\u0000\u0001\u0000\u0000\u0000\u0000\u0000\u0000', 'binary');
    conn.write(reply);
    conn.end();
    return;
  }
  if (![1, 3, 4].includes(addrtype)) {
    console.log('unsupported addrtype:', addrtype);
    conn.end();
    return;
  }
  addrToSend = data.subarray(3, 4).toString('binary');

  // read address and port
  if (addrtype === 1) {
    // ipv4
    headerLength = 4 + 4 + 2;
    if (data.length < headerLength) {
      conn.end();
      return;
    }
    remoteAddr = inetNtoa(4, data.subarray(4, 8));
    addrToSend += data.subarray(4, 10).toString('binary');
    remotePort = new DataView(data.buffer).getUint16(8);
  } else if (addrtype === 4) {
    // ipv6
    headerLength = 4 + 16 + 2;
    if (data.length < headerLength) {
      conn.end();
      return;
    }
    remoteAddr = inetNtoa(6, Buffer.from(data.subarray(4, 20)));
    addrToSend += data.subarray(4, 22).toString('binary');
    remotePort = new DataView(data.buffer).getUint16(20);
  } else {
    const addrLen = data[4];
    headerLength = 5 + addrLen + 2;
    if (data.length < headerLength) {
      conn.end();
      return;
    }
    remoteAddr = new TextDecoder().decode(data.subarray(5, 5 + addrLen));
    addrToSend += data.subarray(4, 5 + addrLen + 2).toString('binary');
    remotePort = new DataView(data.buffer).getUint16(5 + addrLen);
  }
  let buf = Buffer.alloc(10);
  buf.write('\u0005\u0000\u0000\u0001', 0, 4, 'binary');
  buf.write('\u0000\u0000\u0000\u0000', 4, 4, 'binary');
  buf.writeUInt16BE(remotePort, 8);
  conn.write(buf);
  // connect to remote server
  // ws = new WebSocket aServer, protocol: "binary"

  if (HTTPPROXY) {
    // WebSocket endpoint for the proxy to connect to
    //console.log('attempting to connect to WebSocket %j', aServer);

    // create an instance of the `HttpsProxyAgent` class with the proxy server information
    const agent = new HttpsProxyAgent(HTTPPROXY);

    ws = new WebSocket(aServer, {
      protocol: 'binary',
      agent,
    });
  } else {
    ws = new WebSocket(aServer, {
      protocol: 'binary',
    });
  }

  ws.on('error', (err) => console.error(`local: ${err}`));

  const wss = createWebSocketStream(ws);
  console.log(`connecting ${remoteAddr} via ${aServer}`);

  const writable = createTransform(encryptor.encrypt.bind(encryptor));
  writable.pipe(wss);
  writable.write(data.subarray(3));
  pipeline(conn, writable).catch(
    (e) => e.name !== 'AbortError' && console.error(`local: ${e}`),
  );
  pipeline(wss, createTransform(encryptor.decrypt.bind(encryptor)), conn).catch(
    (e) => e.name !== 'AbortError' && console.error(`local: ${e}`),
  );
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
