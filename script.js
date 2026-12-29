// Cordas no Ar — hand tracking estilo "playing strings in mid air".
// Só a pessoa e a câmera: sem menu. Pinch nas duas mãos segura a corda,
// puxar/soltar/cruzar dedilha nota de verdade (Karplus-Strong, sem samples).
const video = document.getElementById('camera');
const canvas = document.getElementById('tela');
const ctx = canvas.getContext('2d', { alpha: true });
const hintEl = document.getElementById('hint');
const dadosEl = document.getElementById('dados');
const erroEl = document.getElementById('erro');
const params = new URLSearchParams(location.search);
const DEMO = params.has('demo');
const demoT0 = parseFloat(params.get('t') || '0') || 0;

const CONEXOES = [[0,1],[1,2],[2,3],[3,4],[0,5],[5,6],[6,7],[7,8],[5,9],[9,10],[10,11],[11,12],[9,13],[13,14],[14,15],[15,16],[13,17],[17,18],[18,19],[19,20],[0,17]];
// Cordas entre pontas correspondentes (cama-de-gato do reel) + corda principal do pinch.
const DEDOS = [8, 12, 16, 20]; // indicador, médio, anelar, mindinho
let W = 0, H = 0, DPR = 1;
function redimensionar() {
  DPR = Math.min(devicePixelRatio || 1, 1.75); // teto pra não pesar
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
    // eco leve pra dar espaço, barato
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
  const sr = audio.sampleRate, dur = 2.2, n = Math.floor(sr * dur);
  const buf = audio.createBuffer(1, n, sr), d = buf.getChannelData(0);
  const N = Math.max(2, Math.round(sr / freq));
  for (let i = 0; i < N; i++) d[i] = Math.random() * 2 - 1; // ruído inicial = dedilhada
  const amort = freq > 600 ? 0.994 : 0.996;
  for (let i = N; i < n; i++) d[i] = amort * 0.5 * (d[i - N] + d[i - N + 1 >= n ? i - N : i - N + 1]);
  if (cacheNotas.size > 40) cacheNotas.clear();
  cacheNotas.set(chave, buf);
  return buf;
}
function tocar(freq, forca) {
  if (!audio || audio.state !== 'running' || pausado) return;
  const src = audio.createBufferSource(); src.buffer = bufferCorda(freq);
  const g = audio.createGain(); g.gain.value = Math.min(1, 0.25 + forca * 0.9);
  src.connect(g); g.connect(master); src.start();
}
// Escala pentatônica maior (sempre soa bem), corda curta = nota aguda.
const ESCALA = [0, 2, 4, 7, 9];
const NOMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
function notaDoComprimento(compPx, notaAnterior) {
  // comprimento relativo à tela -> grau da escala, com hysteresis
  const rel = Math.max(0.08, Math.min(1.1, compPx / Math.max(W, H)));
  const grauFloat = (1 - (rel - 0.08) / 1.02) * 12; // 0..12
  let grau = Math.round(grauFloat);
  if (notaAnterior != null && Math.abs(grauFloat - notaAnterior) < 0.65) grau = notaAnterior;
  grau = Math.max(0, Math.min(12, grau));
  const semi = ESCALA[grau % 5] + 12 * Math.floor(grau / 5);
  const midi = 50 + semi; // D3 pra cima, timbre de violão
  return { grau, midi, freq: 440 * Math.pow(2, (midi - 69) / 12), nome: NOMES[midi % 12] + (Math.floor(midi / 12) - 1) };
}

