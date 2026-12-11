import net from 'net';
import fs from 'fs';
import WebSocket, {createWebSocketStream} from 'ws';
import parseArgs from 'minimist';
import {HttpsProxyAgent} from 'https-proxy-agent';
import {Encryptor, deriveMasterKey} from './encrypt.js';
import {inetNtoa, addrHeader, readChunk, pipeLogged} from './utils.js';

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
const KEY = deriveMasterKey(config.password);
let METHOD = config.method;
const timeout = Math.floor(config.timeout * 1000);
const MAX_PAYLOAD = 256 * 1024;
const HTTPPROXY = process.env.http_proxy;

if (HTTPPROXY) {
  console.log('http proxy:', HTTPPROXY);
}

const prepareServer = function (address) {
  if (!/^\w+:\/\//.test(address)) address = `ws://${address}`;
  const serverUrl = new URL(address);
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

const HTTP_MAX_HEADER = 16384;

function parsePort(s) {
  return /^\d+$/.test(s) && +s <= 65535 ? +s : 0;
}

async function httpHandshake(conn, data) {
  let end = data.indexOf('\r\n\r\n');
  while (end === -1) {
    if (data.length >= HTTP_MAX_HEADER) {
      conn.write(
        'HTTP/1.1 431 Request Header Fields Too Large\r\nContent-Length: 0\r\n\r\n',
      );
      conn.end();
      return null;
    }
    const more = await readChunk(conn);
    if (!more) {
      conn.end();
      return null;
    }
    data = Buffer.concat([data, more]);
    end = data.indexOf('\r\n\r\n');
  }
  const requestLine = data.subarray(0, data.indexOf('\r\n')).toString('latin1');
  const m = requestLine.match(/^CONNECT (\S+) HTTP\/1\.\d$/);
  if (!m) {
    conn.write(
      'HTTP/1.1 405 Method Not Allowed\r\nAllow: CONNECT\r\nContent-Length: 0\r\n\r\n',
    );
    conn.end();
    return null;
  }
  const t = m[1];
  let host, port;
  if (t[0] === '[') {
    const i = t.indexOf(']:');
    if (i !== -1) {
      host = t.slice(1, i);
      port = parsePort(t.slice(i + 2));
    }
  } else {
    const i = t.lastIndexOf(':');
    if (i !== -1) {
      host = t.slice(0, i);
      port = parsePort(t.slice(i + 1));
    }
  }
  const head = host && port ? addrHeader(host, port) : null;
  if (!head) {
    conn.write('HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n');
    conn.end();
    return null;
  }
  conn.write('HTTP/1.1 200 Connection Established\r\n\r\n');
  return [host, port, Buffer.concat([head, data.subarray(end + 4)])];
}

const server = net.createServer(async (conn) => {
  console.log('local connected');
  server.getConnections(function (err, count) {
    console.log('concurrent connections:', count);
  });
  const encryptor = Encryptor.client(KEY, METHOD);
  let ws;
  const aServer = getServer();

  conn.on('error', (err) => console.error(`local: ${err}`));
  conn.setTimeout(timeout, () => conn.destroy());

  let data = await readChunk(conn);
  if (!data) {
    conn.end();
    return;
  }

  let remoteAddr = null;
  let remotePort = null;
  let toRemote;

  if (data[0] !== 5) {
    const res = await httpHandshake(conn, data);
    if (!res) return;
    [remoteAddr, remotePort, toRemote] = res;
  } else {
    // handshake
    conn.write(Buffer.from([5, 0]));

    const requestStart = 2 + (data[1] || 0);
    if (data.length > requestStart) {
      data = data.subarray(requestStart);
    } else {
      data = await readChunk(conn);
      if (!data) {
        conn.end();
        return;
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
      const reply = Buffer.from(
        '\u0005\u0007\u0000\u0001\u0000\u0000\u0000\u0000\u0000\u0000',
        'binary',
      );
      conn.write(reply);
      conn.end();
      return;
    }
    if (![1, 3, 4].includes(addrtype)) {
      console.log('unsupported addrtype:', addrtype);
      conn.end();
      return;
    }
    // read address and port
    if (addrtype === 1) {
      // ipv4
      headerLength = 4 + 4 + 2;
      if (data.length < headerLength) {
        conn.end();
        return;
      }
      remoteAddr = inetNtoa(4, data.subarray(4, 8));
      remotePort = data.readUInt16BE(8);
    } else if (addrtype === 4) {
      // ipv6
      headerLength = 4 + 16 + 2;
      if (data.length < headerLength) {
        conn.end();
        return;
      }
      remoteAddr = inetNtoa(6, data.subarray(4, 20));
      remotePort = data.readUInt16BE(20);
    } else {
      const addrLen = data[4];
      headerLength = 5 + addrLen + 2;
      if (data.length < headerLength) {
        conn.end();
        return;
      }
      remoteAddr = new TextDecoder().decode(data.subarray(5, 5 + addrLen));
      remotePort = data.readUInt16BE(5 + addrLen);
    }
    let buf = Buffer.alloc(10);
    buf.write('\u0005\u0000\u0000\u0001', 0, 4, 'binary');
    buf.write('\u0000\u0000\u0000\u0000', 4, 4, 'binary');
    buf.writeUInt16BE(remotePort, 8);
    conn.write(buf);
    toRemote = data.subarray(3);
  }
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
      maxPayload: MAX_PAYLOAD,
    });
  } else {
    ws = new WebSocket(aServer, {
      protocol: 'binary',
      maxPayload: MAX_PAYLOAD,
    });
  }

  ws.on('error', (err) => console.error(`local: ${err}`));

  const wss = createWebSocketStream(ws);
  wss.on('error', (err) => console.error(`local: ${err}`));
  console.log(`connecting ${remoteAddr} via ${aServer}`);

  conn.unshift(toRemote);
  pipeLogged('local', conn, encryptor.encryptStream(), wss);
  pipeLogged('local', wss, encryptor.decryptStream(), conn);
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
