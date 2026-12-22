// Servidor: junta a la gente en salas y reparte la pantalla del presentador.
// El presentador sube UN solo video ya codificado y el servidor le manda una copia
// a cada espectador (sin recodificar), así 20 personas cuestan lo mismo que 1 al presentador.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const canal = require('./canal');
const pase = require('./pase');
const hub = require('./hub');

const PORT = process.env.PORT || 3077;
const PUBLIC = path.join(__dirname, 'public');
const VERSION = Date.now().toString(36);
const TIPOS = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

// Cada espectador confirma cada cuadro que le llega. Si uno lleva más de esto sin confirmarse
// (su internet no da abasto), se le saltan cuadros hasta que se ponga al día y se retoma con
// un cuadro completo: así nadie acumula segundos de retraso, esté donde esté el atasco
// (en el servidor, en Cloudflare o en su wifi).
const ATRASO_MAX = 1000;
// Red de seguridad (y regla para clientes viejos que no confirman): bytes en cola sin salir.
const COLA_MAX = 1_000_000;
const COLA_TOPE = 4_000_000; // ni con la salida congestionada se le acumula más que esto a nadie
// Lo transmitido desde el último cuadro completo se guarda para que quien entra vea al instante.
// Si pesa más que esto, mejor pedir un cuadro completo nuevo que mandarle todo de golpe.
const PONER_AL_DIA_MAX = 1_000_000;
const GUARDAR_MAX = 8_000_000;
// ms mínimos entre pedidos de cuadro completo al presentador (le llegan a todos: que nadie inunde la sala)
const PEDIR_CLAVE_CADA = 3000;
const AVISAR_CONGESTION_CADA = 2000;
// Tope de lo que el servidor manda en total (todas las copias juntas). Saturar la salida no da más
// calidad: llena la cola del módem y TODO lo que usa esa línea se atrasa segundos. Con este tope,
// al presentador se le pide como mucho SALIDA_MAX_MBPS ÷ espectadores (y nunca más de 4 Mbps).
const SALIDA_MAX_BPS = (Number(process.env.SALIDA_MAX_MBPS) || 20) * 1e6;
// Chat: los últimos mensajes de cada sala se guardan (en memoria) para quien entra tarde.
const CHAT_GUARDAR = 200;
const CHAT_LARGO = 1000;
const CHAT_RAFAGA = 8; // mensajes por persona cada 5 s, para que nadie inunde la sala

