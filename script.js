// Cordas no Ar v3 — UMA mão cria a linha: junta polegar+indicador e ESTICA.
// A linha acompanha o esticamento e FICA FIXA NO AR. Depois toca nela pra dedilhar.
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
    estado: anterior && anterior.estado ? anterior.estado : { fase: 'esperando' },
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
  if (dist(a, b) < Math.min(W, H) * 0.14) return false; // curta demais = foi sem querer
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
  mostrarHint('✨ linha fixa no ar! toca nela com o dedo pra dedilhar', 4200);
  const c = cordas[cordas.length - 1];
  ultimaNota = c.nota; tocar(c.nota.freq, 0.5); // confirma com um toque suave
  return true;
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
    maos.forEach((mao, mi) => { if (mao.estado && mao.estado.fase === 'esticando') return; PONTAS.forEach(dedo => {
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
    }); });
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
  if (mao.estado && mao.estado.fase !== 'esperando') {
    ctx.strokeStyle = 'rgba(255,255,255,0.95)'; ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.arc(mao.pinchPt.x, mao.pinchPt.y, 15, 0, 7); ctx.stroke();
    ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(mao.pinchPt.x, mao.pinchPt.y, 4, 0, 7); ctx.fill();
  }
}

// ---------- Lógica por frame ----------
function processar(agora) {
  ctx.clearRect(0, 0, W, H);
  if (DEMO) desenharFundoDemo();
  // criação com UMA mão: junta polegar+indicador, ESTICA, a linha nasce
  // entre as pontas acompanhando, e ao abrir bem/segurar ela FICA FIXA NO AR
  for (const mao of maos) {
    const est = mao.estado, d = mao.pinchDist;
    const polegar = mao.pts[4], indicador = mao.pts[8];
    const comp = dist(polegar, indicador);
    if (est.fase === 'esperando') {
      if (d < 0.52) { est.fase = 'fechado'; mostrarHint('🤏 isso! agora ESTICA o polegar pra longe do indicador', 3500); }
    } else if (est.fase === 'fechado') {
      if (d > 0.62) {
        est.fase = 'esticando';
        est.maxA = { ...polegar }; est.maxB = { ...indicador }; est.maxComp = comp;
        est.ultComp = comp; est.ultMeio = { x: (polegar.x + indicador.x) / 2, y: (polegar.y + indicador.y) / 2 };
        est.estavelDesde = agora;
        mostrarHint('esticando… abre bem e segura um instante pra fixar no ar', 3500);
      }
    } else if (est.fase === 'esticando') {
      if (comp > est.maxComp) { est.maxComp = comp; est.maxA = { ...polegar }; est.maxB = { ...indicador }; }
      const meio = { x: (polegar.x + indicador.x) / 2, y: (polegar.y + indicador.y) / 2 };
      if (Math.abs(comp - est.ultComp) > 4 || dist(meio, est.ultMeio) > 5) est.estavelDesde = agora;
      est.ultComp = comp; est.ultMeio = meio;
      // linha viva entre polegar e indicador, crescendo com o esticamento
      ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgba(80,200,255,0.45)'; ctx.lineWidth = 12;
      ctx.beginPath(); ctx.moveTo(polegar.x, polegar.y); ctx.lineTo(indicador.x, indicador.y); ctx.stroke();
      ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 3.5;
      ctx.beginPath(); ctx.moveTo(polegar.x, polegar.y); ctx.lineTo(indicador.x, indicador.y); ctx.stroke();
      const prog = Math.min(1, (agora - est.estavelDesde) / 550);
      if (comp > Math.min(W, H) * 0.18) { // anel enchendo = quase fixando
        ctx.strokeStyle = '#7CFC9A'; ctx.lineWidth = 4;
        ctx.beginPath(); ctx.arc(meio.x, meio.y, 20, -Math.PI / 2, -Math.PI / 2 + prog * Math.PI * 2); ctx.stroke();
      }
      const compMin = Math.min(W, H) * 0.18;
      if (comp > compMin && prog >= 1) {
        // abriu bem e segurou: fixa entre polegar e indicador
        if (criarCorda(polegar, indicador, agora)) est.fase = 'esperando';
        else est.estavelDesde = agora;
      } else if (d < 0.52) {
        // fechou de novo depois de esticar = soltou: fixa no maior esticamento
        if (est.maxComp > Math.min(W, H) * 0.16) criarCorda(est.maxA, est.maxB, agora);
        est.fase = 'fechado'; // já fica pronto pra esticar e criar outra
      } else if (est.maxComp > compMin && comp < est.maxComp * 0.5) {
        criarCorda(est.maxA, est.maxB, agora);
        est.fase = 'esperando';
      }
    }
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
mostrarHint('🤏 junta polegar + indicador de UMA mão e ESTICA pra criar a linha no ar', 9000);
apagarBtn.addEventListener('pointerdown', e => {
  e.stopPropagation();
  cordas.length = 0; apagarBtn.hidden = true;
  mostrarHint('linhas apagadas — junta e estica polegar + indicador pra criar outra', 4000);
});

// ---------- Demo sem câmera ----------
const estadosDemo = [{ fase: 'esperando' }, { fase: 'esperando' }];
function maoSimulada(idx, cx, cy, escala, espelho, polegarAlvo, indicadorAlvo) {
  const base = [[0,1.5],[-0.55,1.05],[-0.85,0.7],[-1.0,0.35],[-1.05,0.05],[-0.42,0.35],[-0.45,-0.25],[-0.46,-0.7],[-0.46,-1.05],[-0.14,0.3],[-0.14,-0.42],[-0.14,-0.92],[-0.14,-1.28],[0.14,0.32],[0.15,-0.34],[0.15,-0.8],[0.15,-1.12],[0.4,0.42],[0.44,-0.12],[0.46,-0.5],[0.47,-0.8]];
  const pts = base.map(([x, y]) => ({ x: cx + x * escala * espelho, y: cy + y * escala }));
  if (polegarAlvo) pts[4] = { ...polegarAlvo };
  if (indicadorAlvo) pts[8] = { ...indicadorAlvo };
  const tamanho = escala * 1.2;
  const pinchDist = dist(pts[4], pts[8]) / tamanho;
  return { pts, tamanho, pinch: pinchDist < 0.52, pinchDist, estado: estadosDemo[idx],
    pinchPt: { x: (pts[4].x + pts[8].x) / 2, y: (pts[4].y + pts[8].y) / 2 }, pulso: pts[0] };
}
function desenharFundoDemo() {
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, '#1a2436'); g.addColorStop(1, '#0b0f18');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = 'rgba(255,255,255,0.55)'; ctx.font = '600 15px system-ui'; ctx.textAlign = 'center';
  ctx.fillText('modo demo — uma mão esticando polegar + indicador', W / 2, 34);
}
const suave = (a, b, t) => a + (b - a) * Math.max(0, Math.min(1, t));
const mistura = (a, b, t) => ({ x: suave(a.x, b.x, t), y: suave(a.y, b.y, t) });
function maosDemo(agora) {
  const t = (agora / 1000 + demoT0) % 12, esc = Math.min(W, H) * 0.17;
  const junto1 = { x: W * 0.44, y: H * 0.42 };
  const pol1 = { x: W * 0.24, y: H * 0.52 }, ind1 = { x: W * 0.62, y: H * 0.33 };
  const junto2 = { x: W * 0.46, y: H * 0.74 };
  const pol2 = { x: W * 0.28, y: H * 0.82 }, ind2 = { x: W * 0.66, y: H * 0.65 };
  const criadora = (pol, ind) => maoSimulada(0, (pol.x + ind.x) / 2, Math.max(pol.y, ind.y) + esc * 0.55, esc, 1, pol, ind);
  const ociosa = () => maoSimulada(1, W * 0.85, H * 0.85, esc, -1, null, null);
  if (t < 0.9) return [criadora(junto1, { x: junto1.x + 6, y: junto1.y + 4 }), ociosa()]; // juntos
  if (t < 2.3) { // ESTICANDO com uma mão: linha nasce e cresce
    const k = (t - 0.9) / 1.4, e = k * k * (3 - 2 * k);
    return [criadora(mistura(junto1, pol1, e), mistura(junto1, ind1, e)), ociosa()];
  }
  if (t < 3.2) return [criadora(pol1, ind1), ociosa()]; // segura: fixa no ar
  if (t < 5.6) { // criadora sai aberta; outra mão toca a linha fixa
    const dedo = { x: W * (0.43 + 0.1 * Math.sin((t - 3.2) * 1.2)), y: H * 0.42 + Math.sin((t - 3.2) * 3.6) * H * 0.14 };
    return [maoSimulada(0, W * 0.14, H * 0.88, esc, 1, null, null),
            maoSimulada(1, dedo.x + esc * 0.45, dedo.y + esc * 1.05, esc, -1, null, dedo)];
  }
  if (t < 6.4) return [criadora(junto2, { x: junto2.x + 6, y: junto2.y + 4 }), ociosa()]; // juntos de novo
  if (t < 7.8) {
    const k = (t - 6.4) / 1.4, e = k * k * (3 - 2 * k);
    return [criadora(mistura(junto2, pol2, e), mistura(junto2, ind2, e)), ociosa()];
  }
  if (t < 8.7) return [criadora(pol2, ind2), ociosa()]; // fixa a 2ª
  const dedo = { x: W * 0.45, y: H * 0.58 + Math.sin((t - 8.7) * 3.4) * H * 0.2 };
  return [maoSimulada(0, W * 0.14, H * 0.9, esc, 1, null, null),
          maoSimulada(1, dedo.x + esc * 0.45, dedo.y + esc * 1.05, esc, -1, null, dedo)];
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
        const novas = casarMaos(r.landmarks.map(raw => ({ raw, pulso: praTela(raw[0]) })));
        for (const velha of maos) // mão criadora sumiu esticando = soltou: fixa a linha
          if (velha.estado.fase === 'esticando' && !novas.some(n => n.estado === velha.estado)
              && velha.estado.maxComp > Math.min(W, H) * 0.16)
            criarCorda(velha.estado.maxA, velha.estado.maxB, agora);
        maos = novas;
        maosVistas = agora;
      } else if (agora - maosVistas > 220) {
        for (const velha of maos)
          if (velha.estado.fase === 'esticando' && velha.estado.maxComp > Math.min(W, H) * 0.16)
            criarCorda(velha.estado.maxA, velha.estado.maxB, agora);
        maos = [];
      }
    } catch (e) { /* frame perdido */ }
  }
  processar(agora);
}
requestAnimationFrame(loop);
addEventListener('pointerdown', () => { garantirAudio(); if (!DEMO) abrirCamera(); });
if (!DEMO) abrirCamera();
