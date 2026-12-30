# JEND Deployment Guide

The hosted site uses `/api/ws`, `/api/turn` and `/api/drop`. Current native CLI transfers and legacy terminal connect sessions with newly generated private codes use hosted signaling by default. Set `JEND_NATIVE_SIGNAL_URL` for a compatible private WSS endpoint. A private service must provide a TURN issuer via `JEND_TURN_AUTH_URL` or a configured custom relay to offer relayed connections.

## 1. Optional legacy AWS infrastructure (CDK)

The original Cognito pool and registry in the published v2.11.0 configuration are unavailable. Do not rely on those values. Use a separately configured deployment for S3 or legacy MQTT.

- **Registry & Discovery:** DynamoDB + Lambda for matching sender/receiver connection offers.
- **Relay (TURN/STUN):** An EC2 instance running `coturn` to relay WebRTC/QUIC traffic when direct P2P is blocked (e.g., symmetric NATs, enterprise firewalls).
- **Authentication:** Amazon Cognito for identity management.
- **Cloud Storage (S3 Mode):** An S3 bucket for temporary, asynchronous file transfers (`--s3` flag).

### Deployment Steps

1. Configure your AWS credentials (`aws configure`).
2. Navigate to the `infra` directory:

   ```bash
   cd infra
   ```

3. Install dependencies and bootstrap the CDK (if this is your first time using CDK in this account/region):

   ```bash
   npm install
   npx cdk bootstrap
   ```

4. Deploy the stack:

   ```bash
   npx cdk deploy
   ```

   This will output the created API Gateway endpoints, Cognito Identity Pool ID, and S3 Bucket name.

### Updating the App Settings

Set only the variables for the features you run on your own infrastructure. Verify permissions and test before distributing codes.

- For S3 set `JEND_S3_BUCKET`, `AWS_REGION` for the bucket and `JEND_IDENTITY_POOL_ID` for Cognito.
- For legacy signaling set `JEND_MQTT_ENDPOINT` or the AWS IoT hostname `JEND_IOT_ENDPOINT` and `JEND_IDENTITY_POOL_ID` on both devices. A private QR client also requires its HTTPS origin in `JEND_QR_WEB_ORIGIN`.
- For legacy registry discovery set `JEND_REGISTRY_URL` to your HTTPS API base. New private codes skip this registry.

## 2. Web Frontend (React)

JEND includes a React web application (`web/` directory) that acts as a secure, browser-based receiver. This allows senders to share a QR code in their terminal, which the receiver can scan to download the file directly in their browser without installing JEND.

### Development

1. Navigate to the `web` directory:

   ```bash
   cd web
   ```

2. Install Node.js dependencies:

   ```bash
   npm install --legacy-peer-deps
   ```

3. Run the development server:

   ```bash
   npm run dev
   ```

### Building for Production

To build the optimized static bundle:

```bash
npm run build
```

The output will be generated in `web/dist`. You can host these static files on any specialized web host (e.g., Vercel, Netlify, AWS S3 + CloudFront, GitHub Pages).

### Configuration

The production web client uses same-origin services. Build the hosted site with `npm run build:site` and deploy the matching functions and rewrites. A static-only host cannot serve these functions. For development, set `VITE_SIGNAL_URL`, `VITE_TUNNEL_URL` and `VITE_TURN_AUTH_URL` as appropriate.

## Browser rooms across server instances

The web project serves WebSocket signaling at `/api/ws`. A single process can run with in-memory rooms. When the host routes requests across processes, clients can see an inactive code even while the sender is waiting. The browser briefly retries ambiguous misses. For reliable pairing across instances, set the server-only `JEND_REDIS_URL` to a dedicated TLS Redis endpoint that supports Lua and Pub/Sub. Keep production and preview stores separate. Never put this value in a browser variable.

The store holds a hash of each room name as a key, random socket identifiers and the mode for up to 270 seconds. Signaling messages use transient Pub/Sub. A disconnected pair closes its room. The data channel carries the files and chat messages. A separate TURN service is still needed for networks that prevent direct connections.

Run `node --test web/test/sharedRooms.test.mjs` with `JEND_TEST_REDIS_URL` pointing at an isolated local Redis or Valkey test instance to exercise 20 concurrent rooms across three independent handlers. The test skips when that variable is absent.

## Managed browser relay

Set the production-only secrets `JEND_TURN_KEY_ID` and `JEND_TURN_SECRET` to the ID and secret of the JEND Cloudflare Realtime TURN key. Rotate them together. Never use a `VITE_` prefix for either secret. The site and hosted WebRTC CLI request 15-minute credentials from `GET /api/turn`. The endpoint sends no permanent secrets to clients and disables caching. Supported routes include TURN over UDP and TURN over TLS on port 443. When credential issuance fails, normal clients keep direct connections available.

The endpoint allows up to 60 credential requests per client IP per minute, 300 per minute overall and 2,000 per day. These limits use shared Redis counters when configured and per-process counters in local development. Redis errors with a configured URL stop new grants. The counters limit credentials, not bytes. Monitor account-wide Realtime traffic separately. Disable issuance by removing the key from the provider and the deployment, then redeploy.

WebRTC CLI tests can set `JEND_RELAY_ONLY=true` and override the issuer with `JEND_TURN_AUTH_URL` on HTTPS or loopback. Direct QUIC and S3 transfers have separate infrastructure. The relay transports encrypted packets and cannot make a connection through a network that denies all supported transports.

## One-time HTTPS links

Deploy the same-origin `POST /api/drop` function with the web client. Set the server-only `JEND_REDIS_URL` to a shared TLS Redis endpoint supporting Lua and binary hash fields. No local memory fallback is used. Disable request-body logging. A JSON POST of `{"op":"check"}` tests reachability without a transfer. It cannot establish that larger requests or uploads will succeed.

Clients generate a random link key and encrypt metadata and 256 KiB chunks with AES-256-GCM. The URL fragment carries the key. The endpoint receives ciphertext, transfer size, an opaque ID and action-specific capabilities. Clients verify the plaintext SHA-256 and the sender checks a keyed receipt. The active payload expires after five minutes or is removed upon acknowledgement or cancellation. Service providers may keep operational logs or backups. The web flow relies on trusted site code and private link sharing.

To bound usage, the endpoint reserves bytes when a transfer starts, with a 64 KiB minimum. Cancellations still count. Limits per 24-hour counter window are 24 MiB and 96 starts per IP, 64 MiB and 512 starts across the service, and 96 MiB of encrypted reads including retries. Minute limits are 360 requests per IP and 1,800 overall. Shared school or office addresses can reach these limits together. Monitor provider quotas separately. The limits do not cap all requests, infrastructure costs or other Redis consumers.
