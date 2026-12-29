// Cordas no Ar v2 — pinch nas duas mãos CRIA a corda e ela FICA FIXA NO AR.
// Depois é só tocar a corda com qualquer dedo pra dedilhar. Sem menu, só câmera.
const video = document.getElementById('camera');
const canvas = document.getElementById('tela');
const ctx = canvas.getContext('2d', { alpha: true });
const hintEl = document.getElementById('hint');
const dadosEl = document.getElementById('dados');
const erroEl = document.getElementById('erro');
const apagarBtn = document.getElementById('apagar');
const params = new URLSearchParams(location.search);
const DEMO = params.has('demo');
const demoT0 = parseFloat(params.get('t') || '0') || 0;

const CONEXOES = [[0,1],[1,2],[2,3],[3,4],[0,5],[5,6],[6,7],[7,8],[5,9],[9,10],[10,11],[11,12],[9,13],[13,14],[14,15],[15,16],[13,17],[17,18],[18,19],[19,20],[0,17]];
const PONTAS = [4, 8, 12, 16, 20]; // qualquer ponta de dedo toca a corda
const CORES = [
  { brilho: 'rgba(80,200,255,0.38)', nucleo: '#bfe9ff' },
  { brilho: 'rgba(255,210,90,0.38)', nucleo: '#ffe9b0' },
  { brilho: 'rgba(255,120,220,0.38)', nucleo: '#ffd0f2' },
];
let W = 0, H = 0, DPR = 1;
function redimensionar() {
  DPR = Math.min(devicePixelRatio || 1, 1.75);
  W = innerWidth; H = innerHeight;
  canvas.width = W * DPR; canvas.height = H * DPR;
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
}
addEventListener('resize', redimensionar);
addEventListener('orientationchange', () => setTimeout(redimensionar, 250));
redimensionar();

// ---------- Áudio: corda dedilhada Karplus-Strong ----------
let audio = null, master = null;
const cacheNotas = new Map();
function garantirAudio() {
  if (!audio) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    audio = new AC();
    master = audio.createGain(); master.gain.value = 0.9;
    const comp = audio.createDynamicsCompressor();
    const delay = audio.createDelay(0.5); delay.delayTime.value = 0.16;
    const fb = audio.createGain(); fb.gain.value = 0.22;
    const wet = audio.createGain(); wet.gain.value = 0.16;
    master.connect(comp); comp.connect(audio.destination);
    master.connect(delay); delay.connect(fb); fb.connect(delay);
    delay.connect(wet); wet.connect(comp);
  }
  if (audio.state === 'suspended') audio.resume().catch(() => {});
}
function bufferCorda(freq) {
  const chave = Math.round(freq * 10);
  if (cacheNotas.has(chave)) return cacheNotas.get(chave);
  const sr = audio.sampleRate, n = Math.floor(sr * 2.2);
  const buf = audio.createBuffer(1, n, sr), d = buf.getChannelData(0);
  const N = Math.max(2, Math.round(sr / freq));
  for (let i = 0; i < N; i++) d[i] = Math.random() * 2 - 1;
  const amort = freq > 600 ? 0.994 : 0.996;
  for (let i = N; i < n; i++) d[i] = amort * 0.5 * (d[i - N] + (i - N + 1 < n ? d[i - N + 1] : d[i - N]));
  if (cacheNotas.size > 40) cacheNotas.clear();
  cacheNotas.set(chave, buf);
  return buf;
}
function tocar(freq, forca) {
  if (!audio || audio.state !== 'running') return;
  const src = audio.createBufferSource(); src.buffer = bufferCorda(freq);
  const g = audio.createGain(); g.gain.value = Math.min(1, 0.3 + forca * 0.85);
  src.connect(g); g.connect(master); src.start();
}
const ESCALA = [0, 2, 4, 7, 9];
const NOMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
function notaDaCorda(compPx, indice) {
  const rel = Math.max(0.1, Math.min(1.05, compPx / Math.max(W, H)));
  let grau = Math.round((1 - (rel - 0.1) / 0.95) * 10) + indice * 2; // cada corda numa altura
  grau = Math.max(0, Math.min(14, grau));
  const midi = 50 + ESCALA[grau % 5] + 12 * Math.floor(grau / 5);
  return { midi, freq: 440 * Math.pow(2, (midi - 69) / 12), nome: NOMES[midi % 12] + (Math.floor(midi / 12) - 1) };
}

