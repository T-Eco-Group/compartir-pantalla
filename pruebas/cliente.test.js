// Pruebas del cliente (public/): las ayudas puras del pase y el cableado de app.js con un DOM de mentira.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const PaseCliente = require('../public/pase-cliente.js');

const SECRETO = 's'.repeat(40);
const b64 = (x) => Buffer.from(typeof x === 'string' ? x : JSON.stringify(x), 'utf8').toString('base64url');
// Un pase como el que emite el panel (la firma aquí es de verdad, aunque el cliente no la mira).
function hacerPase(reclamaciones, secreto = SECRETO) {
  const cuerpo = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(reclamaciones)}`;
  return `${cuerpo}.${crypto.createHmac('sha256', secreto).update(cuerpo).digest('base64url')}`;
}
const reclamaciones = (extra = {}) => ({ nombre: 'Ana Pérez', sala: 'teco-python', sub: 'u-1', iat: 1_700_000_000, exp: 1_700_014_400, ...extra });

test('parámetros de la URL', async (t) => {
  await t.test('lee sala y pase', () => {
    assert.deepEqual(PaseCliente.leerParametros('?sala=teco-python&pase=aaa.bbb.ccc'), { sala: 'teco-python', pase: 'aaa.bbb.ccc', hubFallo: false });
  });
  await t.test('sin parámetros: sala vacía y sin pase', () => {
    assert.deepEqual(PaseCliente.leerParametros(''), { sala: '', pase: null, hubFallo: false });
  });
  await t.test('un pase vacío o de espacios cuenta como sin pase', () => {
    assert.equal(PaseCliente.leerParametros('?sala=x&pase=').pase, null);
    assert.equal(PaseCliente.leerParametros('?sala=x&pase=%20%20').pase, null);
  });
  await t.test('decodifica la sala escrita con porcentajes', () => {
    assert.equal(PaseCliente.leerParametros('?sala=mi%2Dsala').sala, 'mi-sala');
  });
});

test('pase solo para mostrar', async (t) => {
  await t.test('saca nombre y sala del cuerpo del pase', () => {
    assert.deepEqual(PaseCliente.decodificarPase(hacerPase(reclamaciones())), { nombre: 'Ana Pérez', sala: 'teco-python' });
  });
  await t.test('respeta acentos, eñes y emojis (UTF-8, no Latin-1)', () => {
    const r = PaseCliente.decodificarPase(hacerPase(reclamaciones({ nombre: 'José Ñandú 👋' })));
    assert.equal(r.nombre, 'José Ñandú 👋');
  });
  await t.test('recorta el nombre a 40 como hace el servidor', () => {
    const largo = 'A'.repeat(45);
    assert.equal(PaseCliente.decodificarPase(hacerPase(reclamaciones({ nombre: largo }))).nombre, 'A'.repeat(40));
  });
  await t.test('no mira la firma: es solo para mostrar, el servidor es quien verifica', () => {
    const falso = hacerPase(reclamaciones(), 'otro-secreto-'.repeat(4));
    assert.equal(PaseCliente.decodificarPase(falso).nombre, 'Ana Pérez');
  });
  for (const [caso, basura] of [
    ['no es un string', 42],
    ['es null', null],
    ['no tiene tres partes', 'abc'],
    ['el cuerpo no es base64', 'a.@@@.c'],
    ['el cuerpo no es JSON', `a.${b64('esto no es json')}.c`],
    ['el cuerpo es un arreglo', `a.${b64('[1,2]')}.c`],
    ['el nombre no es texto', hacerPase(reclamaciones({ nombre: 7 }))],
    ['el nombre está vacío', hacerPase(reclamaciones({ nombre: '   ' }))],
    ['falta la sala', hacerPase(reclamaciones({ sala: undefined }))],
  ]) {
    await t.test(`devuelve null sin lanzar si ${caso}`, () => {
      assert.equal(PaseCliente.decodificarPase(basura), null);
    });
  }
});

test('texto de los errores de entrada', async (t) => {
  await t.test('pase-requerido', () => {
    assert.equal(PaseCliente.textoDeError('pase-requerido'), 'Esta sala es de una clase de T-Eco. Entra desde la computadora del laboratorio.');
  });
  await t.test('pase-invalido', () => {
    assert.equal(PaseCliente.textoDeError('pase-invalido'), 'Este enlace ya no sirve. Pídele al profesor que vuelva a abrir la clase.');
  });
  await t.test('un código que no conoce no inventa texto', () => {
    assert.equal(PaseCliente.textoDeError('otra-cosa'), null);
    assert.equal(PaseCliente.textoDeError(undefined), null);
  });
});

// ---------- app.js con un DOM de mentira ----------
// Se carga el app.js de verdad en un contexto aislado. El DOM se arma a partir de public/index.html
// (ids y atributo hidden), el WebSocket es falso y los temporizadores se guardan sin correr.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const PUBLIC = path.join(__dirname, '..', 'public');
const HTML = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
const CODIGO_APP = fs.readFileSync(path.join(PUBLIC, 'app.js'), 'utf8');
const CODIGO_PASE = fs.readFileSync(path.join(PUBLIC, 'pase-cliente.js'), 'utf8');

function elementoFalso(id, oculto, foco = { actual: null, eventos: [] }) {
  const el = {
    id, hidden: oculto, value: '', textContent: '', className: '', scrollTop: 0, scrollHeight: 0, clientHeight: 0,
    dataset: {}, style: {}, attrs: {}, escuchas: {}, hijos: [],
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    addEventListener(tipo, fn) { (el.escuchas[tipo] ||= []).push(fn); },
    setAttribute(k, v) { el.attrs[k] = v; },
    removeAttribute(k) { delete el.attrs[k]; },
    append(...x) { el.hijos.push(...x); },
    replaceChildren(...x) { el.hijos = x; },
    remove() {},
    focus() { foco.actual = el; foco.eventos.push(`foco:${id}`); },
    blur() { if (foco.actual === el) foco.actual = null; },
    play: () => Promise.resolve(),
    srcObject: null,
    querySelector: () => elementoFalso('hijo', false, foco),
    querySelectorAll: () => [],
  };
  // El HTML solo entra como texto: lo único que se puede asignar a innerHTML es '' (vaciar).
  Object.defineProperty(el, 'innerHTML', {
    get: () => '',
    set(v) {
      if (v !== '') throw new Error(`innerHTML asignado con ${JSON.stringify(v)} en #${id}`);
      el.hijos = [];
    },
  });
  return el;
}

