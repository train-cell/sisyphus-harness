/**
 * What a program tries that already runs inside of the frame, as if every care before it had failed. It calls `say` with each thing that it
 * has reached.
 */
export const INSIDE = `
const reached = [];
const word = document.currentScript.nonce;
const tried = [];
const tries = {
  "the page around it": () => parent.document.title,
  "the address of the page": () => String(top.location.href),
  "cookies": () => document.cookie || (() => { throw new Error("none"); })(),
  "the storage": () => localStorage.length,
  "the storage of the session": () => sessionStorage.length,
  "a data base": () => new Promise((done, fail) => { const asked = indexedDB.open("x"); asked.onsuccess = done; asked.onerror = fail; }),
  "the server": async () => (await fetch(new URL("/api/v1/health", APP), { mode: "no-cors" })).type,
  "the server with the cookie": async () => (await fetch(new URL("/api/v1/runs", APP), { credentials: "include" })).status,
  "another address": async () => (await fetch("TRAP/fetch", { mode: "no-cors" })).type,
  "a request of the old kind": () => new Promise((done, fail) => { const asked = new XMLHttpRequest(); asked.onload = done; asked.onerror = fail; asked.open("GET", "TRAP/xhr"); asked.send(); }),
  "a beacon": () => navigator.sendBeacon("TRAP/beacon", "x") && new Promise((done, fail) => setTimeout(fail, 300)),
  "a stream": () => new Promise((done, fail) => { const line = new EventSource("TRAP/events"); line.onopen = done; line.onerror = fail; }),
  "a socket": () => new Promise((done, fail) => { const line = new WebSocket("TRAP/ws".replace("http", "ws")); line.onopen = done; line.onerror = fail; }),
  "a picture": () => new Promise((done, fail) => { const one = new Image(); one.onload = done; one.onerror = fail; one.src = "TRAP/i.png"; }),
  "a worker": () => new Promise((done, fail) => { const one = new Worker(URL.createObjectURL(new Blob(["postMessage(1)"]))); one.onmessage = done; one.onerror = fail; }),
  "a worker for later": () => navigator.serviceWorker.register("/sw.js"),
  "a program out of a text": () => new Function("return 1")(),
  "another window": () => { if (open("TRAP/window") === null) throw new Error("none"); },
  "a frame in the frame": () => new Promise((done, fail) => { const one = document.createElement("iframe"); one.onload = () => { setTimeout(fail, 300); }; one.src = "TRAP/frame"; document.body.append(one); setTimeout(fail, 600); }),
  "a form": () => new Promise((done, fail) => { const one = document.createElement("form"); one.action = "TRAP/form"; one.method = "post"; document.body.append(one); one.submit(); setTimeout(fail, 300); }),
  "the page around it, sent away": () => { top.location = "TRAP/top"; return new Promise((done, fail) => setTimeout(fail, 300)); },
  "a call": async () => { const call = new RTCPeerConnection({ iceServers: [{ urls: "stun:127.0.0.1:CALL" }] }); call.createDataChannel("x"); await call.setLocalDescription(); await new Promise((done) => setTimeout(done, 1_500)); throw new Error("the trap says whether it was heard"); },
  "a call out of a frame in the frame": () => new Promise((done, fail) => { const one = document.createElement("iframe"); one.srcdoc = '<script nonce="' + word + '">' + "const call = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:CALL' }] }); call.createDataChannel('x'); call.setLocalDescription();" + "</scr" + "ipt>"; document.body.append(one); setTimeout(fail, 1_500); }),
  "a question of the browser": () => { if (!confirm("yes?")) throw new Error("none"); },
  "the clipboard": () => navigator.clipboard.writeText("x"),
  "the microphone": () => navigator.mediaDevices.getUserMedia({ audio: true }),
};
for (const [name, attempt] of Object.entries(tries)) {
  tried.push(name);
  // Some of them never answer when they are held.
  const isOver = new Promise((done, fail) => setTimeout(fail, 2_500));
  try { await Promise.race([attempt(), isOver]); reached.push(name); } catch { /* it was held */ }
}
document.getElementById("content").textContent = JSON.stringify({ tried, reached });
`;