// ---------- Estado ----------
let landmarker = null, stream = null, cameraOk = false, tentando = false;
let maos = [], maosVistas = 0;
let ultimaNota = null;
// cordas FIXAS no ar: âncoras congeladas {a,b} em px da tela
const cordas = []; window.__cordas = cordas; // gancho de QA // {a,b,cor,nota,vibra,fase,ultimoPluck,nasceu,lados:Map,perto:Map}
let criando = null;      // {desde, amostrasA:[], amostrasB:[]} enquanto os 2 pinches seguram
let criacaoArmada = true; // só cria de novo depois de soltar pelo menos um pinch
let flashAte = 0;

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
function praTela(p) {
  const vw = video.videoWidth || 1280, vh = video.videoHeight || 720;
  const escala = Math.max(W / vw, H / vh);
  const dw = vw * escala, dh = vh * escala;
  return { x: W - ((W - dw) / 2 + p.x * dw), y: (H - dh) / 2 + p.y * dh };
}
function analisarMao(landmarks, anterior) {
  const pts = landmarks.map(praTela);
  if (anterior) for (let i = 0; i < 21; i++) {
    const d = dist(pts[i], anterior.pts[i]);
    const a = Math.min(0.92, 0.4 + d / 80);
    pts[i] = { x: anterior.pts[i].x + (pts[i].x - anterior.pts[i].x) * a, y: anterior.pts[i].y + (pts[i].y - anterior.pts[i].y) * a };
  }
  const tamanho = Math.max(28, dist(pts[0], pts[9]));
  // pinch BEM tolerante: distância polegar-indicador relativa ao tamanho da mão,
  // suavizada, com hysteresis larga (entra fácil, só sai quando abre de verdade)
  let pinchDist = dist(pts[4], pts[8]) / tamanho;
  if (anterior) pinchDist = anterior.pinchDist * 0.45 + pinchDist * 0.55;
  const pinch = anterior && anterior.pinch ? pinchDist < 0.72 : pinchDist < 0.52;
  return {
    pts, tamanho, pinch, pinchDist,
    pinchPt: { x: (pts[4].x + pts[8].x) / 2, y: (pts[4].y + pts[8].y) / 2 },
    pulso: pts[0],
  };
}
function casarMaos(novas) {
  const usadas = new Set();
  return novas.map(n => {
    let melhor = null, bd = 1e9;
    maos.forEach((m, i) => { if (!usadas.has(i)) { const d = dist(n.pulso, m.pulso); if (d < bd) { bd = d; melhor = i; } } });
    if (melhor != null && bd < Math.max(W, H) * 0.5) { usadas.add(melhor); return analisarMao(n.raw, maos[melhor]); }
    return analisarMao(n.raw, null);
  });
}

// ---------- Criar / tocar cordas ----------
function media(pontos) {
  const s = pontos.reduce((acc, p) => ({ x: acc.x + p.x, y: acc.y + p.y }), { x: 0, y: 0 });
  return { x: s.x / pontos.length, y: s.y / pontos.length };
}
function criarCorda(a, b, agora) {
  if (dist(a, b) < Math.min(W, H) * 0.14) return; // curta demais = foi sem querer
  const indice = cordas.length % 3;
  cordas.push({
    a: { ...a }, b: { ...b }, cor: CORES[indice],
    nota: notaDaCorda(dist(a, b), indice),
    vibra: 0.7, fase: Math.random() * 6, ultimoPluck: 0, nasceu: agora,
    lados: new Map(), perto: new Map(),
  });
  if (cordas.length > 3) cordas.shift(); // máximo 3: a mais antiga sai
  flashAte = agora + 180;
  apagarBtn.hidden = false;
  mostrarHint('✨ corda criada! solte os dedos e toque nela pra tocar', 4200);
  const c = cordas[cordas.length - 1];
  ultimaNota = c.nota; tocar(c.nota.freq, 0.5); // confirma com um toque suave
}
function dedilhar(c, forca, agora) {
  if (agora - c.ultimoPluck < 150) return;
  c.ultimoPluck = agora;
  c.vibra = Math.min(1, 0.5 + forca * 0.7);
  ultimaNota = c.nota;
  tocar(c.nota.freq, forca);
}
function ladoDoPonto(p, a, b) { return Math.sign((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)); }
function distSegmento(p, a, b) {
  const vx = b.x - a.x, vy = b.y - a.y, L2 = vx * vx + vy * vy || 1;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / L2));
  return { d: dist(p, { x: a.x + vx * t, y: a.y + vy * t }), t };
}
const posAntDedo = new Map(); // velocidade das pontas
function tocarCordas(agora) {
  for (const c of cordas) {
    if (agora - c.nasceu < 450) continue; // respiro pra soltar os dedos sem dedilhar
    maos.forEach((mao, mi) => PONTAS.forEach(dedo => {
      const p = mao.pts[dedo], chave = mi + '-' + dedo;
      const ant = posAntDedo.get(chave);
      const vel = ant ? dist(p, ant) : 0; // px por frame
      const { d, t } = distSegmento(p, c.a, c.b);
      const lado = ladoDoPonto(p, c.a, c.b);
      const ladoAnt = c.lados.get(chave), pertoAnt = c.perto.get(chave);
      const noMeio = t > 0.04 && t < 0.96;
      // cruzou a linha = dedilhou (força pela velocidade do dedo)
      if (noMeio && lado && ladoAnt && lado !== ladoAnt && d < 42) {
        dedilhar(c, Math.min(1, 0.45 + vel / 26), agora);
      } else if (noMeio && d < 26 && pertoAnt === false && vel > 2.2) {
        // encostou na corda vindo de fora = toque
        dedilhar(c, Math.min(1, 0.4 + vel / 30), agora);
      }
      if (lado) c.lados.set(chave, lado);
      c.perto.set(chave, d < 34);
    }));
  }
  maos.forEach((mao, mi) => PONTAS.forEach(dedo => posAntDedo.set(mi + '-' + dedo, { ...mao.pts[dedo] })));
}