// Devuelve { el(id), sockets, temporizadores, almacen, escrituras, sesion, escriturasSesion, portapapeles,
// historial, enviar(id) }. `pantalla` es lo que devuelve getDisplayMedia.
function cargarApp({ search = '', almacen = {}, sesion = {}, pantalla = null, cookies = {} } = {}) {
  const elementos = new Map();
  const foco = { actual: null, eventos: [] }; // quién tiene el foco y el orden de lo que pasa en el lobby
  for (const [etiqueta, id] of HTML.matchAll(/<[a-z][^>]*\sid="([^"]+)"[^>]*>/g).map((m) => [m[0], m[1]])) {
    elementos.set(`#${id}`, elementoFalso(id, /\shidden[\s>]/.test(etiqueta), foco));
  }
  // Para comprobar el orden: el lobby se muestra ANTES de que el aviso cambie de texto, y el foco va después.
  const lobby = elementos.get('#lobby');
  let ocultoLobby = lobby.hidden;
  Object.defineProperty(lobby, 'hidden', { get: () => ocultoLobby, set(v) { ocultoLobby = v; foco.eventos.push(v ? 'lobby:oculto' : 'lobby:visible'); } });
  const aviso = elementos.get('#error-entrada');
  let textoAviso = '';
  Object.defineProperty(aviso, 'textContent', { get: () => textoAviso, set(v) { textoAviso = v; foco.eventos.push(v ? 'aviso:texto' : 'aviso:vacio'); } });
  const sockets = [];
  class WebSocketFalso {
    static OPEN = 1;
    constructor(url) { this.url = url; this.readyState = 0; this.enviados = []; sockets.push(this); }
    send(datos) { this.enviados.push(JSON.parse(datos)); }
    close() { this.readyState = 3; this.onclose?.(); }
    abrir() { this.readyState = 1; this.onopen(); }
    recibir(msg) { this.onmessage({ data: JSON.stringify(msg) }); }
  }
  const temporizadores = [];
  const guardado = { ...almacen };
  const escrituras = [];
  const guardadoSesion = { ...sesion };
  const escriturasSesion = [];
  const portapapeles = [];
  const historial = [];
  const galletas = { ...cookies };
  const documento = {
    title: '',
    get cookie() { return Object.entries(galletas).map(([k, v]) => `${k}=${v}`).join('; '); },
    set cookie(texto) {
      const [k, v] = texto.split(';')[0].split('=');
      if (/max-age=0/i.test(texto)) delete galletas[k]; else galletas[k] = v;
    },
    querySelector: (sel) => elementos.get(sel) || null,
    addEventListener() {},
    createElement: () => elementoFalso('nuevo', false, foco),
    get activeElement() { return foco.actual; },
    fullscreenElement: null, hidden: false,
  };
  const contexto = {
    document: documento,
    location: { search, host: 'call.test', protocol: 'https:', origin: 'https://call.test', pathname: '/', href: `https://call.test/${search}` },
    history: { replaceState: (_e, _t, url) => historial.push(url) },
    localStorage: {
      getItem: (k) => (k in guardado ? guardado[k] : null),
      setItem: (k, v) => { escrituras.push([k, v]); guardado[k] = v; },
    },
    sessionStorage: {
      getItem: (k) => (k in guardadoSesion ? guardadoSesion[k] : null),
      setItem: (k, v) => { escriturasSesion.push([k, v]); guardadoSesion[k] = v; },
      removeItem: (k) => { delete guardadoSesion[k]; },
    },
    prompt: () => null,
    VideoEncoder: { isConfigSupported: async () => ({ supported: true }) },
    WebSocket: WebSocketFalso,
    setTimeout: (fn, ms) => { temporizadores.push({ fn, ms }); return temporizadores.length; },
    clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    requestAnimationFrame: () => 0, cancelAnimationFrame() {},
    navigator: {
      clipboard: { writeText: async (texto) => { portapapeles.push(texto); } },
      mediaDevices: { getDisplayMedia: async () => pantalla },
    },
    console, URLSearchParams, TextDecoder, atob, btoa, performance: { now: () => 0 },
  };
  contexto.window = contexto;
  contexto.self = contexto;
  vm.createContext(contexto);
  vm.runInContext(CODIGO_PASE, contexto);
  vm.runInContext(CODIGO_APP, contexto);
  return {
    el: (id) => elementos.get(`#${id}`),
    galletas, clic(id) { elementos.get(`#${id}`).escuchas.click[0]({ preventDefault() {} }); },
    sockets, temporizadores, almacen: guardado, escrituras, historial,
    sesion: guardadoSesion, escriturasSesion, portapapeles, foco,
    enviar(id) { elementos.get(`#${id}`).escuchas.submit[0]({ preventDefault() {} }); },
  };
}
// Reconectar = un setTimeout de 2 s (los avisos usan otro, de 3 s, para borrarse).
const reconexiones = (app) => app.temporizadores.filter((x) => x.ms === 2000);
const turno = () => new Promise((resolver) => setImmediate(resolver)); // deja correr las promesas de app.js
// Una captura de pantalla falsa: cada pista cuenta cuántas veces la pararon.
function pantallaFalsa() {
  const pista = { paradas: 0, getSettings: () => ({ width: 1280, height: 720 }), stop() { pista.paradas++; } };
  return { pista, getVideoTracks: () => [pista], getTracks: () => [pista] };
}
// El aviso del lobby se escribe un momento después de mostrar el lobby (un timer corto, no el de 2 s
// de reconectar ni el de 3 s de los avisos). Esto lo deja correr.
const avisoListo = (app) => app.temporizadores.filter((x) => x.ms <= 300).forEach((x) => x.fn());
const bienvenida = (extra = {}) => ({ type: 'welcome', id: 'yo1', rtc: false, name: 'Ana Pérez', room: 'teco-python', peers: [], presenter: null, chat: [], ...extra });

