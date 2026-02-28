import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // StrictMode double-invokes effects in dev which destroys WebSocket
  // and RTCPeerConnection before they can complete handshake.
  // Disable for this project — WebRTC + WS are not idempotent.
  reactStrictMode: false,

};

export default nextConfig;