// ---------- Desenho ----------
function desenharCorda(c, agora) {
  const { a, b } = c, comp = dist(a, b);
  const vib = c.vibra * Math.sin(agora / 26 + c.fase) * Math.min(30, comp * 0.07);
  const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
  const nx = -(b.y - a.y) / (comp || 1), ny = (b.x - a.x) / (comp || 1);
  ctx.lineCap = 'round';
  ctx.strokeStyle = c.cor.brilho; ctx.lineWidth = 11;
  ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.quadraticCurveTo(mx + nx * vib, my + ny * vib, b.x, b.y); ctx.stroke();
  ctx.strokeStyle = c.vibra > 0.22 ? '#ffffff' : c.cor.nucleo; ctx.lineWidth = 3.2;
  ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.quadraticCurveTo(mx + nx * vib, my + ny * vib, b.x, b.y); ctx.stroke();
  for (const p of [a, b]) { // âncoras fixas no ar
    ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(p.x, p.y, 6, 0, 7); ctx.fill();
    ctx.strokeStyle = c.cor.nucleo; ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.arc(p.x, p.y, 11, 0, 7); ctx.stroke();
  }
  c.vibra *= 0.93;
}
function desenharEsqueleto(mao) {
  ctx.strokeStyle = 'rgba(255,45,45,0.9)'; ctx.lineWidth = 2.5; ctx.lineCap = 'round';
  ctx.beginPath();
  for (const [i, j] of CONEXOES) { ctx.moveTo(mao.pts[i].x, mao.pts[i].y); ctx.lineTo(mao.pts[j].x, mao.pts[j].y); }
  ctx.stroke();
  ctx.fillStyle = '#2bff5e';
  for (let i = 0; i < 21; i++) { ctx.beginPath(); ctx.arc(mao.pts[i].x, mao.pts[i].y, i === 4 || i === 8 ? 5.5 : 3.5, 0, 7); ctx.fill(); }
  if (mao.pinch) {
    ctx.strokeStyle = 'rgba(255,255,255,0.95)'; ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.arc(mao.pinchPt.x, mao.pinchPt.y, 15, 0, 7); ctx.stroke();
    ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(mao.pinchPt.x, mao.pinchPt.y, 4, 0, 7); ctx.fill();
  }
}

