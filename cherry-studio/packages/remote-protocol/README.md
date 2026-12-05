# Remote protocol

Portable schemas shared by Desktop and Mobile.
The root owns JSON-RPC and connection contracts. Configuration transfer and the execution
failure snapshot have separate exports; none of them owns sockets, keys, persistence or reconnection.
The root also owns the shared discovery service type, TXT format and fixed WebSocket
path. These are Cherry peer interoperability contracts, not listener or routing policy.

Published as `@cherrystudio/remote-protocol` through the repository's Changesets release
workflow. Package versions follow semver independently of the negotiated wire protocol
version. Building or passing package tests alone does not qualify Desktop, Expo or relay interoperability.

Run `pnpm --filter @cherrystudio/remote-protocol test`, `typecheck` and `build`.
External consumers enter through the package exports, never `src/` deep imports.

## Connection addresses

`connection.hello.connectionEndpointsVersion: 1` advertises `connection.endpoints`.
The request names an already approved domain; the desktop rechecks its current grant
before and after preparing the response. The result contains the desktop identity and
at most 32 direct endpoints, with no invitation or VPN credentials. Clients pin the
identity, keep suggestions ephemeral, and persist only explicitly verified selections.
Peers without this optional capability retain existing pairing and manual-address flows.

## Failure outcomes

`./failure` owns the bounded execution failure snapshot shared by live streams, persistence
outcomes and stored message errors. It carries a message, a retry flag and a versioned
cause: a reason code from a fixed vocabulary, the layer that produced it and optional
context such as the HTTP status and the provider or model identity. The schema accepts
only the versioned reason vocabulary, and a serialized snapshot never exceeds 4 KiB.

## Pairing addresses

`pairingQrSchema` accepts legacy v2 IP/port invitations and v3 invitations with complete
`endpoints` (`host`, `port`, `security`). `fixtures/pairing-qr.json` is also exercised by
Mobile's lightweight startup schema. Keep the fixture copy aligned when changing the wire contract.
`parseDirectEndpoint` accepts HTTP(S) input as an alias for WS(S), preserving TLS and explicit ports.
The fixed route remains `/v1/remote/connect`; advertised endpoints use `advertisedEndpointSchema`
to reject loopback and wildcard destinations.