test('app.js con pase', async (t) => {
  const pase = hacerPase(reclamaciones());
  const URL_PASE = `?sala=teco-python&pase=${pase}`;

  await t.test('entra solo, sin clic, mandando solo el pase', () => {
    const app = cargarApp({ search: URL_PASE });
    assert.equal(app.sockets.length, 1);
    app.sockets[0].abrir();
    assert.deepEqual(app.sockets[0].enviados, [{ type: 'join', pase }]);
  });

  await t.test('no pide el nombre: muestra "Entras como" con el nombre y la sala del pase', () => {
    const app = cargarApp({ search: URL_PASE });
    assert.equal(app.el('entras-como').hidden, false);
    assert.equal(app.el('pase-nombre').textContent, 'Ana Pérez');
    assert.equal(app.el('pase-sala').textContent, 'teco-python');
    assert.equal(app.el('form-entrar').hidden, true);
  });

  await t.test('quita el pase de la URL visible y deja la sala', () => {
    const app = cargarApp({ search: URL_PASE });
    assert.deepEqual(app.historial, ['?sala=teco-python']);
  });

  await t.test('no toca localStorage "nombre": ni lo lee para mostrarlo ni lo sobrescribe', () => {
    const app = cargarApp({ search: URL_PASE, almacen: { nombre: 'Beto' } });
    app.sockets[0].abrir();
    app.sockets[0].recibir(bienvenida());
    assert.deepEqual(app.escrituras, []);
    assert.equal(app.almacen.nombre, 'Beto');
    assert.equal(app.el('in-nombre').value, '');
  });

  await t.test('al llegar el welcome pasa del lobby a la sala', () => {
    const app = cargarApp({ search: URL_PASE });
    assert.equal(app.el('lobby').hidden, false);
    assert.equal(app.el('sala').hidden, true);
    app.sockets[0].abrir();
    app.sockets[0].recibir(bienvenida());
    assert.equal(app.el('lobby').hidden, true);
    assert.equal(app.el('sala').hidden, false);
    assert.equal(app.el('txt-sala').textContent, 'teco-python');
  });

  await t.test('si la conexión se cae, reconecta con el mismo pase guardado en memoria', () => {
    const app = cargarApp({ search: URL_PASE });
    app.sockets[0].abrir();
    app.sockets[0].recibir(bienvenida());
    app.sockets[0].close();
    assert.equal(reconexiones(app).length, 1);
    reconexiones(app)[0].fn();
    app.sockets[1].abrir();
    assert.deepEqual(app.sockets[1].enviados, [{ type: 'join', pase }]);
  });

  await t.test('pase-invalido: muestra el aviso en el lobby y NO reconecta', () => {
    const app = cargarApp({ search: URL_PASE });
    app.sockets[0].abrir();
    app.sockets[0].recibir({ type: 'error', codigo: 'pase-invalido' });
    avisoListo(app);
    assert.equal(app.el('error-entrada').textContent, 'Este enlace ya no sirve. Pídele al profesor que vuelva a abrir la clase.');
    assert.equal(app.el('lobby').hidden, false);
    assert.equal(app.el('sala').hidden, true);
    assert.equal(app.el('entras-como').hidden, true, 'no se sigue diciendo "Entras como" con un pase rechazado');
    assert.equal(app.el('form-entrar').hidden, true);
    assert.deepEqual(reconexiones(app), []);
    assert.equal(app.sockets.length, 1);
  });

  await t.test('un pase que ni se puede leer igual se manda: el servidor decide', () => {
    const app = cargarApp({ search: '?sala=teco-python&pase=basura' });
    app.sockets[0].abrir();
    assert.deepEqual(app.sockets[0].enviados, [{ type: 'join', pase: 'basura' }]);
    assert.equal(app.el('pase-nombre').textContent, '');
  });

  await t.test('el nombre y la sala del welcome mandan sobre los del pase', () => {
    const app = cargarApp({ search: URL_PASE });
    app.sockets[0].abrir();
    app.sockets[0].recibir(bienvenida({ name: 'Ana (recortada)', room: 'teco-otra' }));
    assert.equal(app.el('txt-sala').textContent, 'teco-otra');
    const yo = app.el('lista-gente').hijos[0];
    assert.equal(yo.hijos[1].textContent, 'Ana (recortada) (tú)');
  });

  await t.test('los nombres y mensajes de otros entran como texto, nunca como HTML', () => {
    const raro = '<img src=x onerror=1>';
    const app = cargarApp({ search: URL_PASE });
    app.sockets[0].abrir();
    app.sockets[0].recibir(bienvenida({
      peers: [{ id: 'p2', name: raro }],
      chat: [{ id: 'p2', name: raro, t: 1, text: '<b>hola</b> https://a.test/x' }],
    }));
    app.sockets[0].recibir({ type: 'peer-joined', id: 'p3', name: raro });
    const filas = app.el('lista-gente').hijos;
    const deP2 = filas.find((li) => li.hijos[1].textContent === raro);
    assert.equal(deP2.hijos[0].textContent, '<', 'la inicial también es texto');
    const mensaje = app.el('mensajes').hijos.find((x) => x.className === 'msg');
    assert.equal(mensaje.hijos[0].hijos[0].textContent, raro, 'autor del chat');
    assert.equal(mensaje.hijos[1].hijos[0], '<b>hola</b> ', 'el texto del chat');
    assert.equal(app.el('avisos').hijos.at(-1).textContent, `${raro} entró`);
  });

  await t.test('el pase solo se guarda en sessionStorage (por sala): ni al copiar el enlace ni en localStorage', async () => {
    const app = cargarApp({ search: URL_PASE });
    app.sockets[0].abrir();
    app.sockets[0].recibir(bienvenida());
    await app.el('btn-copiar').escuchas.click[0]();
    assert.deepEqual(app.portapapeles, ['https://call.test/?sala=teco-python']);
    assert.deepEqual(app.escrituras, [], 'localStorage');
    assert.deepEqual(app.escriturasSesion, [['pase:teco-python', pase]], 'sessionStorage: solo ese pase, con la clave de su sala');
    assert.deepEqual(app.historial, ['?sala=teco-python']);
  });

  await t.test('F5: sin ?pase= usa el pase guardado de esa sala y entra solo', () => {
    const app = cargarApp({ search: '?sala=teco-python', sesion: { 'pase:teco-python': pase } });
    assert.equal(app.sockets.length, 1);
    app.sockets[0].abrir();
    assert.deepEqual(app.sockets[0].enviados, [{ type: 'join', pase }]);
    assert.equal(app.el('pase-nombre').textContent, 'Ana Pérez');
    assert.equal(app.el('form-entrar').hidden, true);
  });

  await t.test('F5: la sala de la URL se busca en minúsculas, como la guarda el cliente', () => {
    const app = cargarApp({ search: '?sala=TECO-Python', sesion: { 'pase:teco-python': pase } });
    assert.equal(app.sockets.length, 1);
  });

  await t.test('F5: un pase guardado para otra sala no se usa', () => {
    const app = cargarApp({ search: '?sala=teco-python', sesion: { 'pase:teco-otra': pase } });
    assert.equal(app.sockets.length, 0);
    assert.equal(app.el('form-entrar').hidden, false);
    assert.equal(app.el('entras-como').hidden, true);
  });

  await t.test('un ?pase= nuevo en la URL gana sobre el guardado y lo reemplaza', () => {
    const nuevo = hacerPase(reclamaciones({ nombre: 'Ana Nueva' }));
    const app = cargarApp({ search: `?sala=teco-python&pase=${nuevo}`, sesion: { 'pase:teco-python': pase } });
    app.sockets[0].abrir();
    assert.deepEqual(app.sockets[0].enviados, [{ type: 'join', pase: nuevo }]);
    assert.equal(app.sesion['pase:teco-python'], nuevo);
  });

  await t.test('pase-invalido borra el pase guardado: al recargar no se vuelve a intentar', () => {
    const app = cargarApp({ search: URL_PASE });
    app.sockets[0].abrir();
    app.sockets[0].recibir({ type: 'error', codigo: 'pase-invalido' });
    assert.deepEqual(app.sesion, {});
    const recarga = cargarApp({ search: '?sala=teco-python', sesion: app.sesion });
    assert.equal(recarga.sockets.length, 0);
    assert.equal(recarga.el('form-entrar').hidden, false);
  });

  await t.test('Salir borra el pase guardado de esa sala, no el de otras, y no reconecta', () => {
    const otro = hacerPase(reclamaciones({ sala: 'teco-otra' }));
    const app = cargarApp({ search: URL_PASE, sesion: { 'pase:teco-otra': otro } });
    app.sockets[0].abrir();
    app.sockets[0].recibir(bienvenida());
    assert.equal(app.sesion['pase:teco-python'], pase);
    app.el('btn-salir').escuchas.click[0]();
    assert.deepEqual(app.sesion, { 'pase:teco-otra': otro });
    assert.deepEqual(reconexiones(app), []);
  });

  await t.test('pase-invalido tras entrar: el foco no se queda en un botón de la sala escondida', () => {
    const app = cargarApp({ search: URL_PASE });
    app.sockets[0].abrir();
    app.sockets[0].recibir(bienvenida());
    app.el('btn-presentar').focus();
    app.sockets[0].close();
    reconexiones(app)[0].fn();
    app.sockets[1].abrir();
    app.sockets[1].recibir({ type: 'error', codigo: 'pase-invalido' });
    avisoListo(app);
    assert.equal(app.foco.actual, null);
    assert.equal(app.el('lobby').hidden, false);
    assert.equal(app.el('in-sala').attrs['aria-describedby'], undefined, 'con pase no hay campo de sala que describir');
  });

  await t.test('pase-invalido al reconectar mientras presentaba: suelta la captura y vuelve al lobby', async () => {
    const captura = pantallaFalsa();
    const app = cargarApp({ search: URL_PASE, pantalla: captura });
    app.sockets[0].abrir();
    app.sockets[0].recibir(bienvenida());
    await app.el('btn-presentar').escuchas.click[0]();
    await turno();
    assert.equal(captura.pista.paradas, 0, 'mientras la conexión sigue, la captura sigue');
    assert.equal(app.el('video').srcObject, captura, 'se está mostrando la captura propia');
    app.sockets[0].close();
    reconexiones(app)[0].fn();
    app.sockets[1].abrir();
    app.sockets[1].recibir({ type: 'error', codigo: 'pase-invalido' });
    assert.equal(captura.pista.paradas, 1, 'la captura se paró');
    assert.equal(app.el('video').srcObject, null);
    assert.equal(app.el('lobby').hidden, false);
    assert.equal(app.el('sala').hidden, true);
  });
});