// Pone `?v=<versión>` a los .js/.css que el HTML carga con rutas absolutas ("/app.js").
function versionarHtml(html, version) {
  return html.replace(/\/(app\.js|estilos\.css|pase-cliente\.js|gota\.js)"/g, `/$1?v=${version}"`);
}

// Sin configurar es null: el lobby no ofrece el hub y todo lo demás funciona igual.
const configHub = hub.leerConfig();
const conHub = (html) => (configHub ? html.replace('id="con-hub" hidden', 'id="con-hub"') : html);

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (hub.atender(configHub, req, url, res)) return;
  let archivo = path.normalize(path.join(PUBLIC, url.pathname === '/' ? 'index.html' : url.pathname));
  if (!archivo.startsWith(PUBLIC) || !fs.existsSync(archivo) || fs.statSync(archivo).isDirectory()) {
    archivo = path.join(PUBLIC, 'index.html');
  }
  if (archivo.endsWith('index.html')) {
    // Cloudflare guarda .js/.css por horas: cada despliegue les pone una versión nueva en la URL.
    res.writeHead(200, { 'Content-Type': TIPOS['.html'], 'Cache-Control': 'no-cache' });
    return res.end(conHub(versionarHtml(fs.readFileSync(archivo, 'utf8'), VERSION)));
  }
  res.writeHead(200, { 'Content-Type': TIPOS[path.extname(archivo)] || 'application/octet-stream' });
  fs.createReadStream(archivo).pipe(res);
});

// Pase de llamada: las salas "teco-*" son de las clases de T-Eco y solo se entra con un pase firmado
// (lo emite el panel con TECO_CALL_SECRETO). El nombre y la sala salen del pase, no de lo que mande
// el cliente. Las demás salas siguen abiertas. Respuesta al cliente cuando no entra:
//   { type: 'error', codigo: 'pase-requerido' | 'pase-invalido' }
const PREFIJO_CLASE = 'teco-';
// Un campo de un mensaje solo vale si es texto: String() de un objeto raro ({"toString":1}) lanza.
const texto = (x) => (typeof x === 'string' ? x : '');
// Devuelve { sala, nombre } o { error: <codigo> }.
function quienEntra(msg) {
  if (msg.pase != null) {
    const r = pase.verificar(msg.pase, { secreto: process.env.TECO_CALL_SECRETO });
    if (!r.ok) {
      console.warn('pase rechazado:', r.motivo);
      return { error: 'pase-invalido' };
    }
    return { sala: String(r.pase.sala).slice(0, 64).toLowerCase(), nombre: String(r.pase.nombre).slice(0, 40) };
  }
  const sala = texto(msg.room).slice(0, 64).toLowerCase();
  if (sala.startsWith(PREFIJO_CLASE)) return { error: 'pase-requerido' };
  return { sala, nombre: (texto(msg.name) || 'Invitado').slice(0, 40) };
}

// salas: nombre -> sala
// sala:   { gente: Map(id -> persona), presentador, config, guardado: Buffer[], guardadoBytes, ultimoPedido, ultimoAviso, chat: mensaje[] }
// persona: { ws, nombre, esperaClave, usaAck, cola: [{ t, en }] (enviados sin confirmar) }
const salas = new Map();

function enviarWs(ws, msg) {
  if (ws && ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}
// A una persona: por su canal de la red local si lo tiene abierto (así todo lo suyo llega en orden
// por el mismo camino), si no por el WebSocket.
function enviar(p, msg) {
  if (!p) return;
  if (p.dc) { try { p.dc.sendMessage(JSON.stringify(msg)); return; } catch {} }
  enviarWs(p.ws, msg);
}
function mandarCuadro(p, buf) {
  if (p.dc) { try { canal.mandarCuadro(p.dc, buf); return; } catch {} }
  p.ws.send(buf);
}
// Bytes que tiene en cola sin salir, por el camino que esté usando.
function cola(p) {
  if (p.dc) { try { return p.dc.bufferedAmount(); } catch {} }
  return p.ws.bufferedAmount;
}
function aTodos(sala, msg, excepto) {
  for (const [id, p] of sala.gente) if (id !== excepto) enviar(p, msg);
}

function pedirClave(sala) {
  const ahora = Date.now();
  if (!sala.presentador || ahora - sala.ultimoPedido < PEDIR_CLAVE_CADA) return;
  sala.ultimoPedido = ahora;
  enviar(sala.gente.get(sala.presentador), { type: 'keyframe' });
}

// Le dice al presentador cuánto puede mandar como máximo según cuántos están mirando.
function avisarLimite(sala) {
  if (!sala.presentador) return;
  const espectadores = Math.max(1, sala.gente.size - 1);
  enviar(sala.gente.get(sala.presentador), { type: 'limite', bps: Math.round(SALIDA_MAX_BPS / espectadores) });
}

function olvidarVideo(sala) {
  sala.config = null;
  sala.guardado = [];
  sala.guardadoBytes = 0;
  sala.ultimaMarca = -Infinity;
  sala.necesitaClave = true;
  for (const p of sala.gente.values()) { p.esperaClave = true; p.cola = []; }
}

// Atrasado: lleva más de ATRASO_MAX sin confirmar un cuadro (o tiene mucho en cola sin salir).
function atrasado(p, ahora) {
  if (cola(p) > COLA_MAX) return true;
  return p.usaAck && p.cola.length > 0 && ahora - p.cola[0].en > ATRASO_MAX;
}
function alDia(p) {
  return p.usaAck ? p.cola.length === 0 && cola(p) < COLA_MAX / 2 : cola(p) < COLA_MAX / 2;
}

// Pone al día a quien acaba de entrar: formato del video + lo último desde el último cuadro completo.
function ponerAlDia(sala, p) {
  if (!sala.config) return;
  enviar(p, { type: 'video-config', config: sala.config });
  if (sala.guardado.length && sala.guardadoBytes <= PONER_AL_DIA_MAX) {
    for (const b of sala.guardado) mandarCuadro(p, b);
    p.esperaClave = false;
  } else {
    p.esperaClave = true;
    pedirClave(sala);
  }
}

// Se puso al día después de un atasco: le reenvío SOLO A ÉL lo último desde el último cuadro
// completo (barato para la sala). Si eso pesa mucho, pido un cuadro completo nuevo (le llega a todos).
function reanudar(sala, p) {
  if (sala.guardado.length && sala.guardadoBytes <= PONER_AL_DIA_MAX) {
    const ahora = Date.now();
    for (const b of sala.guardado) {
      mandarCuadro(p, b);
      if (p.usaAck) p.cola.push({ t: b.readDoubleBE(9), en: ahora });
    }
    p.esperaClave = false;
  } else {
    pedirClave(sala);
  }
}

// Un cuadro del presentador. Cabecera: byte 0 = 1 si es cuadro completo (clave);
// bytes 9–16 = hora de envío del presentador, que sirve de identificador del cuadro.
function repartir(sala, de, buf) {
  const clave = (buf[0] & 1) === 1;
  const t = buf.readDoubleBE(9);
  // Al pasar del WebSocket al canal local pueden llegar cuadros viejos tarde: se descartan
  // (bytes 1–8 = marca de tiempo del cuadro, siempre creciente) y se arranca de un cuadro completo.
  const marca = buf.readDoubleBE(1);
  if (marca <= sala.ultimaMarca || (sala.necesitaClave && !clave)) return;
  sala.ultimaMarca = marca;
  sala.necesitaClave = false;
  // Le confirmo al presentador que llegó (así mide si su subida da abasto).
  enviar(sala.gente.get(de), { type: 'ack-sub', t });
  if (clave) {
    sala.guardado = [buf];
    sala.guardadoBytes = buf.length;
  } else if (sala.guardado.length && sala.guardadoBytes + buf.length <= GUARDAR_MAX) {
    sala.guardado.push(buf);
    sala.guardadoBytes += buf.length;
  } else {
    sala.guardado = [];
    sala.guardadoBytes = 0;
  }

  const ahora = Date.now();
  // ¿Cuántos van atrasados ahora mismo? Si son muchos a la vez, el cuello de botella es la salida
  // del servidor (compartida por todos), no el internet de cada uno: saltarles cuadros y reenviarles
  // lo último sería otra ráfaga sobre la misma línea. Entonces les sigo mandando (la cola se vacía
  // sola) y le pido al presentador que baje la calidad.
  let espectadores = 0;
  let atrasados = 0;
  for (const [id, p] of sala.gente) {
    if (id === de) continue;
    espectadores++;
    if (!p.esperaClave && atrasado(p, ahora)) atrasados++;
  }
  if (atrasados >= Math.max(2, Math.ceil(espectadores * 0.25))) {
    sala.congestionHasta = ahora + 3000;
    if (ahora - sala.ultimoAviso > AVISAR_CONGESTION_CADA) {
      sala.ultimoAviso = ahora;
      enviar(sala.gente.get(de), { type: 'congestion' });
    }
  }
  const congestion = ahora < sala.congestionHasta;

  for (const [id, p] of sala.gente) {
    if (id === de) continue;
    if (p.esperaClave) {
      if (!alDia(p)) continue; // todavía le está llegando lo anterior
      if (!clave) {
        // Ya se puso al día: le reenvío solo a él lo último (incluye este cuadro), salvo congestión.
        if (!congestion) reanudar(sala, p);
        continue;
      }
    } else if ((!congestion && atrasado(p, ahora)) || cola(p) > COLA_TOPE) {
      // Se atrasa él solo (su internet no da abasto): le salto cuadros sin frenar a los demás.
      p.esperaClave = true;
      if (!p.usaAck) pedirClave(sala);
      continue;
    }
    mandarCuadro(p, buf);
    p.esperaClave = false;
    if (p.usaAck) {
      p.cola.push({ t, en: ahora });
      if (p.cola.length > 900) p.cola.shift();
    }
  }
}

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 16 * 1024 * 1024 });

wss.on('connection', (ws) => {
  const id = crypto.randomUUID().slice(0, 8);
  let sala = null;
  let nombreSala = null;
  let yo = null;

  ws.isAlive = true;
  ws.on('pong', () => (ws.isAlive = true));

  let rtc = null;
  // Pasa a usar el canal local (o vuelve al WebSocket si se cierra). Lo que iba en camino por el
  // otro lado no se confirmará: se olvida y, si hay pantalla, se le reenvía lo último por el nuevo.
  const cambiarCamino = (dc) => {
    if (!yo) return;
    yo.dc = dc;
    yo.cola = [];
    if (sala?.presentador && sala.presentador !== id) {
      yo.esperaClave = true;
      if (sala.config) enviar(yo, { type: 'video-config', config: sala.config });
    }
    enviar(yo, { type: 'camino', local: !!dc });
  };

  const procesar = (raw, esBinario) => {
    if (esBinario) {
      if (sala && sala.presentador === id && raw.length > 17) repartir(sala, id, raw);
      return;
    }
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    // JSON válido no es lo mismo que mensaje válido: null, números, textos y listas se ignoran
    // (con `null`, msg.type lanzaba y se llevaba el proceso entero, o sea todas las salas).
    if (msg === null || typeof msg !== 'object' || Array.isArray(msg)) return;

    if (msg.type === 'join' && !sala) {
      const entrada = quienEntra(msg);
      if (entrada.error) {
        // No se entra; la conexión sigue abierta para que el cliente muestre el motivo y pueda reintentar.
        enviarWs(ws, { type: 'error', codigo: entrada.error });
        return;
      }
      const nombre = entrada.nombre;
      nombreSala = entrada.sala;
      if (!nombreSala) return;
      if (!salas.has(nombreSala)) {
        salas.set(nombreSala, { gente: new Map(), presentador: null, config: null, guardado: [], guardadoBytes: 0, ultimoPedido: 0, ultimoAviso: 0, congestionHasta: 0, ultimaMarca: -Infinity, necesitaClave: true, chat: [] });
      }
      sala = salas.get(nombreSala);
      enviarWs(ws, {
        type: 'welcome', id, rtc: canal.disponible(), name: nombre, room: nombreSala,
        peers: [...sala.gente].map(([pid, p]) => ({ id: pid, name: p.nombre })),
        presenter: sala.presentador,
        chat: sala.chat,
      });
      yo = { ws, nombre, esperaClave: true, usaAck: false, cola: [], dc: null, chatVeces: [] };
      sala.gente.set(id, yo);
      aTodos(sala, { type: 'peer-joined', id, name: nombre }, id);
      if (sala.presentador) { ponerAlDia(sala, yo); avisarLimite(sala); }
      return;
    }
    if (!sala) return;

    switch (msg.type) {
      case 'start-present':
        // Si otro estaba presentando, se le quita el turno.
        sala.presentador = id;
        olvidarVideo(sala);
        aTodos(sala, { type: 'presenter', id });
        avisarLimite(sala);
        break;
      case 'stop-present':
        if (sala.presentador === id) {
          sala.presentador = null;
          olvidarVideo(sala);
          aTodos(sala, { type: 'presenter', id: null });
        }
        break;
      case 'video-config':
        // Formato nuevo (o tamaño nuevo): todos esperan el próximo cuadro completo.
        if (sala.presentador !== id || !msg.config) break;
        olvidarVideo(sala);
        sala.config = msg.config;
        aTodos(sala, { type: 'video-config', config: msg.config }, id);
        break;
      case 'ack': {
        // El espectador confirma que le llegó el cuadro t (y todos los anteriores).
        const t = msg.t;
        if (typeof t !== 'number' || !Number.isFinite(t)) break;
        yo.usaAck = true;
        let i = 0;
        while (i < yo.cola.length && yo.cola[i].t <= t) i++;
        if (i) yo.cola.splice(0, i);
        break;
      }
      case 'chat': {
        const mensaje = texto(msg.text).trim().slice(0, CHAT_LARGO);
        if (!mensaje) break;
        const ahora = Date.now();
        yo.chatVeces = yo.chatVeces.filter((t) => ahora - t < 5000);
        if (yo.chatVeces.length >= CHAT_RAFAGA) { enviar(yo, { type: 'chat-lento' }); break; }
        yo.chatVeces.push(ahora);
        const m = { type: 'chat', id, name: yo.nombre, text: mensaje, t: ahora };
        sala.chat.push(m);
        if (sala.chat.length > CHAT_GUARDAR) sala.chat.shift();
        aTodos(sala, m);
        break;
      }
      case 'need-key':
        yo.esperaClave = true;
        pedirClave(sala);
        break;
      case 'rtc-offer':
        if (!canal.disponible() || typeof msg.sdp !== 'string') break;
        rtc?.cerrar();
        try {
          const este = canal.abrir(msg.sdp, (m) => enviarWs(ws, m), {
            alAbrir: (dc) => { if (rtc === este) cambiarCamino(dc); },
            alMensaje: (datos, bin) => alMensaje(datos, bin),
            alCerrar: () => { if (rtc === este) { rtc = null; if (yo?.dc) cambiarCamino(null); } },
          });
          rtc = este;
        } catch (e) { console.warn('canal local:', e.message); }
        break;
      case 'rtc-cand':
        if (typeof msg.candidate === 'string') rtc?.candidato(msg.candidate, msg.mid);
        break;
    }
  };
  // Red de seguridad: lo que mande un cliente nunca debe tumbar el proceso (y con él todas las salas).
  // Un mensaje que lance se descarta y se anota el motivo, sin su contenido.
  const alMensaje = (raw, esBinario) => {
    try { procesar(raw, esBinario); } catch (e) { console.warn('mensaje descartado:', e.message); }
  };
  ws.on('message', alMensaje);
  // Un frame roto o demasiado grande emite 'error'; sin oyente tumba el proceso. Se cierra solo.
  ws.on('error', (e) => console.warn('conexión descartada:', e.message));

  ws.on('close', () => {
    rtc?.cerrar();
    if (!sala) return;
    sala.gente.delete(id);
    aTodos(sala, { type: 'peer-left', id });
    avisarLimite(sala);
    if (sala.presentador === id) {
      sala.presentador = null;
      olvidarVideo(sala);
      aTodos(sala, { type: 'presenter', id: null });
    }
    if (sala.gente.size === 0) salas.delete(nombreSala);
  });
});

// Limpia conexiones muertas (laptops que se duermen, wifi que se cae).
const limpieza = setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 25000);
limpieza.unref(); // no mantiene vivo el proceso: lo mantiene el servidor mientras escucha

// Arranca el servidor (puerto 0 = uno libre, útil en las pruebas). Devuelve el puerto real.
function iniciar(puerto = PORT) {
  return new Promise((resolver, rechazar) => {
    // El WebSocketServer repite los errores del servidor HTTP: sin oyente aquí, un puerto ocupado
    // salía como excepción sin capturar en vez de rechazar la promesa.
    const alFallar = (e) => { server.off('error', alFallar); wss.off('error', alFallar); rechazar(e); };
    server.once('error', alFallar);
    wss.once('error', alFallar);
    server.listen(puerto, () => {
      server.off('error', alFallar); wss.off('error', alFallar);
      resolver(server.address().port);
    });
  });
}
// Cierra todo, conexiones abiertas incluidas.
function detener() {
  for (const ws of wss.clients) ws.terminate();
  wss.close();
  return new Promise((resolver) => {
    server.close(() => resolver());
    server.closeAllConnections(); // si no, una conexión atascada deja el cierre esperando indefinidamente
  });
}

if (require.main === module) server.listen(PORT, () => console.log(`Listo en http://localhost:${PORT}`));
module.exports = { iniciar, detener, versionarHtml };
