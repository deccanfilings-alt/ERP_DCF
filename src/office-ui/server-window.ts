// The office PC's hidden window: holds one WebRTC connection per laptop and
// passes every message to main (src/main/office-server.ts), which does the
// file work. Nothing here touches files.
import { bridge, gathered, warmUp } from "./bridge";

warmUp();

interface Peer {
  pc: RTCPeerConnection;
  dc: RTCDataChannel | null;
}
const peers = new Map<string, Peer>();

function closePeer(sid: string, tell: boolean): void {
  const p = peers.get(sid);
  if (!p) return;
  peers.delete(sid);
  try {
    p.dc?.close();
    p.pc.close();
  } catch {
    /* already closed */
  }
  if (tell) bridge.send("office-host:closed", { sid });
}

bridge.on("office-host:offer", async (arg) => {
  const { sid, offer, ice } = arg as { sid: string; offer: string; ice: RTCIceServer[] };
  try {
    const pc = new RTCPeerConnection({ iceServers: ice });
    const peer: Peer = { pc, dc: null };
    peers.set(sid, peer);
    pc.ondatachannel = (e) => {
      const dc = e.channel;
      dc.binaryType = "arraybuffer";
      peer.dc = dc;
      dc.onopen = () => bridge.send("office-host:open", { sid });
      dc.onmessage = (m) => bridge.send("office-host:in", { sid, data: m.data });
      dc.onclose = () => closePeer(sid, true);
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "failed" || pc.connectionState === "closed") closePeer(sid, true);
    };
    await pc.setRemoteDescription({ type: "offer", sdp: offer });
    const routes = gathered(pc);
    await pc.setLocalDescription(await pc.createAnswer());
    await routes;
    bridge.send("office-host:answer", { sid, answer: pc.localDescription?.sdp });
  } catch (e) {
    closePeer(sid, false);
    bridge.send("office-host:answer", { sid, error: String(e) });
  }
});

bridge.on("office-host:out", (arg) => {
  const { sid, data } = arg as { sid: string; data: string | Uint8Array };
  const dc = peers.get(sid)?.dc;
  if (dc?.readyState !== "open") return;
  if (typeof data === "string") dc.send(data);
  else dc.send(data as Uint8Array<ArrayBuffer>);
});

bridge.on("office-host:drop", (arg) => {
  const { sid } = arg as { sid: string };
  // Let a last "bye" message go out first.
  setTimeout(() => closePeer(sid, false), 500);
});