test('app.js sin pase', async (t) => {
  await t.test('sigue como hoy: pide el nombre, lo recuerda y no entra solo', () => {
    const app = cargarApp({ search: '?sala=mi-sala', almacen: { nombre: 'Beto' } });
    assert.equal(app.sockets.length, 0);
    assert.equal(app.el('form-entrar').hidden, false);
    assert.equal(app.el('entras-como').hidden, true);
    assert.equal(app.el('in-nombre').value, 'Beto');
    assert.equal(app.el('in-sala').value, 'mi-sala');
    assert.deepEqual(app.historial, []);
  });

  await t.test('al enviar el formulario manda sala y nombre, y guarda el nombre', () => {
    const app = cargarApp({ search: '?sala=mi-sala' });
    app.el('in-nombre').value = '  Carla ';
    app.enviar('form-entrar');
    app.sockets[0].abrir();
    assert.deepEqual(app.sockets[0].enviados, [{ type: 'join', room: 'mi-sala', name: 'Carla' }]);
    assert.deepEqual(app.escrituras, [['nombre', 'Carla']]);
    assert.deepEqual(app.historial, ['?sala=mi-sala']);
  });

  await t.test('una sala teco-* sin pase: aviso en el lobby, el formulario sigue y no reconecta', () => {
    const app = cargarApp({ search: '?sala=teco-python' });
    app.el('in-nombre').value = 'Carla';
    app.enviar('form-entrar');
    app.sockets[0].abrir();
    app.sockets[0].recibir({ type: 'error', codigo: 'pase-requerido' });
    avisoListo(app);
    assert.equal(app.el('error-entrada').textContent, 'Esta sala es de una clase de T-Eco. Entra desde la computadora del laboratorio.');
    assert.equal(app.el('lobby').hidden, false);
    assert.equal(app.el('sala').hidden, true);
    assert.equal(app.el('form-entrar').hidden, false);
    assert.deepEqual(reconexiones(app), []);
  });

  await t.test('al volver a intentar, el aviso se borra y se conecta de nuevo', () => {
    const app = cargarApp({ search: '?sala=teco-python' });
    app.el('in-nombre').value = 'Carla';
    app.enviar('form-entrar');
    app.sockets[0].abrir();
    app.sockets[0].recibir({ type: 'error', codigo: 'pase-requerido' });
    avisoListo(app);
    app.el('in-sala').value = 'otra-sala';
    app.enviar('form-entrar');
    assert.equal(app.el('error-entrada').textContent, '');
    app.sockets[1].abrir();
    assert.deepEqual(app.sockets[1].enviados, [{ type: 'join', room: 'otra-sala', name: 'Carla' }]);
    app.sockets[1].close();
    assert.equal(reconexiones(app).length, 1, 'tras el reintento sí reconecta si se cae');
  });

  await t.test('el aviso llega con el lobby ya visible, en otro turno, y el foco va después del texto', () => {
    const app = cargarApp({ search: '?sala=teco-python' });
    app.el('in-nombre').value = 'Carla';
    app.enviar('form-entrar'); // el lobby se oculta
    app.sockets[0].abrir();
    app.foco.eventos.length = 0;
    app.sockets[0].recibir({ type: 'error', codigo: 'pase-requerido' });
    assert.equal(app.el('lobby').hidden, false);
    assert.equal(app.el('error-entrada').textContent, '', 'en el mismo turno en que aparece el lobby el aviso sigue vacío');
    assert.equal(app.foco.actual, null, 'y el foco todavía no se movió');
    avisoListo(app);
    assert.equal(app.el('error-entrada').textContent, 'Esta sala es de una clase de T-Eco. Entra desde la computadora del laboratorio.');
    const orden = app.foco.eventos.filter((e) => e !== 'aviso:vacio');
    assert.deepEqual(orden, ['lobby:visible', 'aviso:texto', 'foco:in-sala']);
  });

  await t.test('la sala queda descrita por el aviso mientras este tenga texto', () => {
    const app = cargarApp({ search: '?sala=teco-python' });
    app.el('in-nombre').value = 'Carla';
    app.enviar('form-entrar');
    app.sockets[0].abrir();
    app.sockets[0].recibir({ type: 'error', codigo: 'pase-requerido' });
    assert.equal(app.el('in-sala').attrs['aria-describedby'], undefined, 'antes del texto no se refiere a un aviso vacío');
    avisoListo(app);
    assert.equal(app.el('in-sala').attrs['aria-describedby'], 'error-entrada');
    app.enviar('form-entrar');
    assert.equal(app.el('in-sala').attrs['aria-describedby'], undefined);
  });
});