// ---------- Estado ----------
let landmarker = null, stream = null, cameraOk = false, tentando = false;
let maos = [];            // [{pts:[{x,y}...] suavizados em px, pinch, pinchPt, aberta, punho}]
let maosVistas = 0;       // timestamp da última detecção com mãos
let pausado = false, gestoPausaDesde = 0, gestoPausaArmado = true;
let ultimaNota = null, ultimoToque = 0;
// cordas: {id, a:{x,y}, b:{x,y}, vibra:0..1, fase, compAnt, nota, ultimoPluck, lados:Map}
const cordas = new Map();
function corda(id) {
  if (!cordas.has(id)) cordas.set(id, { id, vibra: 0, fase: Math.random() * 6, compAnt: 0, nota: null, ultimoPluck: 0, lados: new Map() });
  return cordas.get(id);
}

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
// vídeo cover + espelhado: normalizado -> px da tela
function praTela(p) {
  const vw = video.videoWidth || 1280, vh = video.videoHeight || 720;
  const escala = Math.max(W / vw, H / vh);
  const dw = vw * escala, dh = vh * escala;
  return { x: W - ((W - dw) / 2 + p.x * dw), y: (H - dh) / 2 + p.y * dh };
}
function analisarMao(landmarks, anterior) {
  const pts = landmarks.map(praTela);
  // suavização adaptativa: parado sem tremor, rápido acompanha
  if (anterior) for (let i = 0; i < 21; i++) {
    const d = dist(pts[i], anterior.pts[i]);
    const a = Math.min(0.92, 0.35 + d / 90);
    pts[i] = { x: anterior.pts[i].x + (pts[i].x - anterior.pts[i].x) * a, y: anterior.pts[i].y + (pts[i].y - anterior.pts[i].y) * a };
  }
  const tamanho = Math.max(30, dist(pts[0], pts[9])); // pulso -> base do médio
  const pinchDist = dist(pts[4], pts[8]) / tamanho;
  const pinchAnt = anterior ? anterior.pinch : false;
  const pinch = pinchAnt ? pinchDist < 0.55 : pinchDist < 0.38; // hysteresis
  const dedosEstendidos = [8, 12, 16, 20].filter(i => dist(pts[i], pts[0]) > tamanho * 1.55).length;
  return {
    pts, tamanho, pinch, pinchDist,
    pinchPt: { x: (pts[4].x + pts[8].x) / 2, y: (pts[4].y + pts[8].y) / 2 },
    aberta: dedosEstendidos >= 4, punho: dedosEstendidos === 0,
    pulso: pts[0],
  };
}
function casarMaos(novas) {
  // mantém identidade pela proximidade do pulso (esqueleto não pisca/troca)
  const usadas = new Set();
  return novas.map(n => {
    let melhor = null, bd = 1e9;
    maos.forEach((m, i) => { if (!usadas.has(i)) { const d = dist(n.pulso, m.pulso); if (d < bd) { bd = d; melhor = i; } } });
    if (melhor != null && bd < Math.max(W, H) * 0.45) { usadas.add(melhor); return analisarMao(n.raw, maos[melhor]); }
    return analisarMao(n.raw, null);
  });
}

// ---------- Pluck ----------
function dedilhar(c, forca, agora) {
  if (agora - c.ultimoPluck < 140) return;
  c.ultimoPluck = agora;
  c.vibra = Math.min(1, 0.45 + forca);
  const nota = notaDoComprimento(c.compAnt, c.nota ? c.nota.grau : null);
  c.nota = nota; ultimaNota = nota; ultimoToque = agora;
  tocar(nota.freq, forca);
  esconderHint();
}
function ladoDoPonto(p, a, b) { return Math.sign((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)); }
function pertoDoSegmento(p, a, b) {
  const vx = b.x - a.x, vy = b.y - a.y, L2 = vx * vx + vy * vy || 1;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / L2));
  return dist(p, { x: a.x + vx * t, y: a.y + vy * t });
}

