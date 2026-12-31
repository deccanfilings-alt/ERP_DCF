// The preload's API (src/preload/office-preload.ts) and a WebRTC helper,
// shared by both Office files windows.

export interface OfficeBridge {
  invoke<T = Record<string, unknown>>(channel: string, arg?: Record<string, unknown>): Promise<T>;
  send(channel: string, arg: unknown): void;
  on(channel: string, cb: (arg: unknown) => void): void;
}

export const bridge = (window as unknown as { officeBridge: OfficeBridge }).officeBridge;

/**
 * Wait until the connection has gathered its routes (direct and relay), so
 * one offer / answer carries everything: done when the browser says so, or
 * once routes stop coming (a relay route, or a short quiet spell), or after
 * `ms` at most. Call it BEFORE setLocalDescription, so no route is missed.
 */
export function gathered(pc: RTCPeerConnection, ms = 15_000): Promise<void> {
  if (pc.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    let quiet: number | undefined;
    let haveRelay = false;
    const max = window.setTimeout(done, ms);
    function done() {
      clearTimeout(max);
      clearTimeout(quiet);
      pc.removeEventListener("icegatheringstatechange", check);
      pc.removeEventListener("icecandidate", onCandidate);
      resolve();
    }
    function check() {
      if (pc.iceGatheringState === "complete") done();
    }
    function onCandidate(e: RTCPeerConnectionIceEvent) {
      if (!e.candidate) return done();
      if (e.candidate.type === "relay") haveRelay = true;
      clearTimeout(quiet);
      // After a relay route, a little more for the rest; without one, wait longer.
      quiet = window.setTimeout(done, haveRelay ? 400 : 1500);
    }
    pc.addEventListener("icegatheringstatechange", check);
    pc.addEventListener("icecandidate", onCandidate);
  });
}

/**
 * The first connection in a window can wait several seconds before it starts
 * finding routes (Windows network checks); later ones are instant. Start a
 * throwaway one early so the real one doesn't wait.
 */
export function warmUp(): void {
  try {
    const pc = new RTCPeerConnection({ iceServers: [] });
    pc.createDataChannel("warm-up");
    void pc
      .createOffer()
      .then((o) => pc.setLocalDescription(o))
      .catch(() => undefined);
    window.setTimeout(() => pc.close(), 15_000);
  } catch {
    /* no WebRTC: the real connection will say so */
  }
}
