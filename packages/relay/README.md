# @weave/relay

Forwards the messages of a room to the others in it. It stores nothing, and cannot read encrypted rooms.

```ts
import { createRelayServer } from "@weave/relay";

const relay = await createRelayServer({ port: 8787, host: "0.0.0.0" });
console.log(relay.url);
```

## On the Internet

A relay lets in anyone who has its address, and gives the content of a room to anyone who has its name. Encrypted
rooms (`#key=...`) limit this to the people who have the link. These options limit the rest:

| Option | Default | Effect |
|---|---|---|
| `maxMessageBytes` | 16 MB | Closes who sends a larger message. A whole room travels in one when someone joins it |
| `maxMessagesPerSecond` | 1000 | Closes who sends more, beyond twice as many at once |
| `maxClients` | 1000 | Refuses the next ones |
| `heartbeatMs` | 30 s | Closes the clients that no longer answer |
| `allowedOrigins` | all | Pages that can connect, or `"same"`. Browsers only: any other program can lie about it |
| `authorize` | all | `(request) => boolean`, to check a token or a cookie |

Two clients of a room cannot have the same identifier, and none can speak for another one. The relay does not check
what the messages say: the apps ignore what is not valid, but whoever can enter a room can change everything in it.
It speaks `ws://`: put it behind a proxy that gives it `wss://`.

Part of [Weave](https://github.com/3dnxstudio/Weave), a multiplayer-first, offline-first web language.
