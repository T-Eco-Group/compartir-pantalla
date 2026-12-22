// Pruebas de la entrada con T-Eco Hub: el servidor de verdad contra un hub de mentira.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const { salaDelAno } = require('../public/pase-cliente.js');

const SECRETO = 'secreto/con+signos=';
const b64 = (x) => Buffer.from(JSON.stringify(x)).toString('base64url');
let hub, urlHub, servidor, base, nonce, reto;
let cambios = {};      // claims que cada prueba cambia
let estadoToken = 200;
const canjes = [];

test.before(async () => {
  hub = http.createServer((req, res) => {
    let cuerpo = '';
    req.on('data', (d) => (cuerpo += d));
    req.on('end', () => {
      const p = new URLSearchParams(cuerpo);
      canjes.push({ p, auth: req.headers.authorization });
      const claims = { iss: `${urlHub}/oidc`, aud: 'llamada', exp: Date.now() / 1000 + 60, nonce, sub: 'u1', name: 'Ana Pérez', email: 'ana@x.test', teco_permisos: ['acceso'], ...cambios };
      res.writeHead(estadoToken, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id_token: `${b64({ alg: 'RS256' })}.${b64(claims)}.firma` }));
    });
  });
  await new Promise((r) => hub.listen(0, '127.0.0.1', r));
  urlHub = `http://127.0.0.1:${hub.address().port}`;
  Object.assign(process.env, { SIN_CANAL: '1', TECO_HUB_URL: `${urlHub}/`, TECO_HUB_CLIENT_SECRET: SECRETO, TECO_CALL_URL: 'https://call.test' });
  delete process.env.TECO_HUB_URL_INTERNA;
  servidor = require('../server');
  base = `http://127.0.0.1:${await servidor.iniciar(0)}`;
});
test.after(async () => { await servidor.detener(); await new Promise((r) => hub.close(r)); });
test.beforeEach(() => { cambios = {}; estadoToken = 200; canjes.length = 0; });

const pedir = (ruta, cookie = '') => fetch(base + ruta, { redirect: 'manual', headers: { cookie } });
async function ida(ruta = '/hub') {
  const r = await pedir(ruta);
  const url = new URL(r.headers.get('location'));
  nonce = url.searchParams.get('nonce');
  reto = url.searchParams.get('code_challenge');
  return { r, url, estado: url.searchParams.get('state'), cookie: r.headers.getSetCookie()[0].split(';')[0] };
}
const nombreEn = (r) => r.headers.getSetCookie().find((c) => c.startsWith('teco_llamada_nombre='));
function fallo(r) {
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), `/?sala=${salaDelAno()}&hub=error`);
  assert.equal(nombreEn(r), undefined);
}

test('/hub manda al hub con PKCE y guarda el estado solo para el servidor', async () => {
  const { r, url } = await ida();
  assert.equal(r.status, 302);
  assert.equal(url.origin + url.pathname, `${urlHub}/oidc/auth`);
  assert.equal(url.searchParams.get('client_id'), 'llamada');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://call.test/hub/vuelta');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  const c = r.headers.getSetCookie()[0];
  for (const x of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/hub']) assert.ok(c.includes(x), x);
});

test('al volver entra directo a la sala del año con su nombre', async () => {
  const { estado, cookie } = await ida();
  const r = await pedir(`/hub/vuelta?code=abc&state=${estado}`, cookie);
  assert.equal(r.headers.get('location'), `/?sala=${salaDelAno()}`);
  assert.ok(nombreEn(r).startsWith(`teco_llamada_nombre=${encodeURIComponent('Ana Pérez')};`));
  assert.ok(r.headers.getSetCookie().some((c) => c.startsWith('teco_llamada_entrar=1;')));
  const { p, auth } = canjes[0];
  assert.equal(p.get('code'), 'abc');
  assert.equal(crypto.createHash('sha256').update(p.get('code_verifier')).digest('base64url'), reto);
  assert.equal(Buffer.from(auth.slice(6), 'base64').toString(), `llamada:${encodeURIComponent(SECRETO)}`);
});

test('respeta la sala pedida y descarta una inválida', async () => {
  let v = await ida('/hub?sala=Mi-Sala');
  assert.equal((await pedir(`/hub/vuelta?code=a&state=${v.estado}`, v.cookie)).headers.get('location'), '/?sala=mi-sala');
  v = await ida(`/hub?sala=${encodeURIComponent('//evil.test/x;y')}`);
  assert.equal((await pedir(`/hub/vuelta?code=a&state=${v.estado}`, v.cookie)).headers.get('location'), `/?sala=${salaDelAno()}`);
});

test('un super admin entra aunque no tenga el permiso', async () => {
  cambios = { teco_permisos: [], teco_super_admin: true };
  const { estado, cookie } = await ida();
  assert.ok(nombreEn(await pedir(`/hub/vuelta?code=a&state=${estado}`, cookie)));
});

test('un nombre con saltos o punto y coma no puede meter otra cookie', async () => {
  cambios = { name: 'Ana; Path=/x\r\nSet-Cookie: a=b' };
  const { estado, cookie } = await ida();
  const r = await pedir(`/hub/vuelta?code=a&state=${estado}`, cookie);
  assert.equal(r.headers.getSetCookie().length, 3);
  assert.ok(!nombreEn(r).split('; Path')[0].includes(';'));
});

for (const [caso, c] of [
  ['otro emisor', { iss: 'https://otro.test/oidc' }],
  ['otra app', { aud: 'teco-admin' }],
  ['vencido', { exp: 1 }],
  ['otro nonce', { nonce: 'x' }],
  ['sin permiso', { teco_permisos: ['presentar'] }],
  ['sin nombre ni correo', { name: '', email: '' }],
]) {
  test(`id_token con ${caso}: cae al formulario abierto`, async () => {
    const { estado, cookie } = await ida();
    cambios = c;
    fallo(await pedir(`/hub/vuelta?code=a&state=${estado}`, cookie));
  });
}

test('sin cookie, con otro estado, negado por el hub o con el código rechazado: cae al formulario', async () => {
  const { estado, cookie } = await ida();
  fallo(await pedir(`/hub/vuelta?code=a&state=${estado}`));
  fallo(await pedir('/hub/vuelta?code=a&state=otro', cookie));
  fallo(await pedir('/hub/vuelta'));
  fallo(await pedir(`/hub/vuelta?error=access_denied&state=${estado}`, cookie));
  assert.equal(canjes.length, 0, 'nada de eso llegó a pedir un token');
  estadoToken = 400;
  fallo(await pedir(`/hub/vuelta?code=a&state=${estado}`, cookie));
});

test('la página ofrece el hub solo si está configurado', async () => {
  assert.match(await (await pedir('/')).text(), /id="con-hub">/);
  const { leerConfig, atender } = require('../hub');
  assert.equal(leerConfig({ TECO_HUB_URL: 'https://h.test' }), null);
  let a;
  assert.equal(atender(null, {}, new URL('http://x/hub'), { writeHead: (_s, h) => (a = h.Location), end() {} }), true);
  assert.equal(a, '/');
  assert.equal(atender(null, {}, new URL('http://x/hubs'), {}), false);
});
