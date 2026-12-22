// Entrada con T-Eco Hub (OIDC: código + PKCE). Es opcional: la llamada sigue abierta y quien no
// viene del hub escribe su nombre como siempre. Aquí el hub solo sirve para saber cómo se llama.
//
//   /hub          → manda al hub (la burbuja apunta aquí). `?sala=` elige la sala; sin ella, la del año.
//   /hub/vuelta   ← vuelve con un código; deja el nombre en una cookie y entra directo a la sala.
//
// Si algo falla (sin permiso, hub caído, sin configurar) se cae al formulario abierto.
const crypto = require('node:crypto');
const { COOKIE_NOMBRE, COOKIE_ENTRAR, NOMBRE_MAX, salaDelAno } = require('./public/pase-cliente.js');

const COOKIE_ESTADO = 'teco_llamada_estado';
const ESTADO_S = 10 * 60;
const NOMBRE_S = 90 * 24 * 3600; // lo mismo que dura la sesión del hub
const ENTRAR_S = 60;
const TIEMPO_MS = 10_000;
const SALA = /^[a-z0-9_-]{1,64}$/;

const sinBarra = (x) => (x || '').trim().replace(/\/+$/, '');
const azar = () => crypto.randomBytes(32).toString('base64url');
const esTexto = (x) => typeof x === 'string' && x.trim() !== '';

// null si falta algo: la llamada funciona igual, sin la entrada del hub.
function leerConfig(env = process.env) {
  const url = sinBarra(env.TECO_HUB_URL);
  const secreto = env.TECO_HUB_CLIENT_SECRET || '';
  const propia = sinBarra(env.TECO_CALL_URL);
  if (!url || !secreto || !propia) return null;
  return { url, interna: sinBarra(env.TECO_HUB_URL_INTERNA) || url, clienteId: env.TECO_HUB_CLIENT_ID || 'llamada', secreto, propia };
}

function leerCookie(req, nombre) {
  for (const parte of (req.headers.cookie || '').split(';')) {
    const i = parte.indexOf('=');
    if (i > 0 && parte.slice(0, i).trim() === nombre) return parte.slice(i + 1).trim();
  }
  return '';
}

function cookie(config, nombre, valor, { segundos, ruta = '/', soloServidor = false }) {
  return `${nombre}=${valor}; Path=${ruta}; Max-Age=${segundos}; SameSite=Lax`
    + (soloServidor ? '; HttpOnly' : '') + (config.propia.startsWith('https://') ? '; Secure' : '');
}

function redirigir(res, a, cookies = []) {
  res.writeHead(302, { Location: a, 'Cache-Control': 'no-store', ...(cookies.length ? { 'Set-Cookie': cookies } : {}) });
  res.end();
}

const salaValida = (x) => {
  const sala = (x || '').trim().toLowerCase();
  return SALA.test(sala) ? sala : salaDelAno();
};

function ir(config, url, res) {
  const estado = azar(), nonce = azar(), verificador = azar();
  const q = new URLSearchParams({
    client_id: config.clienteId,
    response_type: 'code',
    scope: 'openid email profile teco',
    redirect_uri: `${config.propia}/hub/vuelta`,
    state: estado,
    nonce,
    code_challenge: crypto.createHash('sha256').update(verificador).digest('base64url'),
    code_challenge_method: 'S256',
  });
  redirigir(res, `${config.url}/oidc/auth?${q}`, [
    cookie(config, COOKIE_ESTADO, [estado, nonce, verificador, salaValida(url.searchParams.get('sala'))].join('.'), { segundos: ESTADO_S, ruta: '/hub', soloServidor: true }),
  ]);
}

// Cambia el código por el id_token y devuelve el nombre. La firma no se revisa porque el token llega
// directo del hub, en la respuesta a esta petición autenticada (OIDC Core 3.1.3.7); lo demás sí.
async function canjear(config, codigo, nonce, verificador) {
  const r = await fetch(`${config.interna}/oidc/token`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      authorization: `Basic ${Buffer.from(`${encodeURIComponent(config.clienteId)}:${encodeURIComponent(config.secreto)}`).toString('base64')}`,
    },
    body: new URLSearchParams({ grant_type: 'authorization_code', code: codigo, redirect_uri: `${config.propia}/hub/vuelta`, code_verifier: verificador }),
    signal: AbortSignal.timeout(TIEMPO_MS),
  });
  if (!r.ok) throw new Error(`el hub rechazó el código (${r.status})`);
  const c = JSON.parse(Buffer.from((await r.json()).id_token.split('.')[1], 'base64url').toString('utf8'));
  if (c.iss !== `${config.url}/oidc` || ![].concat(c.aud).includes(config.clienteId)) throw new Error('id_token de otro emisor o de otra app');
  if (!(c.exp > Date.now() / 1000) || c.nonce !== nonce) throw new Error('id_token vencido o de otra entrada');
  if (c.teco_super_admin !== true && !(Array.isArray(c.teco_permisos) && c.teco_permisos.includes('acceso'))) throw new Error('sin permiso');
  const nombre = esTexto(c.name) ? c.name : String(c.email || '').split('@')[0];
  if (!esTexto(nombre)) throw new Error('id_token sin nombre');
  return [...nombre.trim()].slice(0, NOMBRE_MAX).join('');
}

async function volver(config, req, url, res) {
  const [estado, nonce, verificador, guardada] = leerCookie(req, COOKIE_ESTADO).split('.');
  const olvidar = cookie(config, COOKIE_ESTADO, '', { segundos: 0, ruta: '/hub', soloServidor: true });
  const sala = salaValida(guardada);
  try {
    if (!estado || url.searchParams.get('state') !== estado) throw new Error('la vuelta no corresponde a esta entrada');
    if (url.searchParams.has('error')) throw new Error(`el hub respondió ${url.searchParams.get('error').slice(0, 60)}`);
    const nombre = await canjear(config, url.searchParams.get('code') || '', nonce, verificador);
    redirigir(res, `/?sala=${sala}`, [
      olvidar,
      cookie(config, COOKIE_NOMBRE, encodeURIComponent(nombre), { segundos: NOMBRE_S }),
      cookie(config, COOKIE_ENTRAR, '1', { segundos: ENTRAR_S }),
    ]);
  } catch (e) {
    console.warn('entrada con el hub:', e.message);
    redirigir(res, `/?sala=${sala}&hub=error`, [olvidar]);
  }
}

// Atiende /hub y /hub/vuelta. Devuelve false si la petición no es para aquí.
function atender(config, req, url, res) {
  const ruta = url.pathname.replace(/\/+$/, '');
  if (ruta !== '/hub' && ruta !== '/hub/vuelta') return false;
  if (!config) redirigir(res, '/');
  else if (ruta === '/hub') ir(config, url, res);
  else volver(config, req, url, res);
  return true;
}

module.exports = { leerConfig, atender };
