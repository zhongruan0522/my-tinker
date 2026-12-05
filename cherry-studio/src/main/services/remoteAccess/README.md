# Remote access

Direct remote access over the API Gateway's existing HTTP listener, using reachable LAN,
company or VPN addresses. The lifecycle service owns encrypted WebSocket connections, pairing
invitations and device authorization. A device proves its identity during pairing and receives
an access token bound to the approved capability grant.

| File | Owns |
|---|---|
| `RemoteAccessService.ts` | Accepts sockets from the gateway's `/v1/remote/connect` ws route, identity, sweep, connection registry |
| `RemoteAdvertisement.ts` | Publishes the actual Gateway port and public identity while LAN access is enabled; refreshes interface changes and withdraws on shutdown |
| `RemoteConnection.ts` | Per-connection RPC: hello/authenticate/refresh/ping, pairing, configuration export |
| `RemotePairing.ts` / `RemoteTokens.ts` / `deviceIdentity.ts` | Invitation + claim state, access tokens, Ed25519 identity file |

The desktop identity is sealed with `safeStorage`. Without an OS key store (Linux `basic_text`), it is
stored unencrypted with mode `0600`. An existing identity is never regenerated: a sealed identity whose
key store disappears is an error, since replacing it would unpair every device.

SQLite writes stay in their owning data services. No relay service is provided here.

Discovery publishes only the eligible interface addresses passed to Bonjour, excluding scoped and link-local IPv6.
The pinned Bonjour patch adds an optional address allowlist to record generation; the same list is used for publication and withdrawal.

`connection.endpoints` requires an authenticated, current capability and returns the
Gateway's actual IPv4 / IPv6 interface addresses (excluding scoped link-local IPv6) and port without creating an invitation.
The mobile owns candidate verification and address persistence. Any reachable network can
carry a connection; VPN clients are configured outside Cherry Studio.

An identical pending pairing claim can be retried by the same proven device key; changed
claim contents or another key still conflict. Settings reads pending claims on entry and
ignores responses superseded by later pairing events or a stopped LAN listener.