// ---------- Desenho ----------
function desenharCorda(c, a, b, agora, principal) {
  const comp = dist(a, b);
  const vib = c.vibra * Math.sin(agora / 28 + c.fase) * Math.min(26, comp * 0.06);
  const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
  const nx = -(b.y - a.y) / (comp || 1), ny = (b.x - a.x) / (comp || 1);
  const cx = mx + nx * vib, cy = my + ny * vib;
  ctx.lineCap = 'round';
  // brilho externo + núcleo branco (corda de luz do reel)
  ctx.strokeStyle = principal ? 'rgba(80,200,255,0.35)' : 'rgba(255,210,90,0.30)';
  ctx.lineWidth = principal ? 9 : 6;
  ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.quadraticCurveTo(cx, cy, b.x, b.y); ctx.stroke();
  ctx.strokeStyle = c.vibra > 0.25 ? '#ffffff' : (principal ? '#bfe9ff' : '#ffe9b0');
  ctx.lineWidth = principal ? 3 : 2;
  ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.quadraticCurveTo(cx, cy, b.x, b.y); ctx.stroke();
  // nós nas pontas
  for (const p of [a, b]) {
    ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(p.x, p.y, principal ? 5 : 3.5, 0, 7); ctx.fill();
  }
  c.vibra *= 0.94;
}
function desenharEsqueleto(mao) {
  ctx.strokeStyle = 'rgba(255,45,45,0.9)'; ctx.lineWidth = 2.5; ctx.lineCap = 'round';
  ctx.beginPath();
  for (const [i, j] of CONEXOES) { ctx.moveTo(mao.pts[i].x, mao.pts[i].y); ctx.lineTo(mao.pts[j].x, mao.pts[j].y); }
  ctx.stroke();
  ctx.fillStyle = '#2bff5e';
  for (let i = 0; i < 21; i++) { ctx.beginPath(); ctx.arc(mao.pts[i].x, mao.pts[i].y, i === 4 || i === 8 ? 5 : 3.5, 0, 7); ctx.fill(); }
  if (mao.pinch) { // anel no pinch
    ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(mao.pinchPt.x, mao.pinchPt.y, 13, 0, 7); ctx.stroke();
  }
}

// ---------- Lógica por frame ----------
let pinchAnt = [false, false];
function processar(agora) {
  ctx.clearRect(0, 0, W, H);
  if (DEMO) desenharFundoDemo(agora);
  if (pausado) {
    ctx.fillStyle = 'rgba(0,0,0,0.35)'; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#fff'; ctx.font = '700 34px system-ui'; ctx.textAlign = 'center';
    ctx.fillText('⏸ pausado', W / 2, H / 2);
    ctx.font = '16px system-ui'; ctx.fillText('mão aberta + punho pra voltar a tocar', W / 2, H / 2 + 34);
  }
  const ativas = [];
  if (maos.length === 2) {
    const [m1, m2] = maos;
    // cordas entre pontas correspondentes
    DEDOS.forEach((dedo, k) => {
      const c = corda('dedo' + k), a = m1.pts[dedo], b = m2.pts[dedo];
      ativas.push({ c, a, b, principal: false });
    });
    // corda principal: pinch nas duas mãos
    if (m1.pinch && m2.pinch) ativas.push({ c: corda('principal'), a: m1.pinchPt, b: m2.pinchPt, principal: true });
    // soltou o pinch carregado = dedilhada forte
    const cp = corda('principal');
    if ((pinchAnt[0] && !m1.pinch || pinchAnt[1] && !m2.pinch) && cp.compAnt > 60 && agora - cp.ultimoPluck > 200) {
      dedilhar(cp, 0.95, agora);
    }
    pinchAnt = [m1.pinch, m2.pinch];
    // gesto pausa: uma aberta + outra punho, segurar 600ms
    const gesto = (m1.aberta && m2.punho) || (m2.aberta && m1.punho);
    if (gesto && gestoPausaArmado) {
      if (!gestoPausaDesde) gestoPausaDesde = agora;
      if (agora - gestoPausaDesde > 600) { pausado = !pausado; gestoPausaArmado = false; gestoPausaDesde = 0; }
    } else { gestoPausaDesde = 0; if (!gesto) gestoPausaArmado = true; }
  } else pinchAnt = [false, false];

  for (const { c, a, b, principal } of ativas) {
    const comp = dist(a, b);
    // puxão rápido (comprimento muda de repente) dedilha
    if (c.compAnt && Math.abs(comp - c.compAnt) > Math.max(26, comp * 0.16)) {
      dedilhar(c, Math.min(1, Math.abs(comp - c.compAnt) / 120), agora);
    }
    // dedo cruzando a corda dedilha (como passar o dedo na corda)
    maos.forEach((mao, mi) => DEDOS.forEach(dedo => {
      const p = mao.pts[dedo];
      if (dist(p, a) < 26 || dist(p, b) < 26) return; // é a própria ponta
      const chave = mi + '-' + dedo, lado = ladoDoPonto(p, a, b);
      const antes = c.lados.get(chave);
      if (antes && lado && antes !== lado && pertoDoSegmento(p, a, b) < 30) dedilhar(c, 0.75, agora);
      if (lado) c.lados.set(chave, lado);
    }));
    c.compAnt = comp;
    if (!pausado) desenharCorda(c, a, b, agora, principal);
  }
  if (!pausado) maos.forEach(desenharEsqueleto);
  // painelzinho de dados (canto inferior, como no reel)
  const notaTxt = ultimaNota ? `${ultimaNota.nome}  ${ultimaNota.freq.toFixed(1)} Hz` : '—';
  dadosEl.textContent = `♪ ${notaTxt}\nmãos: ${maos.length}${pausado ? '  ⏸' : ''}${audio && audio.state === 'running' ? '' : '\n🔇 toque na tela p/ som'}`;
}
let hintEscondido = false;
function esconderHint() { if (!hintEscondido) { hintEscondido = true; hintEl.classList.add('some'); } }
setTimeout(esconderHint, 9000);

