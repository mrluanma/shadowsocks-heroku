# shadowsocks-heroku

shadowsocks-heroku is a lightweight tunnel proxy which can help you get through firewalls. It started as a port of [shadowsocks](https://github.com/clowwindy/shadowsocks), but through a different protocol.

shadowsocks-heroku uses WebSocket instead of raw sockets, so it can be deployed on [Heroku](https://www.heroku.com/).

The protocol is INCOMPATIBLE with shadowsocks. It is an AEAD record
protocol: the password is stretched once at startup with scrypt, each
connection mixes in a random client salt via HKDF to produce
direction-separated keys, and traffic is carried in length-prefixed
records authenticated with AES-256-GCM or ChaCha20-Poly1305.

The local side auto-detects the proxy protocol on its listen port:
SOCKS5 (no-auth, CONNECT only) and HTTP CONNECT are both accepted.

## Local development

```
$ npm install
$ npm test
```

`npm test` starts both ends locally and fetches a page through each
proxy protocol.

## Heroku

### Usage

```
$ heroku create
Creating still-tor-8707... done, stack is cedar-14
http://still-tor-8707.herokuapp.com/ | git@heroku.com:still-tor-8707.git
```

Push the code to Heroku.

```
$ git push heroku master
…
-----> Compressing... done, 5.1MB
-----> Launching... done, v3
       http://still-tor-8707.herokuapp.com/ deployed to Heroku

To git@heroku.com:still-tor-8707.git
 * [new branch]      master -> master
```

Set a few configs:

```
$ heroku config:set METHOD=aes-256-gcm KEY=foobar
Setting config vars and restarting still-tor-8707... done, v11
KEY:    foobar
METHOD: aes-256-gcm
```

Install project dependencies with `npm install`:

```
$ npm install
…
```

Then run:

```
$ node local.js --server wss://still-tor-8707.herokuapp.com --local_port 1080 --method aes-256-gcm --password foobar --remote_port 443
server listening at { address: '127.0.0.1', family: 'IPv4', port: 1080 }
```

Then point your browser or tools at either proxy protocol on port 1080:

```
SOCKS5       127.0.0.1:1080
HTTP CONNECT 127.0.0.1:1080   (e.g. curl --proxy http://127.0.0.1:1080)
```

### Configuration

`config.json` holds the defaults; command-line flags
(`--server`, `--local_port`, `--local_address`, `--remote_port`,
`--password`, `--method`, `--config_file`) override it. On the server,
`PORT`, `KEY`, and `METHOD` environment variables take precedence.

| Option          | Meaning                                  |
| --------------- | ---------------------------------------- |
| `server`        | `ws(s)://` upstream URL (client only)    |
| `local_address` | listen address                           |
| `local_port`    | listen port (client only)                |
| `remote_port`   | upstream port; `PORT` env wins on server |
| `password`      | shared secret; `KEY` env wins on server  |
| `method`        | cipher; `METHOD` env wins on server      |
| `timeout`       | idle socket timeout in seconds           |

If `http_proxy` is set, the client routes its WebSocket through that
HTTP proxy.

**Change the default password.** `config.json` ships a placeholder;
anyone who deploys without setting `KEY` runs a proxy with a publicly
known key.

### Troubleshooting

If there is something wrong, you can check the logs by:

```
$ heroku logs -t --app still-tor-8707
```

## Supported Ciphers

- aes-256-gcm
- chacha20-poly1305