// ---------- Lógica por frame ----------
function processar(agora) {
  ctx.clearRect(0, 0, W, H);
  if (DEMO) desenharFundoDemo();
  const pinches = maos.filter(m => m.pinch);

  // criação: os DOIS pinches segurando ~220ms congela a corda no ar
  if (pinches.length === 2 && criacaoArmada) {
    if (!criando) criando = { desde: agora, A: [], B: [] };
    criando.A.push(pinches[0].pinchPt); criando.B.push(pinches[1].pinchPt);
    // prévia tracejada seguindo os dedos enquanto segura
    const a = pinches[0].pinchPt, b = pinches[1].pinchPt;
    ctx.save(); ctx.setLineDash([10, 8]);
    ctx.strokeStyle = 'rgba(255,255,255,0.85)'; ctx.lineWidth = 3; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); ctx.restore();
    const prog = Math.min(1, (agora - criando.desde) / 220);
    for (const p of [a, b]) { // anel enchendo = quase lá
      ctx.strokeStyle = '#7CFC9A'; ctx.lineWidth = 4;
      ctx.beginPath(); ctx.arc(p.x, p.y, 22, -Math.PI / 2, -Math.PI / 2 + prog * Math.PI * 2); ctx.stroke();
    }
    if (prog >= 1) {
      criarCorda(media(criando.A.slice(-6)), media(criando.B.slice(-6)), agora);
      criando = null; criacaoArmada = false; // solta um pinch pra poder criar outra
    }
  } else {
    criando = null;
    if (pinches.length < 2) criacaoArmada = true;
    if (pinches.length === 1 && cordas.length === 0) mostrarHint('🤏 isso! agora pinch na outra mão também', 2600);
  }

  tocarCordas(agora);
  cordas.forEach(c => desenharCorda(c, agora));
  maos.forEach(desenharEsqueleto);
  if (agora < flashAte) { ctx.fillStyle = 'rgba(255,255,255,0.22)'; ctx.fillRect(0, 0, W, H); }

  const notaTxt = ultimaNota ? `${ultimaNota.nome}  ${ultimaNota.freq.toFixed(1)} Hz` : '—';
  dadosEl.textContent = `♪ ${notaTxt}\ncordas: ${cordas.length}/3 · mãos: ${maos.length}${audio && audio.state === 'running' ? '' : '\n🔇 toque na tela p/ som'}`;
}
let hintTimer = null;
function mostrarHint(texto, ms) {
  hintEl.textContent = texto; hintEl.classList.remove('some');
  clearTimeout(hintTimer);
  hintTimer = setTimeout(() => hintEl.classList.add('some'), ms || 5000);
}
mostrarHint('🤏 pinch polegar + indicador nas DUAS mãos pra criar a corda no ar', 9000);
apagarBtn.addEventListener('pointerdown', e => {
  e.stopPropagation();
  cordas.length = 0; apagarBtn.hidden = true;
  mostrarHint('cordas apagadas — pinch nas duas mãos pra criar outra', 4000);
});

// ---------- Demo sem câmera ----------
function maoSimulada(cx, cy, escala, espelho, pinchAlvo, dedoAlvo) {
  const base = [[0,1.5],[-0.55,1.05],[-0.85,0.7],[-1.0,0.35],[-1.05,0.05],[-0.42,0.35],[-0.45,-0.25],[-0.46,-0.7],[-0.46,-1.05],[-0.14,0.3],[-0.14,-0.42],[-0.14,-0.92],[-0.14,-1.28],[0.14,0.32],[0.15,-0.34],[0.15,-0.8],[0.15,-1.12],[0.4,0.42],[0.44,-0.12],[0.46,-0.5],[0.47,-0.8]];
  const pts = base.map(([x, y]) => ({ x: cx + x * escala * espelho, y: cy + y * escala }));
  let pinch = false;
  if (pinchAlvo) { pinch = true; pts[4] = { ...pinchAlvo }; pts[8] = { x: pinchAlvo.x + 5, y: pinchAlvo.y + 4 }; }
  if (dedoAlvo) pts[8] = { ...dedoAlvo };
  return { pts, tamanho: escala * 1.2, pinch, pinchDist: pinch ? 0.1 : 0.9,
    pinchPt: { x: (pts[4].x + pts[8].x) / 2, y: (pts[4].y + pts[8].y) / 2 }, pulso: pts[0] };
}
function desenharFundoDemo() {
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, '#1a2436'); g.addColorStop(1, '#0b0f18');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = 'rgba(255,255,255,0.55)'; ctx.font = '600 15px system-ui'; ctx.textAlign = 'center';
  ctx.fillText('modo demo — mãos simuladas', W / 2, 34);
}
const suave = (a, b, t) => a + (b - a) * Math.max(0, Math.min(1, t));
function maosDemo(agora) {
  const t = (agora / 1000 + demoT0) % 12, esc = Math.min(W, H) * 0.17;
  const A1 = { x: W * 0.26, y: H * 0.4 }, B1 = { x: W * 0.74, y: H * 0.4 };
  const A2 = { x: W * 0.3, y: H * 0.68 }, B2 = { x: W * 0.7, y: H * 0.68 };
  if (t < 1.4) { // pinch duplo cria a 1ª corda
    return [maoSimulada(A1.x - esc * 0.4, A1.y + esc * 0.9, esc, 1, A1),
            maoSimulada(B1.x + esc * 0.4, B1.y + esc * 0.9, esc, -1, B1)];
  }
  if (t < 5) { // solta e toca a corda fixa com o indicador, vai e volta
    const varre = Math.sin((t - 1.4) * 3.4);
    const dedo = { x: W * (0.5 + 0.14 * Math.sin((t - 1.4) * 1.1)), y: H * 0.4 + varre * H * 0.13 };
    return [maoSimulada(W * 0.16, H * 0.82, esc, 1, null),
            maoSimulada(dedo.x + esc * 0.45, dedo.y + esc * 1.05, esc, -1, null, dedo)];
  }
  if (t < 6.6) { // pinch duplo cria a 2ª corda, mais embaixo
    return [maoSimulada(A2.x - esc * 0.4, A2.y + esc * 0.9, esc, 1, A2),
            maoSimulada(B2.x + esc * 0.4, B2.y + esc * 0.9, esc, -1, B2)];
  }
  // toca as duas cordas alternando
  const varre = Math.sin((t - 6.6) * 3.2);
  const dedo = { x: W * 0.5, y: H * 0.54 + varre * H * 0.2 };
  return [maoSimulada(W * 0.16, H * 0.85, esc, 1, null),
          maoSimulada(dedo.x + esc * 0.45, dedo.y + esc * 1.05, esc, -1, null, dedo)];
}