// ---------- Demo sem câmera (mãos simuladas) ----------
function maoSimulada(cx, cy, escala, pinch, t, espelho) {
  const base = [[0,1.5],[-0.55,1.05],[-0.85,0.7],[-1.0,0.35],[-1.05,0.05],[-0.42,0.35],[-0.45,-0.25],[-0.46,-0.7],[-0.46,-1.05],[-0.14,0.3],[-0.14,-0.42],[-0.14,-0.92],[-0.14,-1.28],[0.14,0.32],[0.15,-0.34],[0.15,-0.8],[0.15,-1.12],[0.4,0.42],[0.44,-0.12],[0.46,-0.5],[0.47,-0.8]];
  const pts = base.map(([x, y]) => ({ x: cx + x * escala * espelho, y: cy + y * escala }));
  if (pinch) { const alvo = { x: cx - 0.75 * escala * espelho, y: cy - 0.55 * escala }; pts[4] = { ...alvo }; pts[8] = { x: alvo.x + 4, y: alvo.y + 3 }; }
  return { pts, tamanho: escala * 1.2, pinch, pinchDist: pinch ? 0.1 : 0.9,
    pinchPt: { x: (pts[4].x + pts[8].x) / 2, y: (pts[4].y + pts[8].y) / 2 },
    aberta: !pinch, punho: false, pulso: pts[0] };
}
function desenharFundoDemo(agora) {
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, '#1a2436'); g.addColorStop(1, '#0b0f18');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = 'rgba(255,255,255,0.55)'; ctx.font = '600 15px system-ui'; ctx.textAlign = 'center';
  ctx.fillText('modo demo — mãos simuladas', W / 2, 34);
}
function maosDemo(agora) {
  const t = agora / 1000 + demoT0;
  const pinch = Math.sin(t * 0.9) > -0.25;
  const abre = 0.24 + 0.13 * Math.sin(t * 0.9 + 1.2);
  const esc = Math.min(W, H) * 0.17;
  return [
    maoSimulada(W * (0.5 - abre), H * (0.55 + 0.05 * Math.sin(t * 1.7)), esc, pinch, t, 1),
    maoSimulada(W * (0.5 + abre), H * (0.55 + 0.05 * Math.cos(t * 1.5)), esc, pinch, t, -1),
  ];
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
      : '📷 Toque na tela e permita a câmera pra tocar as cordas.')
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
        minHandDetectionConfidence: 0.4, minHandPresenceConfidence: 0.4, minTrackingConfidence: 0.4,
      });
      try { landmarker = await vision.HandLandmarker.createFromOptions(fileset, opcoes('GPU')); }
      catch (e) { landmarker = await vision.HandLandmarker.createFromOptions(fileset, opcoes('CPU')); }
      return;
    } catch (e) { /* tenta próximo CDN */ }
  }
  erroEl.hidden = false;
  erroEl.textContent = 'Não consegui carregar a IA das mãos. Confere a internet e toca na tela.';
}

// loop: detecta em ritmo controlado (~30/s), desenha todo frame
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
      } else if (agora - maosVistas > 220) maos = []; // tolerância anti-pisca
    } catch (e) { /* frame perdido, segue */ }
  }
  processar(agora);
}
requestAnimationFrame(loop);

// sem menu: tenta sozinho; qualquer toque destrava câmera/som
addEventListener('pointerdown', () => { garantirAudio(); if (!DEMO) abrirCamera(); });
if (!DEMO) abrirCamera();
else hintEl.textContent = '🤏 demo: pinch segura a corda · puxe e solte pra tocar · toque p/ som';
