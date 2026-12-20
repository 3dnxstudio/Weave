# @weave/relay

Forwards the messages of a room to the others in it. It stores nothing, and cannot read encrypted rooms.

```ts
import { createRelayServer } from "@weave/relay";

const relay = await createRelayServer({ port: 8787, host: "0.0.0.0" });
console.log(relay.url);
```

Part of [Weave](https://github.com/3dnxstudio/Weave), a multiplayer-first, offline-first web language.