test('sala del año', async (t) => {
  await t.test('es teco + el año', () => {
    assert.equal(PaseCliente.salaDelAno(new Date('2026-12-22T15:00:00Z')), 'teco2026');
    assert.equal(PaseCliente.salaDelAno(new Date('2027-06-01T15:00:00Z')), 'teco2027');
  });
  await t.test('cambia a la medianoche de Santo Domingo, no a la del servidor (UTC)', () => {
    assert.equal(PaseCliente.salaDelAno(new Date('2027-01-01T03:59:59Z')), 'teco2026');
    assert.equal(PaseCliente.salaDelAno(new Date('2027-01-01T04:00:00Z')), 'teco2027');
  });
});

test('app.js con T-Eco Hub', async (t) => {
  const { COOKIE_NOMBRE, COOKIE_ENTRAR, salaDelAno } = PaseCliente;
  const ANA = { [COOKIE_NOMBRE]: encodeURIComponent('Ana Pérez') };

  await t.test('al llegar del hub entra directo, con su nombre y sin formulario', () => {
    const app = cargarApp({ search: '?sala=teco2026', cookies: { ...ANA, [COOKIE_ENTRAR]: '1' } });
    assert.equal(app.el('lobby').hidden, true);
    app.sockets[0].abrir();
    assert.deepEqual(app.sockets[0].enviados, [{ type: 'join', room: 'teco2026', name: 'Ana Pérez' }]);
    assert.ok(!(COOKIE_ENTRAR in app.galletas), 'entrar directo vale una sola vez');
  });

  await t.test('si abre la página directo solo se le pide la sala', () => {
    const app = cargarApp({ cookies: ANA });
    assert.equal(app.sockets.length, 0);
    assert.equal(app.el('campo-nombre').hidden, true);
    assert.equal(app.el('como-hub').hidden, false);
    assert.equal(app.el('nombre-hub').textContent, 'Ana Pérez');
    assert.equal(app.el('in-sala').value, salaDelAno());
    app.el('in-sala').value = 'otra';
    app.enviar('form-entrar');
    app.sockets[0].abrir();
    assert.deepEqual(app.sockets[0].enviados, [{ type: 'join', room: 'otra', name: 'Ana Pérez' }]);
    assert.deepEqual(app.escrituras, [], 'no pisa el nombre que se escribió como invitado');
  });

  await t.test('un enlace compartido no mete a nadie solo: hay que darle a entrar', () => {
    const app = cargarApp({ search: '?sala=otra', cookies: ANA });
    assert.equal(app.sockets.length, 0);
    assert.equal(app.el('in-sala').value, 'otra');
  });

  await t.test('F5 vuelve a la misma sala; después de Salir, no', () => {
    const app = cargarApp({ search: '?sala=teco2026', cookies: { ...ANA, [COOKIE_ENTRAR]: '1' } });
    const f5 = cargarApp({ search: '?sala=teco2026', cookies: ANA, sesion: app.sesion });
    assert.equal(f5.sockets.length, 1);
    f5.clic('btn-salir');
    assert.equal(cargarApp({ search: '?sala=teco2026', cookies: ANA, sesion: f5.sesion }).sockets.length, 0);
  });

  await t.test('"Usar otro nombre" vuelve a pedir el nombre y olvida el del hub', () => {
    const app = cargarApp({ cookies: ANA, almacen: { nombre: 'Beto' } });
    app.clic('otro-nombre');
    assert.equal(app.el('campo-nombre').hidden, false);
    assert.equal(app.el('como-hub').hidden, true);
    assert.equal(app.el('in-nombre').value, 'Beto');
    assert.ok(!(COOKIE_NOMBRE in app.galletas));
  });

  await t.test('un pase de clase gana sobre el nombre del hub', () => {
    const app = cargarApp({ search: `?sala=teco2026&pase=${hacerPase(reclamaciones({ sala: 'teco2026' }))}`, cookies: { ...ANA, [COOKIE_ENTRAR]: '1' } });
    app.sockets[0].abrir();
    assert.equal(app.sockets.length, 1);
    assert.ok(app.sockets[0].enviados[0].pase);
  });

  await t.test('si el hub falla, lo dice y deja entrar escribiendo el nombre', () => {
    const app = cargarApp({ search: '?sala=teco2026&hub=error' });
    avisoListo(app);
    assert.match(app.el('error-entrada').textContent, /escribiendo tu nombre/);
    assert.equal(app.el('campo-nombre').hidden, false);
    assert.equal(app.sockets.length, 0);
  });

  await t.test('una cookie ilegible cuenta como sin nombre', () => {
    const app = cargarApp({ search: '?sala=x', cookies: { [COOKIE_NOMBRE]: '%E0%A4%A', [COOKIE_ENTRAR]: '1' } });
    assert.equal(app.sockets.length, 0);
    assert.equal(app.el('campo-nombre').hidden, false);
  });
});