// ---------- Câmera + IA ----------
async function abrirCamera() {
  if (tentando || cameraOk) return;
  tentando = true;
  const tentativas = [
    { video: { facingMode: { ideal: 'user' }, width: { ideal: 960 }, height: { ideal: 540 } }, audio: false },
    { video: { facingMode: { ideal: 'user' }, width: { ideal: 640 }, height: { ideal: 480 } }, audio: false },
    { video: true, audio: false },
  ];
  let ultimoErro = null;
  for (const c of tentativas) {
    try { stream = await navigator.mediaDevices.getUserMedia(c); break; }
    catch (e) { ultimoErro = e; if (e.name === 'NotAllowedError') break; }
  }
  tentando = false;
  if (!stream) {
    erroEl.hidden = false;
    const ocupado = ultimoErro && ultimoErro.name === 'NotReadableError';
    const semCamera = ultimoErro && ultimoErro.name === 'NotFoundError';
    erroEl.innerHTML = (ocupado ? '📷 A câmera está ocupada por outro app (OBS/Zoom/Meet).<br>Fecha ele e toca na tela pra tentar de novo.'
      : semCamera ? '📷 Nenhuma câmera encontrada neste aparelho.<br>Tenta pelo celular.'
      : '📷 Toque na tela e permita a câmera pra criar as cordas.')
      + `<code>${ultimoErro ? ultimoErro.name + ': ' + ultimoErro.message : ''}</code>`;
    return;
  }
  erroEl.hidden = true;
  video.srcObject = stream;
  await video.play().catch(() => {});
  cameraOk = true;
  carregarIA();
}
async function carregarIA() {
  if (landmarker) return;
  for (const base of ['https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14', 'https://unpkg.com/@mediapipe/tasks-vision@0.10.14']) {
    try {
      const vision = await import(base + '/vision_bundle.mjs');
      const fileset = await vision.FilesetResolver.forVisionTasks(base + '/wasm');
      const opcoes = delegate => ({
        baseOptions: { modelAssetPath: 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task', delegate },
        runningMode: 'VIDEO', numHands: 2,
        minHandDetectionConfidence: 0.35, minHandPresenceConfidence: 0.35, minTrackingConfidence: 0.35,
      });
      try { landmarker = await vision.HandLandmarker.createFromOptions(fileset, opcoes('GPU')); }
      catch (e) { landmarker = await vision.HandLandmarker.createFromOptions(fileset, opcoes('CPU')); }
      return;
    } catch (e) { /* próximo CDN */ }
  }
  erroEl.hidden = false;
  erroEl.textContent = 'Não consegui carregar a IA das mãos. Confere a internet e toca na tela.';
}
let ultimoDetect = 0, ultimoTempoVideo = -1;
function loop(agora) {
  requestAnimationFrame(loop);
  if (DEMO) maos = maosDemo(agora);
  else if (landmarker && video.readyState >= 2 && agora - ultimoDetect > 30 && video.currentTime !== ultimoTempoVideo) {
    ultimoDetect = agora; ultimoTempoVideo = video.currentTime;
    try {
      const r = landmarker.detectForVideo(video, agora);
      if (r.landmarks && r.landmarks.length) {
        maos = casarMaos(r.landmarks.map(raw => ({ raw, pulso: praTela(raw[0]) })));
        maosVistas = agora;
      } else if (agora - maosVistas > 220) maos = [];
    } catch (e) { /* frame perdido */ }
  }
  processar(agora);
}
requestAnimationFrame(loop);
addEventListener('pointerdown', () => { garantirAudio(); if (!DEMO) abrirCamera(); });
if (!DEMO) abrirCamera();
